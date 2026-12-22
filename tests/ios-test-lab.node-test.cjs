const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { IosTestLab, crashSignals } = require("../electron/ios-test-lab.cjs");

const deviceId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const identity = { path: "/simulator/Demo.app", ino: 1, size: 23, mtimeMs: 456 };
const bundle = "com.example.demo";
const started = "2026-12-22T15:00:00.000Z";
const now = "2026-12-22T15:02:00.000Z";
const check = { display: "pass", navigation: "pass", features: "fail", rotation: "untested", offline: "untested" };
const event = (eventMessage, timestamp = now, process = "runningboardd") => ({ eventMessage, timestamp, processImagePath: "/usr/libexec/" + process });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ios-lab-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [], revealed = [];
  let installed = identity, state = "Booted", raw = JSON.stringify([event(bundle + " crashed"), event(bundle + ".other crashed")]);
  const emulator = {
    async tools() { return { sim: async args => {
      calls.push(args);
      if (args[0] === "io") fs.writeFileSync(args.at(-1), Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(24)]));
      if (args[0] === "spawn") return raw;
    } }; },
    async catalog() { return { devices: [{ id: deviceId, state }] }; },
    async appIdentity(_tools, id, actual) { assert.equal(id, deviceId); assert.equal(actual, bundle); return installed; },
    async openViewer(_tools, id) { assert.equal(id, deviceId); return { viewer: "device-hub", viewerOpened: true }; },
  };
  const makeLab = () => new IosTestLab({ emulator, root, reveal: file => revealed.push(file), now: () => now });
  const lab = makeLab();
  const begin = (projectId = "one") => lab.begin({ projectId, deviceId, bundleId: bundle, launchedAt: started, installIdentity: installed,
    deviceName: "iPhone Demo", runtime: "iOS 27.3", viewer: "device-hub", viewerOpened: true, versionName: "1.2.3", buildNumber: "42" });
  return { root, lab, begin, calls, revealed, makeLab, changeIdentity: () => { installed = { ...identity, ino: 2 }; },
    stop: () => { state = "Shutdown"; }, badLogs: () => { raw = "bad log"; } };
}
const act = (f, report, action, checklist) => f.lab.control({ projectId: report.projectId, sessionId: report.id, action, checklist });

test("iOS report is project scoped, persists checklist and hides native installation identity", async t => {
  const f = fixture(t), r = f.begin();
  assert.equal(r.active, true);
  assert.equal(r.deviceBound, true);
  assert.equal(r.deviceId, undefined);
  assert.equal(r.installIdentity, undefined);
  assert.equal(r.versionName, "1.2.3");
  assert.deepEqual(f.lab.history("other"), []);
  const updated = await act(f, r, "checklist", check);
  assert.deepEqual(updated.checklist, check);
  assert.equal(f.makeLab().history("one")[0].active, false);
  await assert.rejects(() => f.lab.control({ projectId: "other", sessionId: r.id, action: "capture" }), /introuvable/);
  await assert.rejects(() => act(f, r, "checklist", { ...check, rotation: "invented" }), /Checklist/);
  await assert.rejects(() => act(f, r, "erase"), /inconnue/);
  f.stop();
  const finished = await act(f, r, "finish", check);
  assert.equal(finished.active, false);
  assert.equal(finished.finishedAt, now);
  await assert.rejects(() => act(f, r, "capture"), /plus active/);
});

test("capture and Finder reveal are scoped to a verified booted simulator and report", async t => {
  const f = fixture(t), r = f.begin();
  const result = await act(f, r, "capture");
  const shot = result.screenshots[0];
  assert.deepEqual(f.calls[0].slice(0,4), ["io",deviceId,"screenshot","--type=png"]);
  assert.equal(f.calls[0][4], path.join(f.root, r.id, shot.id + ".png"));
  f.lab.revealCapture("one", r.id, shot.id);
  assert.equal(f.revealed.length, 1);
  assert.throws(() => f.lab.revealCapture("other", r.id, shot.id), /introuvable/);
  assert.throws(() => f.lab.revealCapture("one", r.id, "../secret"), /introuvable/);
  f.changeIdentity();
  await assert.rejects(() => act(f, r, "capture"), /a changé/);
  assert.equal(f.calls.length, 1);
  fs.rmSync(f.calls[0][4]);
  fs.symlinkSync(path.join(f.root, "reports.json"), f.calls[0][4]);
  assert.throws(() => f.lab.revealCapture("one", r.id, shot.id), /invalide/);
});

test("crash diagnostic counts only exact-bundle signals in the test window; never persists raw logs", async t => {
  const f = fixture(t), r = f.begin();
  const result = await act(f, r, "crashes");
  assert.equal(result.crashCheck.signals, 1);
  assert.deepEqual(f.calls[0].slice(0, 7), ["spawn", deviceId, "log", "show", "--style", "json", "--last"]);
  assert.ok(f.calls[0].includes("120s"));
  assert.equal(fs.readFileSync(path.join(f.root, "reports.json"), "utf8").includes("crashed"), false);
  assert.equal(crashSignals(JSON.stringify([
    event(bundle + " SIGABRT"), event(bundle + " SIGABRT"),
    event(bundle + " crashed", "2026-12-22T14:59:59Z"),
    event(bundle + ".other crashed"), event("prefix." + bundle + " crashed"),
    event(bundle + " crashed", now, "OtherProcess"), event(bundle + " started"),
  ]), bundle, Date.parse(started), Date.parse(now)), 1);
  f.badLogs();
  await assert.rejects(() => act(f, r, "crashes"), /n’a pas pu être analysé/);
  assert.equal(f.lab.history("one")[0].crashCheck.signals, 1);
});

test("closed device blocks native actions and another session replaces only active status", async t => {
  const f = fixture(t), r = f.begin();
  f.stop();
  await assert.rejects(() => act(f, r, "open-viewer"), /plus démarré/);
  assert.deepEqual(f.calls, []);
  f.begin("two");
  assert.equal(f.lab.history("one")[0].active, false);
  assert.equal(f.lab.history("two")[0].active, true);
  await assert.rejects(() => act(f, r, "finish", check), /plus active/);
});

test("unidentified installation leaves manual checklist usable, but cannot run native tools", async t => {
  const f = fixture(t);
  const r = f.lab.begin({ projectId: "one", deviceId, bundleId: bundle, launchedAt: started,
    installIdentity: null, deviceName: "iPhone Demo", runtime: "iOS 27.3" });
  assert.equal(r.deviceBound, false);
  await assert.rejects(() => act(f, r, "capture"), /confirmer/);
  assert.deepEqual(f.calls, []);
  assert.equal((await act(f, r, "finish", check)).finishedAt, now);
});

test("native report controls use stored project and scoped bridge calls; web cannot fabricate evidence", () => {
  const root = path.resolve(__dirname, "..");
  const read = name => fs.readFileSync(path.join(root, name), "utf8");
  const main = read("electron/main.cjs");
  const control = main.slice(main.indexOf('ipcMain.handle("ios-test:control"'), main.indexOf('ipcMain.handle("android-test:inspect"'));
  assert.match(control, /requireIosTestProject\(args\?\.projectId\)/);
  assert.match(control, /assertIosTestIdle\(\)/);
  assert.match(control, /iosTestLab.revealCapture\(args.projectId, args.sessionId, args.screenshotId\)/);
  const preload = read("electron/preload.cjs");
  assert.match(preload, /inv\("ios-test:control", args\)/);
  assert.match(read("src/core/bridge/web.ts"), /async control\(\) \{ throw new Error\("Le laboratoire iOS/);
  const lab = read("src/components/build-center/ios-test-lab.tsx");
  assert.match(lab, /AppPublisher ne le coupe pas/);
  assert.match(lab, /l’absence de signal ne garantit pas la stabilité/);
  assert.match(read("src/components/build-center/ios-test-card.tsx"), /apppublisher.ios-device-favorites/);
});
