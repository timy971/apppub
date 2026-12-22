const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { AndroidEmulator } = require("../electron/android-emulator.cjs");
const { parseDeviceCatalog, parseImageId, localImages, remoteImages, validateCustom, configureCustomDevice, deviceStem } = require("../electron/android-device-catalog.cjs");

const catalog = [
  ["pixel_8", "Pixel 8", "Google"], ["pixel_9_pro", "Pixel 9 Pro", "Google"],
  ["pixel_fold", "Pixel Fold", "Google"], ["medium_tablet", "Medium Tablet", "Generic"],
  ["small_phone", "Small Phone", "Generic"], ["Medium Phone", "Medium Phone", "Generic"],
  ["wear_os", "Wear OS", "Google"], ["android_tv", "Android TV", "Google"],
  ["-bad", "Bad", "Unknown"], ["pixel_8", "Duplicate", "Google"],
].map(([id, name, oem], index) => `id: ${index} or "${id}"\n    Name: ${name}\n    OEM : ${oem}\n---------`).join("\n");

test("SDK catalogue exposes phone, foldable and tablet profiles, ignoring unsupported and invalid entries", () => {
  const result = parseDeviceCatalog(catalog);
  assert.deepEqual(result.map((entry) => [entry.id, entry.category]), [
    ["sdk:pixel_8", "phone"], ["sdk:pixel_9_pro", "large"], ["sdk:pixel_fold", "foldable"],
    ["sdk:medium_tablet", "tablet"], ["sdk:small_phone", "compact"], ["sdk:Medium Phone", "phone"],
  ]);
  assert.equal(result[0].manufacturer, "Google");
  assert.notEqual(deviceStem("Medium Phone"), deviceStem("Medium_Phone"));
});
test("image catalogue combines installed and advertised images for the host ABI only", () => {
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-images-"));
  try {
    const installed = "system-images;android-35;google_apis_playstore;arm64-v8a";
    const file = path.join(sdk, "system-images/android-35/google_apis_playstore/arm64-v8a/system.img");
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "");
    const remote = "system-images;android-36;google_apis;arm64-v8a";
    const output = [remote, installed, "system-images;android-36;google_apis;x86_64", "system-images;android-36;android-tv;arm64-v8a", "system-images;android-36;google_apis;arm64-v8a;extra"].map((id) => id + " | 1 | Image").join("\n");
    assert.deepEqual(localImages(sdk, "arm64").map((image) => image.id), [installed]);
    assert.deepEqual(remoteImages(output, sdk, "arm64").map((image) => [image.id, image.installed]), [[remote, false], [installed, true]]);
    assert.equal(parseImageId(installed, "x64"), null);
    assert.equal(parseImageId(remote + "\n", "arm64"), null);
  } finally { fs.rmSync(sdk, { recursive: true, force: true }); }
});
test("custom dimensions are bounded and only the owned AVD config is updated", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-custom-"));
  const spec = { form: "phone", width: 1080, height: 2400, density: 420, ramMb: 2048 };
  try {
    for (const bad of [{ width: 0 }, { height: 10000 }, { ramMb: 2000 }, { density: "420" }, { form: "other" }, { width: 2560, height: 3200 }]) {
      assert.throws(() => validateCustom({ ...spec, ...bad }), /invalide|hors limites/);
    }
    const owned = path.join(root, "owned.avd");
    fs.mkdirSync(owned);
    const file = path.join(owned, "config.ini");
    fs.writeFileSync(file, "hw.lcd.width=900\nimage.sysdir.1=system-images/android-35\n");
    configureCustomDevice(root, owned, spec, true);
    const configured = fs.readFileSync(file, "utf8");
    assert.match(configured, /hw.lcd.width=1080/);
    assert.match(configured, /hw.lcd.height=2400/);
    assert.match(configured, /hw.lcd.density=420/);
    assert.match(configured, /hw.ramSize=2048/);
    assert.match(configured, /image.sysdir.1=system-images\/android-35/);
    assert.equal(configured.match(/hw.lcd.width=/g).length, 1);
    configureCustomDevice(root, owned, spec, false);
    assert.throws(() => configureCustomDevice(root, owned, { ...spec, density: 400 }, false), /ont changé/);
    assert.equal(fs.readFileSync(file, "utf8"), configured);
    const link = path.join(root, "linked.avd"); fs.mkdirSync(link);
    const target = path.join(root, "external.ini"); fs.writeFileSync(target, "untouched");
    fs.symlinkSync(target, path.join(link, "config.ini"));
    assert.throws(() => configureCustomDevice(root, link, spec, true), /dossier AppPublisher/);
    assert.equal(fs.readFileSync(target, "utf8"), "untouched");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("native selection validates SDK ids and images, creates native AVD once and reuses the saved custom configuration", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-integration-"));
  const sdk = path.join(root, "sdk");
  const customRoot = path.join(root, "custom");
  function touch(relative) {
    const file = path.join(sdk, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  try {
    for (const file of ["cmdline-tools/latest/bin/sdkmanager", "cmdline-tools/latest/bin/avdmanager", "emulator/emulator", "platform-tools/adb", "system-images/android-35/google_apis/arm64-v8a/system.img"]) touch(file);
    const installed = "system-images;android-35;google_apis;arm64-v8a";
    const remote = "system-images;android-36;google_apis;arm64-v8a";
    const created = new Set(["Pixel_8"]);
    const commands = [];
    let running = "Pixel_8";
    const em = new AndroidEmulator({
      sdkPath: () => sdk, customRoot, platform: "darwin", arch: "arm64",
      bundletool: async () => ({ command: "/bundletool", prefix: [] }),
      launch: async (_cmd, name) => { running = name; return {}; },
      run: async (cmd, args) => {
        commands.push(args);
        if (args[0] === "list" && args[1] === "device") return catalog;
        if (args.includes("--list")) return remote + " | 1 | Image";
        if (cmd.endsWith("/sdkmanager")) { touch("system-images/android-36/google_apis/arm64-v8a/system.img"); return ""; }
        if (args[0] === "-list-avds") return [...created].join("\n");
        if (args[0] === "create") {
          const name = args[args.indexOf("-n") + 1]; created.add(name);
          if (args.includes("-p")) { const directory = args[args.indexOf("-p") + 1]; fs.mkdirSync(directory); fs.writeFileSync(path.join(directory, "config.ini"), "hw.lcd.width=800\n"); }
          return "";
        }
        if (args[0] === "devices") return "emulator-5554 device";
        if (args.includes("emu")) return running + "\nOK";
        if (args.includes("getprop")) return "1";
        throw Error("Unexpected command");
      },
    });
    const details = await em.inspect();
    assert.deepEqual(details.devices, ["Pixel_8"]);
    assert.equal(details.dynamicCatalog, true);
    assert.equal(details.profiles.length, 6);
    assert.equal(details.customAvailable, true);
    await assert.rejects(em.describeSelection({ kind: "profile", id: "sdk:missing" }), /plus disponible/);
    await assert.rejects(em.describeSelection({ kind: "profile", id: "sdk:pixel_8", imageId: remote }), /pas dans la liste/);
    const images = await em.listImages();
    assert.equal(images[0].id, remote);
    const phone = { kind: "profile", id: "sdk:pixel_9_pro", imageId: remote };
    assert.match(await em.describeSelection(phone), /Pixel 9 Pro · API 36/);
    const first = await em.prepareDevice(phone, () => {});
    assert.match(first.name, /API_36_arm64_v8a/);
    const creation = commands.find((args) => args[0] === "create");
    assert.equal(creation[creation.indexOf("-d") + 1], "pixel_9_pro");
    assert.equal(creation[creation.indexOf("-k") + 1], remote);
    assert.ok(!creation.includes("-f"));
    const custom = { kind: "custom", id: "custom", custom: { form: "phone", width: 1080, height: 2400, density: 420, ramMb: 2048 }, imageId: installed };
    const customDevice = await em.prepareDevice(custom, () => {});
    const file = path.join(customRoot, customDevice.name + ".avd", "config.ini");
    assert.match(fs.readFileSync(file, "utf8"), /hw.lcd.height=2400/);
    await em.prepareDevice(custom, () => {});
    assert.equal(commands.filter((args) => args[0] === "create").length, 2);
    assert.ok(created.has("Pixel_8"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
