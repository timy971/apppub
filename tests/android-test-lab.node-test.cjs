const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { AndroidTestLab, crashEvents, sanitizeChecklist } = require("../electron/android-test-lab.cjs");

const PACKAGE = "com.example.app";
const CHECKLIST = { display: "pass", navigation: "pass", features: "pass", rotation: "untested", offline: "fail" };
const LOGS = [
  "1700000000.100 123 456 I am_crash: [0,22,com.example.app,1,E,x]",
  "1700000001.100 123 456 I am_crash: [0,22,com.example.app:worker,1,E,x]",
  "1700000002.100 123 456 I am_anr: [0,23,com.example.app,1,reason]",
  "1700000003.100 123 456 I am_crash: [0,24,com.example.app.other,1,E,x]",
  "1700000004.100 123 456 I am_crash: [0,25,other.app,1,E,x]",
  "1700000002.100 123 456 I am_anr: [0,23,com.example.app,1,reason]",
].join("\n");

test("crash counts include only the selected app since startup, not external apps or duplicates", () => {
  assert.deepEqual(crashEvents(LOGS, PACKAGE, 1700000001), { crashes: 1, anrs: 1 });
  assert.throws(() => crashEvents(LOGS, PACKAGE, null), /Horodatage/);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apppublisher-lab-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const commands = [];
  const reveals = [];
  let serial = "emulator-5554";
  let version = 42;
  let updated = "2026-12-22 12:00:00";
  let failure;
  const png = Buffer.alloc(40);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  const emulator = {
    tools: () => ({ adb: "/sdk/adb", env: {} }),
    avdSerial: async (_tools, name) => name === "Test_Pixel" ? serial : null,
    run: async (_adb, args, options) => {
      commands.push(args);
      assert.equal(args[0], "-s");
      assert.equal(args[1], serial);
      if (failure && args.includes(failure)) throw new Error("test failure");
      if (args.includes("dumpsys")) return `versionCode=${version}\nlastUpdateTime=${updated}\n`;
      if (args.includes("logcat")) return LOGS;
      if (args.includes("screencap")) { assert.equal(options.encoding, "buffer"); return png; }
      if (args.includes("settings")) return args.at(-1) === "airplane_mode_on" ? "0" : "1";
      if (args.includes("user-rotation") && args.at(-1) === "user-rotation") return "free";
      return "";
    },
  };
  const makeLab = () => new AndroidTestLab({ emulator, root, reveal: (file) => reveals.push(file) });
  const lab = makeLab();
  const report = lab.begin({
    projectId: "project-a", recordId: "record-a", deviceName: "Test_Pixel", packageName: PACKAGE,
    versionName: "1.0", versionCode: 42, artifactSha256: "A".repeat(64), serial,
    startEpoch: 1700000001, installedAt: updated,
  });
  const control = (action, checklist) => lab.control({ projectId: "project-a", sessionId: report.id, action, checklist });
  return { root, lab, report, control, commands, reveals, makeLab, setSerial: (v) => { serial = v; }, setVersion: (v) => { version = v; }, setUpdated: (v) => { updated = v; }, failOn: (v) => { failure = v; } };
}

test("reports persist by project, AAB hash and device across restart", async (t) => {
  const f = fixture(t);
  const next = await f.control("checklist", CHECKLIST);
  assert.deepEqual(next.checklist, CHECKLIST);
  assert.equal(next.active, true);
  assert.equal("serial" in next, false);
  assert.equal("baseline" in next, false);
  const restarted = f.makeLab();
  assert.equal(restarted.history("project-b").length, 0);
  const saved = restarted.history("project-a")[0];
  assert.equal(saved.active, false);
  assert.equal(saved.artifactSha256, "A".repeat(64));
  assert.deepEqual(saved.checklist, CHECKLIST);
  await assert.rejects(restarted.control({ projectId: "project-a", sessionId: saved.id, action: "capture" }), /terminée/);
});

test("capture is PNG binary, local, and can only be revealed by its report and capture ids", async (t) => {
  const f = fixture(t);
  const report = await f.control("capture");
  const shot = report.screenshots[0];
  f.lab.revealCapture("project-a", report.id, shot.id);
  assert.equal(f.reveals.length, 1);
  assert.ok(f.reveals[0].startsWith(f.root + path.sep));
  assert.equal(fs.readFileSync(f.reveals[0]).subarray(1, 4).toString(), "PNG");
  assert.throws(() => f.lab.revealCapture("project-b", report.id, shot.id));
  assert.throws(() => f.lab.revealCapture("project-a", report.id, "../../private"));
});

test("crash summary stores only counts and timestamp, not other app logs or exception text", async (t) => {
  const f = fixture(t);
  const report = await f.control("crashes");
  assert.equal(report.crashCheck.crashes, 1);
  assert.equal(report.crashCheck.anrs, 1);
  assert.doesNotMatch(fs.readFileSync(path.join(f.root, "reports.json"), "utf8"), /other\.app|reason/);
});

test("offline and EDGE simulation restore initial airplane, wifi and data settings at finish", async (t) => {
  const f = fixture(t);
  const offline = await f.control("offline");
  assert.equal(offline.network, "offline");
  assert.ok(offline.restorePending);
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "shell svc wifi disable"));
  const slow = await f.control("slow");
  assert.equal(slow.network, "slow");
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "emu network speed edge"));
  const finished = await f.control("finish", CHECKLIST);
  assert.equal(finished.active, false);
  assert.equal(finished.restorePending, false);
  assert.deepEqual(finished.checklist, CHECKLIST);
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "emu network speed full"));
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "shell svc wifi enable"));
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "shell svc data enable"));
});

test("rotation remembers original setting and restores it", async (t) => {
  const f = fixture(t);
  const rotated = await f.control("rotate-90");
  assert.equal(rotated.rotation, "rotate-90");
  assert.ok(rotated.restorePending);
  const restored = await f.control("rotation-original");
  assert.equal(restored.rotation, "original");
  assert.equal(restored.restorePending, false);
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "shell cmd window user-rotation lock 1"));
  assert.ok(f.commands.some((c) => c.slice(2).join(" ") === "shell cmd window user-rotation free"));
});

test("interrupted or partially failed simulation can be recovered only on the same virtual device", async (t) => {
  const f = fixture(t);
  f.failOn("wifi");
  await assert.rejects(f.control("offline"), /test failure/);
  const restarted = f.makeLab();
  assert.ok(restarted.history("project-a")[0].restorePending);
  f.failOn(undefined);
  await restarted.recoverDevice("Different_Pixel");
  assert.ok(restarted.history("project-a")[0].restorePending);
  await restarted.recoverDevice("Test_Pixel");
  assert.equal(restarted.history("project-a")[0].restorePending, false);
});

test("a physical device, changed virtual device, changed version or reinstalled package cannot be controlled", async (t) => {
  const f = fixture(t);
  f.setSerial("physical123");
  await assert.rejects(f.control("capture"), /changé/);
  f.setSerial("emulator-5556");
  await assert.rejects(f.control("capture"), /changé/);
  f.setSerial("emulator-5554");
  f.setVersion(43);
  await assert.rejects(f.control("capture"), /application installée a changé/);
  f.setVersion(42);
  f.setUpdated("2026-12-22 12:03:00");
  await assert.rejects(f.control("rotate-90"), /application installée a changé/);
  assert.ok(!f.commands.some((c) => c.includes("screencap") || c.includes("user-rotation")));
});

test("actions and checklists are allowlisted", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.control("shell rm -rf /"), /inconnue/);
  await assert.rejects(f.control("checklist", { ...CHECKLIST, display: "other" }), /Checklist/);
  assert.deepEqual(sanitizeChecklist({ ...CHECKLIST, extra: "pass" }), CHECKLIST);
  await assert.rejects(f.lab.control({ projectId: "project-b", sessionId: f.report.id, action: "slow" }), /introuvable/);
});
