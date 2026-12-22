const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidEmulator, listAvds, onlineEmulators, launcherComponents, profilePlan, validAvd,
} = require("../electron/android-emulator.cjs");

test("AVD selection accepts names only and chooses the host-native image", () => {
  assert.deepEqual(listAvds("Pixel_7\nPixel_7\nTablet\n--wipe-data\n../bad\n"), ["Pixel_7", "Tablet"]);
  assert.equal(validAvd("Phone; rm -rf /"), false);
  assert.match(profilePlan("standard", "arm64").image, /arm64-v8a$/);
  assert.match(profilePlan("tablet", "x64").image, /x86_64$/);
  assert.throws(() => profilePlan("unknown", "arm64"));
  assert.throws(() => profilePlan("standard", "ia32"));
});

test("physical devices, wireless phones and offline emulators are never treated as candidates", () => {
  assert.deepEqual(onlineEmulators("List of devices attached\nABC123\tdevice\n192.168.1.1:5555 device\nemulator-5554 offline\nemulator-5556 device\n"), ["emulator-5556"]);
});

function fixture({
  installedVersion = 42, launchOutput = "Status: ok", launchError, installError,
  disconnected = false, appearance = true, available = "Test_Pixel",
  resolveOutput = "com.example.app/.MainActivity", queryOutput = "No activities found",
  resolveAfterRetry = false,
} = {}) {
  const commands = [];
  let started = false;
  let installed = false;
  let tempApks;
  let tick = 0;
  let resolutionCount = 0;
  const run = async (command, args) => {
    commands.push([command, ...args]);
    if (args[0] === "-list-avds") return available;
    if (args[0] === "devices") return "physical123 device\nemulator-5554 device\n" + ((appearance || started) ? "emulator-5556 device\n" : "");
    if (args.includes("emu")) return args[1] === "emulator-5554" ? "Other_Pixel\nOK\n" : disconnected && installed ? "Other_Pixel\nOK\n" : "Test_Pixel\nOK\n";
    if (args.includes("getprop")) return "1\n";
    if (args.includes("build-apks")) {
      tempApks = args.find((arg) => arg.startsWith("--output=")).slice(9);
      fs.writeFileSync(tempApks, "fake apks");
      return "";
    }
    if (args.includes("install-apks")) {
      if (installError) throw new Error(installError);
      installed = true; return "";
    }
    if (args.includes("dumpsys")) return `versionCode=${installedVersion} minSdk=23 targetSdk=36`;
    if (args.includes("date")) return "1700000000\n";
    if (args.includes("resolve-activity")) {
      resolutionCount++;
      return resolveAfterRetry && resolutionCount === 1 ? "No activity found" : resolveOutput;
    }
    if (args.includes("query-activities")) return queryOutput;
    if (args.includes("am")) {
      if (launchError) throw new Error(launchError);
      return launchOutput;
    }
    throw new Error("unexpected command " + args.join(" "));
  };
  const emulator = new AndroidEmulator({
    sdkPath: () => "/sdk",
    bundletool: async () => ({ command: "/bundletool", prefix: [] }),
    run,
    launch: async (command, name) => { commands.push(["launch", command, name]); started = true; return { exitCode: null }; },
    platform: "darwin",
    arch: "arm64",
    sleep: async () => { tick += 2000; },
    now: () => tick,
  });
  emulator.tools = () => ({ sdk: "/sdk", emulator: "/sdk/emulator", adb: "/sdk/adb", env: {} });
  const start = () => emulator.test({ aabPath: "/private/copy.aab", packageName: "com.example.app", versionCode: 42, selection: { kind: "existing", id: "Test_Pixel" } });
  return { commands, start, temp: () => tempApks };
}

test("reuses the selected emulator, converts the exact AAB, installs split APKs and opens the app", async () => {
  const f = fixture();
  const result = await f.start();
  assert.equal(result.deviceName, "Test_Pixel");
  assert.equal(result.versionCode, 42);
  assert.equal(result.startEpoch, 1700000000);
  assert.equal(f.commands.some((c) => c[0] === "launch"), false);
  const build = f.commands.find((c) => c.includes("build-apks"));
  assert.ok(build.includes("--bundle=/private/copy.aab"));
  assert.ok(build.includes("--device-id=emulator-5556"));
  const install = f.commands.find((c) => c.includes("install-apks"));
  assert.ok(install.includes("--device-id=emulator-5556"));
  const resolved = f.commands.find((c) => c.includes("resolve-activity"));
  assert.ok(resolved.includes("emulator-5556"));
  assert.ok(resolved.includes("current"));
  assert.equal(resolved[resolved.indexOf("--query-flags") + 1], "0");
  assert.ok(resolved.includes("android.intent.category.LAUNCHER"));
  const launch = f.commands.find((c) => c.includes("am"));
  assert.ok(launch.includes("emulator-5556"));
  assert.equal(launch[launch.indexOf("-n") + 1], "com.example.app/.MainActivity");
  assert.equal(launch.includes("-p"), false, "start the explicit launcher, not a default-only implicit intent");
  assert.ok(!f.commands.flat().includes("physical123"));
  assert.equal(fs.existsSync(path.dirname(f.temp())), false);
});

test("starts an existing stopped AVD, without wiping or recreating it", async () => {
  const f = fixture({ appearance: false });
  await f.start();
  assert.deepEqual(f.commands.find((c) => c[0] === "launch"), ["launch", "/sdk/emulator", "Test_Pixel"]);
  assert.ok(!f.commands.flat().includes("-wipe-data"));
});

test("a missing or renamed AVD fails before running bundletool", async () => {
  const f = fixture({ available: "Other_Pixel" });
  await assert.rejects(f.start(), /n'existe plus/);
  assert.equal(f.commands.some((c) => c.includes("build-apks")), false);
});

test("a conflicting signature is explained with no destructive uninstall and temporary APKs are removed", async () => {
  const f = fixture({ installError: "INSTALL_FAILED_UPDATE_INCOMPATIBLE" });
  await assert.rejects(f.start(), /désinstallez manuellement/);
  assert.equal(f.commands.some((c) => c.includes("uninstall")), false);
  assert.equal(fs.existsSync(path.dirname(f.temp())), false);
});

test("an installation reporting the wrong version is not treated as a successful test", async () => {
  const f = fixture({ installedVersion: 41 });
  await assert.rejects(f.start(), /version installée/);
  assert.equal(f.commands.some((c) => c.includes("am")), false);
});

test("an app that fails to launch is not treated as a successful test", async () => {
  const f = fixture({ launchOutput: "Error: Activity not started" });
  await assert.rejects(f.start(), /ne s'est pas ouverte/);
});

test("launches a launcher alias or a class with a different namespace without guessing MainActivity", async () => {
  for (const component of ["com.example.app/.LaunchAlias", "com.example.app/org.capacitor.MainActivity"]) {
    const f = fixture({ resolveOutput: component });
    await f.start();
    const launch = f.commands.find((c) => c.includes("am"));
    assert.equal(launch[launch.indexOf("-n") + 1], component);
  }
});

test("filters foreign or malformed components before constructing remote shell arguments", () => {
  assert.deepEqual(launcherComponents([
    "android/com.android.internal.app.ResolverActivity",
    "com.other.app/.Main",
    "com.example.app/.Main;touch",
    "com.example.app/.Main/other",
    "com.example.app/.Main",
    "com.example.app/.Main",
    "com.example.app/org.example.Outer$Inner",
  ].join("\n"), "com.example.app"), [
    "com.example.app/.Main", "com.example.app/org.example.Outer$Inner",
  ]);
});

test("queries actual launchers if Android returns a system chooser", async () => {
  const f = fixture({
    resolveOutput: "android/com.android.internal.app.ResolverActivity",
    queryOutput: "com.example.app/.LaunchAlias",
  });
  await f.start();
  assert.ok(f.commands.some((c) => c.includes("query-activities")));
  const launch = f.commands.find((c) => c.includes("am"));
  assert.equal(launch[launch.indexOf("-n") + 1], "com.example.app/.LaunchAlias");
});

test("retries discovery once if package indexing is delayed", async () => {
  const f = fixture({ resolveAfterRetry: true });
  await f.start();
  assert.equal(f.commands.filter((c) => c.includes("resolve-activity")).length, 2);
});

test("a package without a launcher reports a clear diagnosis, without launching another app", async () => {
  const f = fixture({ resolveOutput: "No activity found" });
  await assert.rejects(f.start(), /aucune activité de lancement/);
  assert.equal(f.commands.some((c) => c.includes("am")), false);
  assert.equal(fs.existsSync(path.dirname(f.temp())), false);
});

test("ambiguous app launchers do not result in arbitrary opening", async () => {
  const f = fixture({
    resolveOutput: "android/com.android.internal.app.ResolverActivity",
    queryOutput: "com.example.app/.First\ncom.example.app/.Second",
  });
  await assert.rejects(f.start(), /plusieurs entrées de lancement/);
  assert.equal(f.commands.some((c) => c.includes("am")), false);
});

test("the reported ADB nonzero exit is translated without claiming a successful launch", async () => {
  const f = fixture({ launchError: "Error: Activity not started, unable to resolve Intent" });
  await assert.rejects(f.start(), /L'application est installée, mais ne s'est pas ouverte/);
  assert.equal(fs.existsSync(path.dirname(f.temp())), false);
});

test("launch timeout is not a successful test", async () => {
  const f = fixture({ launchOutput: "Status: timeout" });
  await assert.rejects(f.start(), /ne s'est pas ouverte/);
});

test("a disconnected or replaced emulator cannot be used to open the app", async () => {
  const f = fixture({ disconnected: true });
  await assert.rejects(f.start(), /déconnecté/);
  assert.equal(f.commands.some((c) => c.includes("am")), false);
});

test("downloads only fixed SDK packages and creates the requested host-native profile without overriding it", async () => {
  const os = require("node:os");
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), "apppublisher-sdk-test-"));
  function touch(relative) {
    const file = path.join(sdk, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  try {
    touch("cmdline-tools/latest/bin/sdkmanager");
    touch("cmdline-tools/latest/bin/avdmanager");
    const plan = profilePlan("compact", "arm64");
    const commands = [];
    let created = false;
    const emulator = new AndroidEmulator({
      sdkPath: () => sdk,
      bundletool: async () => ({ command: "/bundletool", prefix: [] }),
      platform: "darwin",
      arch: "arm64",
      run: async (cmd, args, options) => {
        commands.push({ cmd, args, options });
        if (cmd.endsWith("/sdkmanager")) {
          touch("emulator/emulator");
          touch("platform-tools/adb");
          touch("system-images/android-35/google_apis/arm64-v8a/system.img");
          return "";
        }
        if (args[0] === "-list-avds") return created ? plan.name : "";
        if (cmd.endsWith("/avdmanager")) { created = true; return ""; }
        if (args[0] === "devices") return "emulator-5554 device";
        if (args.includes("emu")) return plan.name + "\nOK";
        if (args.includes("getprop")) return "1";
        throw new Error("unexpected command");
      },
    });
    const first = await emulator.prepareDevice({ kind: "profile", id: "compact" }, () => {});
    assert.equal(first.name, plan.name);
    const install = commands.find((c) => c.cmd.endsWith("/sdkmanager"));
    assert.deepEqual(install.args, [`--sdk_root=${sdk}`, "emulator", "platform-tools", plan.image]);
    assert.equal(install.options.input, undefined, "must not silently accept new SDK licenses");
    const create = commands.find((c) => c.cmd.endsWith("/avdmanager"));
    assert.deepEqual(create.args, ["create", "avd", "-n", plan.name, "-k", plan.image, "-d", plan.device]);
    await emulator.prepareDevice({ kind: "profile", id: "compact" }, () => {});
    assert.equal(commands.filter((c) => c.cmd.endsWith("/sdkmanager")).length, 1);
    assert.equal(commands.filter((c) => c.cmd.endsWith("/avdmanager")).length, 1);
  } finally { fs.rmSync(sdk, { recursive: true, force: true }); }
});

test("desktop test IPC binds current project/history and requires native confirmation; web never returns fake success", () => {
  const root = path.resolve(__dirname, "..");
  const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
  const preload = fs.readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
  const web = fs.readFileSync(path.join(root, "src/core/bridge/web.ts"), "utf8");
  const handler = main.slice(main.indexOf('ipcMain.handle("android-test:run"'), main.indexOf("function safeExpectedAab"));
  assert.match(handler, /durableStore.get\("projects"\)/);
  assert.match(handler, /durableStore.get\("history"\)/);
  assert.match(handler, /resolveWithinAllowed\(record.artifactPath\)/);
  assert.match(handler, /archive.versionCode !== record.build/);
  assert.match(handler, /verifyAabSignature\(snapshot\)/);
  assert.match(handler, /record.aabValidation.artifactSha256/);
  assert.ok(handler.indexOf("dialog.showMessageBox") < handler.indexOf("androidEmulator.test("));
  assert.match(handler, /if \(confirmation.response !== 0\) return \{ cancelled: true \}/);
  assert.match(preload, /inv\("android-test:run", args\)/);
  assert.match(web, /async run\(\) \{ throw new Error\("Test Android indisponible/);
  assert.doesNotMatch(handler, /googlePlayPublisher|publishTrack\(/);
});
