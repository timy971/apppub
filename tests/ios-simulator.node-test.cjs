const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { IosSimulator, parseCatalog, resolveSelection, copyProject, findContainer, selectScheme, appFromSettings, testBundleId, xcodeDeveloper, simulatorViewer, commandFailure, npmLockMismatch, sourceRevision, sourceBuildEnvironment } = require("../electron/ios-simulator.cjs");

const runtime = "com.apple.CoreSimulator.SimRuntime.iOS-18-5";
const older = "com.apple.CoreSimulator.SimRuntime.iOS-17-5";
const watch = "com.apple.CoreSimulator.SimRuntime.watchOS-11-0";
const phone = "com.apple.CoreSimulator.SimDeviceType.iPhone-16";
const ipad = "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4";
const wrong = "com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-10";
const uuid = "11111111-2222-3333-4444-555555555555";
const newUuid = "66666666-7777-8888-9999-000000000000";
const type = (identifier, name, minRuntimeVersion = 18 * 65536) => ({ identifier, name, minRuntimeVersion, maxRuntimeVersion: 999 * 65536 });
function rawCatalog() {
  return {
    runtimes: [
      { identifier: runtime, name: "iOS 18.5", version: "18.5", isAvailable: true, supportedDeviceTypes: [{ identifier: phone }, { identifier: ipad }, { identifier: wrong }] },
      { identifier: older, name: "iOS 17.5", version: "17.5", isAvailable: false },
      { identifier: watch, name: "watchOS", version: "11.0", isAvailable: true },
    ],
    devicetypes: [type(phone, "iPhone 16"), type(ipad, "iPad Pro 13-inch"), type(wrong, "Apple Watch")],
    devices: { [runtime]: [
      { udid: uuid, name: "Mon iPhone", deviceTypeIdentifier: phone, isAvailable: true, state: "Shutdown" },
      { udid: newUuid, name: "Apple Watch", deviceTypeIdentifier: wrong, isAvailable: true, state: "Booted" },
      { udid: "bad", name: "iPhone 16", deviceTypeIdentifier: phone, isAvailable: true },
    ] },
  };
}

const lockFailure = "npm error code EUSAGE\nnpm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.\nnpm error Missing: demo@1.2.3 from lock file";
test("npm diagnostics preserve the actual cause instead of the usage help", () => {
  const err = commandFailure("npm", 1, lockFailure + "\nnpm error Usage:\n" + ("npm error option details\n".repeat(200)) + "npm error A complete log of this run can be found in: npm.log", "");
  assert.match(err.message, /code EUSAGE/);
  assert.match(err.message, /Missing: demo/);
  assert.doesNotMatch(err.message, /option details/);
  assert.equal(err.npmLockMismatch, true);
  assert.equal(npmLockMismatch("npm error code ERESOLVE\nnpm error unable to resolve dependency tree"), false);
  assert.equal(npmLockMismatch("npm error code ENETUNREACH"), false);
  assert.equal(npmLockMismatch("npm error code EUSAGE\nnpm error Invalid option"), false);
});

test("catalogue includes available iPhone/iPad types and renamed simulators, not watches or missing runtimes", () => {
  const result = parseCatalog(rawCatalog());
  assert.deepEqual(result.runtimes.map(r => r.id), [runtime]);
  assert.deepEqual(result.profiles.map(r => [r.id, r.family]), [[phone, "iphone"], [ipad, "ipad"]]);
  assert.deepEqual(result.devices.map(d => d.id), [uuid]);
  assert.equal(resolveSelection(result, { kind: "existing", id: uuid }).name, "Mon iPhone");
  assert.equal(resolveSelection(result, { kind: "profile", id: ipad, runtimeId: runtime }).family, "ipad");
  for (const selection of [{ kind: "existing", id: newUuid }, { kind: "existing", id: "booted" }, { kind: "profile", id: wrong, runtimeId: runtime }, { kind: "profile", id: phone, runtimeId: older }]) {
    assert.throws(() => resolveSelection(result, selection), /plus disponible/);
  }
  const raw = rawCatalog();
  delete raw.runtimes[0].supportedDeviceTypes;
  raw.devicetypes[1].minRuntimeVersion = 19 * 65536;
  assert.deepEqual(parseCatalog(raw).profiles.map(p => p.id), [phone]);
});

test("device-specific iOS runtimes, string device identifiers and existing renamed devices remain selectable", () => {
  const raw = rawCatalog();
  const specific = "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4";
  raw.runtimes.push({ identifier: specific, name: "iOS 27.2", version: "27.2", isAvailable: true, supportedDeviceTypes: [phone] });
  const retained = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  raw.devices[specific] = [{ udid: retained, name: "Mon appareil", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-19", isAvailable: true, state: "Shutdown" }];
  const result = parseCatalog(raw);
  assert.ok(result.runtimes.some(r => r.id === specific));
  assert.equal(resolveSelection(result, { kind: "profile", id: phone, runtimeId: specific }).name, "iPhone 16");
  assert.equal(resolveSelection(result, { kind: "existing", id: retained }).family, "iphone");
  assert.throws(() => resolveSelection(result, { kind: "profile", id: ipad, runtimeId: specific }), /plus disponible/);
});

test("Xcode is unavailable outside macOS and first-launch failure is guided", async () => {
  const unsupported = await new IosSimulator({ platform: "linux" }).inspect();
  assert.equal(unsupported.ready, false);
  assert.equal(unsupported.setupState, "unsupported");
  const missing = await new IosSimulator({ platform: "darwin", applicationsDirs: [], run: async () => "/nonexistent/xcode" }).inspect();
  assert.equal(missing.setupState, "xcode-missing");
  const em = new IosSimulator({ platform: "darwin", findDeveloper: () => "/Xcode", run: async () => { throw Error("not ready"); } });
  const unconfigured = await em.inspect();
  assert.equal(unconfigured.setupState, "xcode-setup");
  assert.match(unconfigured.hint, /Ouvrez Xcode/);
  const noRuntime = new IosSimulator({ platform: "darwin", findDeveloper: () => "/Xcode", run: async (_cmd, args) => args.includes("list") ? JSON.stringify({ runtimes: [], devicetypes: [], devices: {} }) : "" });
  const result = await noRuntime.inspect();
  assert.equal(result.ready, false);
  assert.equal(result.canDownload, true);
  assert.equal(result.setupState, "runtime-missing");
});

function fakeXcode(root, name, viewer) {
  const app = path.join(root, name);
  const developer = path.join(app, "Contents", "Developer");
  fs.mkdirSync(path.join(developer, "usr", "bin"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents", "Info.plist"), "<plist/>");
  fs.writeFileSync(path.join(developer, "usr", "bin", "xcodebuild"), "");
  if (viewer === "device-hub") fs.mkdirSync(path.join(app, "Contents", "Applications", "DeviceHub.app"), { recursive: true });
  if (viewer === "simulator") fs.mkdirSync(path.join(developer, "Applications", "Simulator.app"), { recursive: true });
  return { app, developer };
}

test("Xcode 27 Device Hub replaces legacy Simulator without causing Xcode-missing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "xcode-discovery-"));
  try {
    const modern = fakeXcode(root, "Xcode-27.2.app", "device-hub");
    const calls = [];
    const ios = new IosSimulator({
      platform: "darwin", applicationsDirs: [root],
      run: async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        if (cmd === "/usr/bin/xcode-select") return "/Library/Developer/CommandLineTools";
        assert.equal(opts.env.DEVELOPER_DIR, modern.developer);
        if (args.includes("list")) return JSON.stringify(rawCatalog());
        return "";
      },
    });
    const details = await ios.inspect();
    assert.equal(details.setupState, "ready");
    assert.equal(details.viewer, "device-hub");
    assert.equal(xcodeDeveloper(modern.app), modern.developer);
    assert.ok(!fs.existsSync(path.join(modern.developer, "Applications/Simulator.app")));
    const tool = await ios.tools();
    const result = await ios.openViewer(tool, uuid);
    assert.deepEqual(result, { viewer: "device-hub", viewerOpened: true });
    assert.deepEqual(calls.at(-1).args, ["-a", path.join(modern.app, "Contents/Applications/DeviceHub.app"), "devices://device/open?id=" + uuid]);
    assert.equal(calls.some(c => c.cmd === "sudo" || c.args.includes("--switch")), false);

    const legacy = fakeXcode(root, "Xcode.app", "simulator");
    assert.equal(simulatorViewer(legacy.developer).kind, "simulator");
    // Active full Xcode is preferred to another installed version.
    const preferred = new IosSimulator({ platform: "darwin", applicationsDirs: [root],
      run: async () => modern.developer });
    assert.equal(await preferred.developer(), modern.developer);

    const incomplete = fakeXcode(root, "Xcode-initial.app", null);
    assert.equal(xcodeDeveloper(incomplete.developer), incomplete.developer);
    assert.equal(simulatorViewer(incomplete.developer), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("Device Hub deep-link failure falls back to opening viewer, and manual guidance is returned", async () => {
  const calls = [];
  const ios = new IosSimulator({ platform: "darwin", run: async (_cmd, args) => {
    calls.push(args);
    if (args.length > 2) throw Error("cannot open URL");
    return "";
  } });
  assert.deepEqual(await ios.openViewer({ viewer: { kind: "device-hub", file: "/DeviceHub.app" }, env: {} }, uuid),
    { viewer: "device-hub", viewerOpened: false });
  assert.deepEqual(calls[1], ["-a", "/DeviceHub.app"]);
  assert.deepEqual(await ios.openViewer({ viewer: { kind: "simulator", file: "/Simulator.app" }, env: {} }, uuid),
    { viewer: "simulator", viewerOpened: true });
  assert.deepEqual(calls[2], ["-a", "/Simulator.app"]);
  await assert.rejects(ios.openViewer({viewer: null}, "booted"), /invalide/);
});

test("setup diagnostics distinguish empty catalogue, failed catalogue and ready simulator", async () => {
  function simulator(runList) {
    return new IosSimulator({ platform: "darwin", findDeveloper: () => "/Xcode", run: async (_cmd, args) => args.includes("list") ? runList() : "" });
  }
  const empty = rawCatalog();
  empty.devicetypes = [];
  empty.devices = {};
  assert.equal((await simulator(() => JSON.stringify(empty)).inspect()).setupState, "catalog-empty");
  const unreadable = await simulator(() => { throw Error("catalogue failure"); }).inspect();
  assert.equal(unreadable.setupState, "catalog-error");
  assert.match(unreadable.hint, /vérifiez les composants iOS/);
  const ready = await simulator(() => JSON.stringify(rawCatalog())).inspect();
  assert.equal(ready.setupState, "ready");
  assert.equal(ready.ready, true);
});

test("installation guide is visible before catalogue detection and uses the existing safe external-link bridge", () => {
  const root = path.resolve(__dirname, "..");
  const card = fs.readFileSync(path.join(root, "src/components/build-center/ios-test-card.tsx"), "utf8");
  const guide = fs.readFileSync(path.join(root, "src/components/build-center/ios-test-prerequisites.tsx"), "utf8");
  assert.ok(card.indexOf("<IosTestPrerequisites") < card.indexOf("{!catalog && <Button"));
  assert.match(card, /bridge\(\).shell.openExternal\(url\)/);
  assert.match(guide, /apps.apple.com\/fr\/app\/xcode\/id497799835/);
  assert.match(guide, /Première ouverture de Xcode/);
  assert.match(guide, /Installer le simulateur iOS/);
  assert.match(guide, /Node.js/);
  assert.match(guide, /CocoaPods \(si nécessaire\)/);
});

test("isolated source copy excludes generated Android data and refuses symlinks", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ios-copy-"));
  try {
    const source = path.join(root,"source"), copy = path.join(root,"copy");
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source,"package.json"), "{}");
    for (const name of ["node_modules", ".git", "android", "dist"]) {
      fs.mkdirSync(path.join(source,name));
      fs.writeFileSync(path.join(source,name,"file"), "ignored");
    }
    await copyProject(source,copy);
    assert.deepEqual(fs.readdirSync(copy), ["package.json"]);
    fs.writeFileSync(path.join(copy,"package.json"), "modified");
    assert.equal(fs.readFileSync(path.join(source,"package.json"),"utf8"), "{}");
    fs.symlinkSync(source,path.join(source,"link"));
    await assert.rejects(copyProject(source,path.join(root,"copy2")), /lien symbolique/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test("Xcode only accepts identified schemes and a simulator app inside derived output", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ios-settings-"));
  try {
    const project = path.join(root, "ios", "App");
    fs.mkdirSync(path.join(project,"App.xcodeproj"),{recursive:true});
    fs.mkdirSync(path.join(project,"App.xcworkspace"));
    assert.deepEqual(findContainer(root), ["-workspace",path.join(project,"App.xcworkspace")]);
    assert.equal(selectScheme(JSON.stringify({workspace:{schemes:["App","Pods"]}})), "App");
    assert.throws(() => selectScheme(JSON.stringify({workspace:{schemes:["A","B"]}})), /Plusieurs schémas/);
    const derived = path.join(root,"derived"), app = path.join(derived,"App.app");
    fs.mkdirSync(app,{recursive:true});
    const settings = { PRODUCT_TYPE:"com.apple.product-type.application", PLATFORM_NAME:"iphonesimulator", TARGET_BUILD_DIR:derived, FULL_PRODUCT_NAME:"App.app" };
    assert.equal(appFromSettings(JSON.stringify([{buildSettings:settings}]), derived), app);
    assert.throws(() => appFromSettings(JSON.stringify([{buildSettings:{...settings, PLATFORM_NAME:"iphoneos"}}]), derived), /application iOS/);
    const external = path.join(root,"App.app"); fs.mkdirSync(external);
    assert.throws(() => appFromSettings(JSON.stringify([{buildSettings:{...settings, TARGET_BUILD_DIR:root}}]), derived), /hors de la copie/);
    assert.match(testBundleId({id:"test"}, "unsafe\n"), /^app\.apppublisher\.test\.p[0-9a-f]{16}$/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

function fixture({ web = false, failLaunch = false, failBuild = false, viewer = "device-hub", lockError, installError, revisions = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ios-run-"));
  const source = path.join(root,"source"); fs.mkdirSync(source);
  const tmp = path.join(root,"temp"); fs.mkdirSync(tmp);
  const xcode = fakeXcode(root, "Xcode.app", viewer);
  const data = rawCatalog();
  let activeId = uuid;
  const calls = [];
  let revisionProbe = 0;
  if (web) fs.writeFileSync(path.join(source,"package.json"), JSON.stringify({name:"demo",scripts:{build:"vite build"}}));
  else fs.mkdirSync(path.join(source,"ios/App/App.xcodeproj"),{recursive:true});
  if (lockError) fs.writeFileSync(path.join(source, "package-lock.json"), '{"lockfileVersion":3}');
  fs.writeFileSync(path.join(source,"original.txt"),"untouched");
  const emulator = new IosSimulator({
    platform:"darwin", findDeveloper:() => xcode.developer, tempRoot:tmp, capacitorVersion:"8.5.0",
    analyze:() => ({ packageManager:"npm",webDir:"dist" }),
    run: async (cmd,args,opts) => {
      calls.push({cmd,args,cwd:opts?.cwd,commit:opts?.env?.VITE_GIT_COMMIT_SHA});
      if (cmd === "git") {
        assert.equal(opts.cwd, source);
        if (!revisions.length) throw Error("not a git repository");
        if (args.includes("--show-toplevel")) return source;
        if (args.includes("--verify")) return revisions[Math.min(revisionProbe, revisions.length - 1)];
        if (args[0] === "status") { revisionProbe++; return ""; }
      }
      if (cmd === "/usr/bin/xcrun") {
        assert.equal(args[0],"simctl");
        if(args[1] === "list") return JSON.stringify(data);
        if(args[1] === "create") {
          data.devices[runtime].push({ udid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", name:args[2], deviceTypeIdentifier:args[3],isAvailable:true,state:"Shutdown" });
          activeId = data.devices[runtime].at(-1).udid;
          return activeId;
        }
        assert.equal(args[2],activeId);
        if(args[1] === "boot") data.devices[runtime].find(d => d.udid === activeId).state = "Booted";
        if(args[1] === "install") assert.ok(fs.existsSync(args[3]));
        if(args[1] === "launch") return failLaunch ? "unconfirmed" : "com.example.demo: 123";
        if(args[1] === "get_app_container") {
          const installed = path.join(root, "Devices", activeId, "data/Containers/Bundle/Application", "app-id", "Demo.app");
          fs.mkdirSync(installed, { recursive: true });
          fs.writeFileSync(path.join(installed, "Info.plist"), "<plist/>");
          return installed;
        }
        return "";
      }
      if(cmd === "npm") {
        assert.notEqual(opts.cwd,source);
        if (args[0] === "ci" && lockError) throw new Error(lockError);
        if (args[0] === "install" && !args.includes("@capacitor/ios@8.5.0") && lockError) {
          if (installError) throw new Error(installError);
          fs.writeFileSync(path.join(opts.cwd, "package-lock.json"), '{"reconciled":true}');
        }
        if(args[0] === "install" && args.includes("@capacitor/ios@8.5.0")) {
          for (const name of ["core","cli","ios"]) {
            const folder = path.join(opts.cwd,"node_modules/@capacitor",name); fs.mkdirSync(folder,{recursive:true});
            fs.writeFileSync(path.join(folder,"package.json"),JSON.stringify({version:"8.5.0"}));
            if(name === "cli") { fs.mkdirSync(path.join(folder,"bin")); fs.writeFileSync(path.join(folder,"bin/capacitor"),""); }
          }
        }
        return "";
      }
      if(cmd === "node") {
        assert.notEqual(opts.cwd,source);
        if(args[1] === "add") fs.mkdirSync(path.join(opts.cwd,"ios/App/App.xcodeproj"),{recursive:true});
        return "";
      }
      if(cmd.endsWith("xcodebuild")) {
        if(args.includes("-checkFirstLaunchStatus")) return "";
        assert.notEqual(opts.cwd,source);
        if(args.includes("-list")) return JSON.stringify({project:{schemes:["App"]}});
        const derived = args[args.indexOf("-derivedDataPath") + 1];
        assert.ok(args.includes("CODE_SIGNING_ALLOWED=NO"));
        assert.ok(args.includes("iphonesimulator"));
        assert.ok(args.includes("platform=iOS Simulator,id="+activeId));
        if(args.includes("build")) {
          if(failBuild) throw Error("Compilation impossible");
          fs.mkdirSync(path.join(derived,"App.app"),{recursive:true});
          fs.writeFileSync(path.join(derived,"App.app/Info.plist"),"");
          return "";
        }
        if(args.includes("-showBuildSettings")) return JSON.stringify([{buildSettings:{
          PRODUCT_TYPE:"com.apple.product-type.application",PLATFORM_NAME:"iphonesimulator",TARGET_BUILD_DIR:derived,FULL_PRODUCT_NAME:"App.app",
        }}]);
      }
      if(cmd === "/usr/bin/plutil") return args[1] === "CFBundleShortVersionString" ? "1.2.3" : args[1] === "CFBundleVersion" ? "42" : "com.example.demo";
      if(cmd === "/usr/bin/open") return "";
      throw Error("Unknown command "+cmd+" "+args.join(" "));
    }
  });
  return { root, tmp, source, calls, emulator, start: selection => emulator.test({project:{id:"project",name:"Demo"},source,selection,progress:()=>{}}) };
}

test("native simulator build uses an isolated Debug target and verifies actual launch", async () => {
  const f = fixture();
  try {
    const result = await f.start({kind:"existing",id:uuid});
    const { deviceId, launchedAt, installIdentity, ...visible } = result;
    assert.deepEqual(visible,{ deviceName:"Mon iPhone",runtime:"iOS 18.5",bundleId:"com.example.demo",viewer:"device-hub",viewerOpened:true,versionName:"1.2.3",buildNumber:"42"});
    assert.equal(deviceId, uuid);
    assert.ok(Number.isFinite(Date.parse(launchedAt)));
    assert.ok(installIdentity.path.endsWith("Demo.app"));
    const boot = f.calls.findIndex(c => c.args.includes("bootstatus"));
    const launch = f.calls.findIndex(c => c.args[1] === "launch");
    const open = f.calls.findIndex(c => c.cmd === "/usr/bin/open");
    assert.ok(boot >= 0 && boot < launch && launch < open, "Device Hub must open after boot and app launch");
    assert.match(f.calls[open].args.at(-1), /devices:\/\/device\/open\?id=/);
    assert.equal(fs.readFileSync(path.join(f.source,"original.txt"),"utf8"),"untouched");
    assert.deepEqual(fs.readdirSync(f.tmp),[]);
    assert.equal(f.calls.some(c => c.args.includes("archive") || c.args.includes("erase") || c.args.includes("uninstall")),false);
  } finally { fs.rmSync(f.root,{recursive:true,force:true}); }
});

test("web-only project gets pinned Capacitor iOS and a new compatible iPad only in temporary copy", async () => {
  const f = fixture({web:true});
  try {
    const selection = {kind:"profile",id:ipad,runtimeId:runtime};
    await f.start(selection);
    await f.start(selection);
    assert.equal(f.calls.filter(c=>c.args[1] === "create").length,1);
    assert.ok(f.calls.some(c=>c.args.includes("@capacitor/ios@8.5.0")));
    assert.equal(fs.existsSync(path.join(f.source,"ios")),false);
    assert.equal(fs.existsSync(path.join(f.source,"capacitor.config.json")),false);
    assert.equal(fs.existsSync(path.join(f.source,"node_modules")),false);
    assert.deepEqual(fs.readdirSync(f.tmp),[]);
  } finally { fs.rmSync(f.root,{recursive:true,force:true}); }
});

test("clean source SHA reaches isolated web build; changed source is not attributed", async () => {
  const sha = "a".repeat(40);
  for (const [revisions, expected] of [[[sha, sha], sha], [[sha, "b".repeat(40)], undefined]]) {
    const f = fixture({ web: true, revisions });
    try {
      await f.start({ kind: "existing", id: uuid });
      const build = f.calls.find(c => c.cmd === "npm" && c.args[0] === "run" && c.args[1] === "build");
      assert.equal(build.commit, expected);
      assert.notEqual(build.cwd, f.source);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});
test("source provenance rejects dirty or unrelated repositories and removes inherited CI metadata", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ios-source-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const child = path.join(root, "sub"); fs.mkdirSync(child);
  const sha = "a".repeat(40);
  const run = async (_cmd, args) => args.includes("--show-toplevel") ? root : args.includes("--verify") ? sha : "";
  assert.equal(await sourceRevision(run, root, {}), sha);
  assert.equal(await sourceRevision(run, child, {}), null);
  const dirty = async (_cmd, args) => args[0] === "status" ? " M src/app.ts" : run(_cmd, args);
  assert.equal(await sourceRevision(dirty, root, {}), null);
  const env = { PATH: "path", VITE_GIT_COMMIT_SHA: "foreign", GITHUB_SHA: "foreign", VERCEL_GIT_COMMIT_SHA: "foreign" };
  assert.deepEqual(sourceBuildEnvironment(env, null), { PATH: "path" });
  assert.deepEqual(sourceBuildEnvironment(env, sha), { PATH: "path", VITE_GIT_COMMIT_SHA: sha });
  assert.equal(env.VITE_GIT_COMMIT_SHA, "foreign");
});
test("stale npm lockfile is reconciled once exclusively in the isolated simulator source", async () => {
  const f = fixture({ web: true, lockError: lockFailure });
  try {
    const result = await f.start({ kind: "existing", id: uuid });
    assert.equal(result.lockReconciled, true);
    assert.deepEqual(f.calls.filter(c=>c.cmd==="npm").map(c=>c.args[0]), ["ci", "install", "install", "run"]);
    assert.equal(fs.readFileSync(path.join(f.source, "package-lock.json"), "utf8"), '{"lockfileVersion":3}');
    assert.deepEqual(fs.readdirSync(f.tmp), []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("npm network and dependency conflicts are not bypassed and a failed fallback stops the test", async () => {
  for (const options of [{ lockError: "npm error code ENETUNREACH" }, { lockError: "npm error code ERESOLVE" }, { lockError: lockFailure, installError: "npm error code ERESOLVE" }]) {
    const f = fixture({ web: true, ...options });
    try {
      await assert.rejects(f.start({ kind: "existing", id: uuid }), /ENETUNREACH|ERESOLVE/);
      assert.equal(f.calls.filter(c=>c.cmd==="npm").length, options.installError ? 2 : 1);
      assert.equal(f.calls.some(c=>c.args[1] === "launch"), false);
      assert.deepEqual(fs.readdirSync(f.tmp), []);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});

test("build or launch errors never claim success, and clean the temporary copy", async () => {
  for (const options of [{failBuild:true},{failLaunch:true}]) {
    const f = fixture(options);
    try {
      await assert.rejects(f.start({kind:"existing",id:uuid}), /Compilation impossible|lancement n'a pas pu être confirmé/);
      if(options.failBuild) assert.equal(f.calls.some(c=>c.args[1] === "install"),false);
      assert.deepEqual(fs.readdirSync(f.tmp),[]);
    } finally { fs.rmSync(f.root,{recursive:true,force:true}); }
  }
});

test("native IPC binds stored project, requires confirmation and executes no store publication; Web cannot simulate success", () => {
  const root = path.resolve(__dirname,"..");
  const main = fs.readFileSync(path.join(root,"electron/main.cjs"),"utf8");
  const preload = fs.readFileSync(path.join(root,"electron/preload.cjs"),"utf8");
  const web = fs.readFileSync(path.join(root,"src/core/bridge/web.ts"),"utf8");
  const native = main.slice(main.indexOf("function requireIosTestProject"),main.indexOf('ipcMain.handle("android-test:inspect"'));
  assert.match(native,/durableStore.get\("projects"\)/);
  assert.match(native,/resolveWithinAllowed\(project.localPath\)/);
  assert.ok(native.indexOf("dialog.showMessageBox") < native.indexOf("iosSimulator.test"));
  assert.match(native,/ensureProjectTrusted\(source, trustStore, confirmProjectTrust\)/);
  assert.doesNotMatch(native,/googlePlayPublisher|publishTrack|signingSessions/);
  assert.match(preload,/inv\("ios-test:run", args\)/);
  assert.match(web,/async run\(\) \{ throw new Error\("Le test iOS/);
});
