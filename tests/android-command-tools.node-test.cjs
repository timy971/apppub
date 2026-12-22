const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { AndroidEmulator, profilePlan, selectProfileImage } = require("../electron/android-emulator.cjs");
const { commandToolsArchive, findCommandTools, installCommandTools } = require("../electron/android-command-tools.cjs");

function fixture(t) {
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), "apppublisher-command-tools-"));
  t.after(() => fs.rmSync(sdk, { recursive: true, force: true }));
  function touch(relative, content = "") {
    const file = path.join(sdk, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return { sdk, touch };
}

test("all supported profiles remain visible if the only existing AVD is Pixel 8 and CLI tools are absent", async (t) => {
  const { sdk, touch } = fixture(t);
  touch("emulator/emulator");
  touch("platform-tools/adb");
  const emulator = new AndroidEmulator({
    sdkPath: () => sdk, bundletool: async () => ({ command: "/bundletool", prefix: [] }),
    platform: "darwin", arch: "arm64", run: async (_cmd, args) => {
      assert.deepEqual(args, ["-list-avds"]);
      return "Pixel_8\n";
    },
  });
  const result = await emulator.inspect();
  assert.deepEqual(result.devices, ["Pixel_8"]);
  assert.deepEqual(result.profiles.map((profile) => profile.id), ["compact", "standard", "large", "tablet"]);
  assert.equal(result.ready, true);
  assert.equal(result.profilesReady, false);
  assert.equal(result.canInstallTools, true);
  assert.match(result.setupHint, /pas détectés/);
  touch("cmdline-tools/latest/bin/sdkmanager");
  touch("cmdline-tools/another-version/bin/sdkmanager");
  touch("cmdline-tools/another-version/bin/avdmanager");
  const next = await emulator.inspect();
  assert.equal(next.profilesReady, true);
  assert.equal(next.canInstallTools, false);
  assert.equal(next.setupHint, undefined);
});

test("detection selects a complete matching pair instead of an incomplete latest directory", (t) => {
  const { sdk, touch } = fixture(t);
  touch("cmdline-tools/latest/bin/sdkmanager");
  touch("cmdline-tools/20/bin/sdkmanager");
  touch("cmdline-tools/20/bin/avdmanager");
  const pair = findCommandTools(sdk);
  assert.equal(pair.sdkmanager, path.join(sdk, "cmdline-tools/20/bin/sdkmanager"));
  assert.equal(pair.avdmanager, path.join(sdk, "cmdline-tools/20/bin/avdmanager"));
});

test("native architecture chooses the pinned official archive and digest", () => {
  const mac = commandToolsArchive("darwin", "arm64");
  assert.match(mac.url, /^https:\/\/dl\.google\.com\/android\/repository\/commandlinetools-mac_arm64-/);
  assert.match(mac.sha256, /^[a-f0-9]{64}$/);
  assert.match(commandToolsArchive("darwin", "x64").url, /mac_x86_64/);
  assert.match(commandToolsArchive("linux", "x64").url, /commandlinetools-linux/);
  assert.equal(commandToolsArchive("win32", "x64"), null);
});

test("verified command tools install beside existing partial tools, without replacing them", async (t) => {
  const { sdk, touch } = fixture(t);
  touch("cmdline-tools/latest/bin/sdkmanager", "existing");
  const calls = [];
  const archive = commandToolsArchive("darwin", "arm64");
  const installed = await installCommandTools({
    sdk, platform: "darwin", arch: "arm64",
    checksum: async () => archive.sha256,
    run: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd.endsWith("curl")) {
        assert.equal(args.at(-1), archive.url);
        fs.writeFileSync(args[args.indexOf("--output") + 1], "archive");
      } else {
        const directory = path.join(args.at(-1), "cmdline-tools");
        fs.mkdirSync(path.join(directory, "bin"), { recursive: true });
        fs.mkdirSync(path.join(directory, "lib"));
        for (const name of ["sdkmanager", "avdmanager"]) fs.writeFileSync(path.join(directory, "bin", name), "new");
        fs.writeFileSync(path.join(directory, "source.properties"), "Pkg.Revision=20");
      }
    },
  });
  assert.equal(installed.installed, true);
  assert.equal(fs.readFileSync(path.join(sdk, "cmdline-tools/latest/bin/sdkmanager"), "utf8"), "existing");
  assert.match(findCommandTools(sdk).avdmanager, /apppublisher-15859902/);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes("--proto-redir"));
  assert.equal(fs.readdirSync(path.join(sdk, "cmdline-tools")).some((name) => name.startsWith(".apppublisher-download-")), false);
  const second = await installCommandTools({ sdk, platform: "darwin", arch: "arm64", run: async () => assert.fail("Already installed") });
  assert.equal(second.installed, false);
});

test("checksum failure never extracts or installs the downloaded file", async (t) => {
  const { sdk } = fixture(t);
  let downloads = 0;
  await assert.rejects(installCommandTools({
    sdk, platform: "darwin", arch: "arm64", checksum: async () => "bad",
    run: async (cmd, args) => {
      assert.ok(cmd.endsWith("curl"));
      downloads++;
      fs.writeFileSync(args[args.indexOf("--output") + 1], "bad archive");
    },
  }), /intégrité/);
  assert.equal(downloads, 1);
  assert.deepEqual(fs.readdirSync(path.join(sdk, "cmdline-tools")), []);
});

test("reuses the existing native Google Play system image rather than downloading another Android version", (t) => {
  const { sdk, touch } = fixture(t);
  touch("system-images/android-36/google_apis_playstore/arm64-v8a/system.img");
  touch("system-images/android-37/google_apis/x86_64/system.img");
  const plan = selectProfileImage(sdk, profilePlan("tablet", "arm64"));
  assert.equal(plan.image, "system-images;android-36;google_apis_playstore;arm64-v8a");
  assert.match(plan.name, /pixel_tablet_API_36_/);
  assert.ok(fs.existsSync(plan.imagePath));
  touch("system-images/android-35/google_apis/arm64-v8a/system.img");
  assert.equal(selectProfileImage(sdk, profilePlan("compact", "arm64")).image, "system-images;android-35;google_apis;arm64-v8a");
});

test("native SDK download requires explicit license confirmation and uses a fixed installer", () => {
  const root = path.resolve(__dirname, "..");
  const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
  const handler = main.slice(main.indexOf('ipcMain.handle("android-test:install-tools"'), main.indexOf('ipcMain.handle("android-test:history"'));
  assert.match(handler, /requireAndroidTestProject\(projectId\)/);
  assert.match(handler, /resolveAndroidSdkPath\(\)/);
  assert.match(handler, /J'accepte et j'installe/);
  assert.match(handler, /if \(confirmation.response !== 0\) return \{ cancelled: true \}/);
  assert.ok(handler.indexOf("dialog.showMessageBox") < handler.indexOf("await installCommandTools({ sdk })"));
});
