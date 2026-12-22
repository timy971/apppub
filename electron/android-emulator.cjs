/**
 * Local Android test bench. Only native, fixed SDK commands are permitted.
 * Never targets a physical device, wipes an AVD or touches publication keys.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFile, spawn } = require("node:child_process");
const { findCommandTools, commandToolsArchive } = require("./android-command-tools.cjs");
const { javaEnvironment } = require("./android-toolchain.cjs");
const { isAndroidApplicationId } = require("./android-package-identity.cjs");

const API = 35;
const PROFILES = [
  { id: "compact", label: "Téléphone compact (Pixel 4a)", device: "pixel_4a" },
  { id: "standard", label: "Téléphone standard (Pixel 7)", device: "pixel_7" },
  { id: "large", label: "Grand téléphone (Pixel 7 Pro)", device: "pixel_7_pro" },
  { id: "tablet", label: "Tablette (Pixel Tablet)", device: "pixel_tablet" },
];
const validAvd = (name) =>
  typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name);
const validSerial = (serial) => /^emulator-\d{4,5}$/.test(serial);

function listAvds(stdout) {
  return [...new Set(stdout.split(/\r?\n/).map((s) => s.trim()).filter(validAvd))];
}
function onlineEmulators(stdout) {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [serial, state] = line.trim().split(/\s+/);
    return validSerial(serial) && state === "device" ? [serial] : [];
  });
}

// Package Manager prints flattened ComponentNames. Accept only the selected
// application's components, never a system resolver or shell metacharacters.
function launcherComponents(stdout, packageName) {
  if (!isAndroidApplicationId(packageName)) return [];
  return [...new Set(String(stdout).split(/\r?\n/).map((line) => line.trim()).filter((line) => {
    const [owner, activity, extra] = line.split("/");
    return owner === packageName && extra === undefined &&
      typeof activity === "string" && activity.length <= 512 &&
      /^\.?[A-Za-z_][A-Za-z0-9_]*(?:[.$][A-Za-z0-9_]+)*$/.test(activity);
  }))];
}
function profilePlan(id, arch = process.arch) {
  const profile = PROFILES.find((p) => p.id === id);
  const abi = arch === "arm64" ? "arm64-v8a" : arch === "x64" ? "x86_64" : null;
  if (!profile || !abi) throw new Error("Profil de téléphone non disponible.");
  return {
    ...profile,
    abi,
    name: `AppPublisher_${profile.device}_API_${API}_${abi.replace(/-/g, "_")}`,
    image: `system-images;android-${API};google_apis;${abi}`,
  };
}

function selectProfileImage(sdk, plan) {
  const root = path.join(sdk, "system-images");
  const defaultPath = path.join(root, "android-" + API, "google_apis", plan.abi, "system.img");
  if (fs.existsSync(defaultPath)) return { ...plan, imagePath: defaultPath };
  let apis = [];
  try {
    apis = fs.readdirSync(root).map((name) => /^android-(\d+)$/.exec(name))
      .filter(Boolean).map((match) => Number(match[1])).filter((api) => api >= 29).sort((a, b) => b - a);
  } catch { /* No images yet: use the default image. */ }
  for (const api of apis) {
    for (const tag of ["google_apis", "google_apis_playstore"]) {
      const imagePath = path.join(root, "android-" + api, tag, plan.abi, "system.img");
      if (!fs.existsSync(imagePath)) continue;
      return {
        ...plan,
        name: "AppPublisher_" + plan.device + "_API_" + api + "_" + plan.abi.replace(/-/g, "_") + (tag === "google_apis_playstore" ? "_Play" : ""),
        image: "system-images;android-" + api + ";" + tag + ";" + plan.abi,
        imagePath,
      };
    }
  }
  return { ...plan, imagePath: defaultPath };
}

function execute(command, args, { env, timeout = 60_000, input, encoding = "utf8" } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { env, timeout, encoding, maxBuffer: 16 * 1024 * 1024, shell: false },
      (error, stdout, stderr) => {
        if (error) {
          const detail = `${stderr}\n${stdout}`.trim().slice(-1800);
          reject(new Error(detail || error.message));
        } else resolve(stdout);
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

function startEmulator(command, name, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["-avd", name], {
      env, detached: true, stdio: "ignore", shell: false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve(child);
    });
  });
}

class AndroidEmulator {
  constructor({ sdkPath, bundletool, run = execute, launch = startEmulator, sleep, now, platform = process.platform, arch = process.arch }) {
    this.sdkPath = sdkPath;
    this.bundletool = bundletool;
    this.run = run;
    this.launch = launch;
    this.sleep = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = now ?? Date.now;
    this.platform = platform;
    this.arch = arch;
  }

  tools() {
    const sdk = this.sdkPath();
    if (!sdk) return {};
    const { sdkmanager, avdmanager } = findCommandTools(sdk);
    const emulator = path.join(sdk, "emulator", "emulator");
    const adb = path.join(sdk, "platform-tools", "adb");
    const exists = (p) => Boolean(p && fs.existsSync(p));
    return {
      sdk, sdkmanager, avdmanager: exists(avdmanager) ? avdmanager : undefined,
      emulator: exists(emulator) ? emulator : undefined,
      adb: exists(adb) ? adb : undefined,
      env: { ...process.env, ...javaEnvironment(), ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk },
    };
  }

  async inspect() {
    if (!["darwin", "linux"].includes(this.platform) || !["arm64", "x64"].includes(this.arch)) {
      return { devices: [], profiles: [], ready: false, hint: "Ce premier module est disponible sur macOS et Linux compatibles." };
    }
    const t = this.tools();
    if (!t.sdk) return { devices: [], profiles: [], ready: false, hint: "Installez Android Studio et son SDK Android, puis cliquez sur Actualiser." };
    let devices = [];
    if (t.emulator && t.adb) {
      devices = listAvds(await this.run(t.emulator, ["-list-avds"], { env: t.env }));
    }
    // Never hide supported profiles just because a prerequisite is missing.
    // Existing AVDs remain immediately usable.
    const profiles = PROFILES.map(({ id, label }) => ({ id, label }));
    const profilesReady = Boolean(t.sdkmanager && t.avdmanager);
    const canInstallTools = !profilesReady && Boolean(commandToolsArchive(this.platform, this.arch));
    const bundle = await this.bundletool();
    const setupHint = profilesReady ? undefined :
      "Les outils de création de téléphones Android ne sont pas détectés. Installez-les pour créer ou réutiliser les autres modèles.";
    if (!bundle) return { devices, profiles, profilesReady, canInstallTools, setupHint, ready: false, hint: "Bundletool est introuvable. Mettez AppPublisher à jour ou installez bundletool." };
    return { devices, profiles, profilesReady, canInstallTools, setupHint, ready: true };
  }

  async avdSerial(t, name) {
    const connected = onlineEmulators(await this.run(t.adb, ["devices"], { env: t.env, timeout: 15_000 }));
    for (const serial of connected) {
      try {
        const output = await this.run(t.adb, ["-s", serial, "emu", "avd", "name"], { env: t.env, timeout: 10_000 });
        if (output.split(/\r?\n/)[0].trim() === name) return serial;
      } catch { /* Device may still be booting. */ }
    }
    return null;
  }

  async waitForBoot(t, name, child) {
    const deadline = this.now() + 240_000;
    while (this.now() < deadline) {
      const serial = await this.avdSerial(t, name);
      if (serial) {
        try {
          const completed = await this.run(t.adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], { env: t.env, timeout: 10_000 });
          if (completed.trim() === "1") return serial;
        } catch { /* Retry until boot/timeout. */ }
      }
      if (child && (child.exitCode != null || child.signalCode != null)) throw new Error("L'émulateur s'est arrêté au démarrage. Essayez de l'ouvrir dans Android Studio (Device Manager).");
      await this.sleep(2000);
    }
    throw new Error("Le téléphone virtuel ne répond pas encore. Attendez son démarrage puis réessayez, ou ouvrez-le dans Android Studio.");
  }

  async prepareDevice(selection, progress) {
    let t = this.tools();
    if (!t.sdk || !["darwin", "linux"].includes(this.platform)) throw new Error("SDK Android ou système non compatible.");
    let name;
    if (selection?.kind === "profile") {
      const plan = selectProfileImage(t.sdk, profilePlan(selection.id, this.arch));
      name = plan.name;
      if (!t.sdkmanager || !t.avdmanager) throw new Error("Installez Android SDK Command-line Tools depuis Android Studio.");
      const packages = [];
      if (!t.emulator) packages.push("emulator");
      if (!t.adb) packages.push("platform-tools");
      const imagePath = plan.imagePath;
      if (!fs.existsSync(imagePath)) packages.push(plan.image);
      if (packages.length) {
        progress("Téléchargement des composants Android (cela peut prendre plusieurs minutes)…");
        try {
          // No silent acceptance of new SDK licenses.
          await this.run(t.sdkmanager, [`--sdk_root=${t.sdk}`, ...packages], { env: t.env, timeout: 25 * 60_000 });
        } catch {
          throw new Error("Le téléchargement Android a échoué. Vérifiez la connexion, l'espace disque et les licences dans le SDK Manager d'Android Studio, puis réessayez.");
        }
        t = this.tools();
      }
      if (!t.emulator || !t.adb || !fs.existsSync(imagePath)) throw new Error("Composants Android incomplets. Terminez leur installation dans le SDK Manager.");
      const avds = listAvds(await this.run(t.emulator, ["-list-avds"], { env: t.env }));
      if (!avds.includes(name)) {
        progress("Création du téléphone virtuel…");
        try {
          await this.run(t.avdmanager, ["create", "avd", "-n", name, "-k", plan.image, "-d", plan.device], { env: t.env, input: "no\n" });
        } catch {
          throw new Error("Ce modèle n'a pas pu être créé. Mettez à jour Android SDK Command-line Tools ou créez un téléphone dans Device Manager d'Android Studio, puis actualisez.");
        }
      }
    } else if (selection?.kind === "existing" && validAvd(selection.id)) {
      name = selection.id;
      if (!t.emulator || !t.adb) throw new Error("Android Emulator et Platform-Tools sont nécessaires.");
      const avds = listAvds(await this.run(t.emulator, ["-list-avds"], { env: t.env }));
      if (!avds.includes(name)) throw new Error("Le téléphone sélectionné n'existe plus. Actualisez la liste.");
    } else throw new Error("Sélectionnez un téléphone virtuel valide.");
    progress("Démarrage du téléphone virtuel…");
    const running = await this.avdSerial(t, name);
    let child;
    if (!running) {
      // If an emulator is already starting, do not accidentally launch a second instance.
      const output = await this.run(t.adb, ["devices"], { env: t.env });
      if (output.split(/\r?\n/).some((line) => /^emulator-\d+\s+offline\b/.test(line))) {
        throw new Error("Un émulateur est en cours de démarrage. Attendez quelques instants et réessayez.");
      }
      child = await this.launch(t.emulator, name, t.env);
    }
    const serial = await this.waitForBoot(t, name, child);
    return { t, serial, name };
  }

  async resolveLauncher(t, serial, packageName) {
    const intent = [
      "--user", "current", "--query-flags", "0",
      "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
      "-p", packageName,
    ];
    const options = { env: t.env, timeout: 15_000 };
    const resolve = await this.run(t.adb, ["-s", serial, "shell", "cmd", "package", "resolve-activity", "--components", ...intent], options);
    const preferred = launcherComponents(resolve, packageName);
    if (preferred.length === 1) return preferred[0];
    // Multiple launcher icons may cause the resolver to return Android's own
    // chooser. Query actual launchable activities instead of launching it.
    const queried = await this.run(t.adb, ["-s", serial, "shell", "cmd", "package", "query-activities", "--components", ...intent], options);
    const candidates = launcherComponents(queried, packageName);
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) {
      throw new Error("L'application est installée, mais possède plusieurs entrées de lancement sans choix par défaut. Ouvrez-la depuis l'écran d'accueil de l'émulateur.");
    }
    return null;
  }

  async openApp(t, serial, name, packageName) {
    let component;
    try {
      component = await this.resolveLauncher(t, serial, packageName);
      if (!component) {
        // The freshly installed package may not have been indexed yet.
        await this.sleep(1500);
        if (await this.avdSerial(t, name) !== serial) throw new Error("Le téléphone virtuel a été déconnecté.");
        component = await this.resolveLauncher(t, serial, packageName);
      }
    } catch (error) {
      throw new Error(`L'application est installée, mais son activité de lancement n'a pas pu être déterminée. ${String(error.message ?? error).slice(-600)}`);
    }
    if (!component) {
      throw new Error("Le fichier est installé, mais Android ne trouve aucune activité de lancement pour cette application sur l'utilisateur actif. Vérifiez si son icône apparaît dans le téléphone virtuel ; si elle est absente, le manifeste Android doit être contrôlé.");
    }
    if (await this.avdSerial(t, name) !== serial) throw new Error("Le téléphone virtuel a été déconnecté.");
    // Launcher activities need not declare CATEGORY_DEFAULT. Starting the
    // explicit ComponentName avoids the implicit intent's default-only lookup.
    // adb shell parses remote shell syntax: quote nested class names with '$'.
    const remoteComponent = component.includes("$") ? `'${component}'` : component;
    let opened;
    try {
      opened = await this.run(t.adb, ["-s", serial, "shell", "am", "start", "-W", "--user", "current", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", remoteComponent], { env: t.env });
    } catch (error) {
      throw new Error(`L'application est installée, mais ne s'est pas ouverte. Ouvrez-la depuis l'écran d'accueil de l'émulateur. Détail : ${String(error.message ?? error).slice(-750)}`);
    }
    if (!/^Status:\s*ok\s*$/im.test(opened) || /\b(?:Error|Exception)(?:\s+type\s+\d+)?\s*:|\bSecurityException\b/i.test(opened)) {
      throw new Error("L'application est installée mais ne s'est pas ouverte. Ouvrez-la dans l'émulateur et vérifiez son démarrage.");
    }
  }

  async test({ aabPath, packageName, versionCode, selection, progress = () => {}, onDeviceReady = () => {} }) {
    if (!isAndroidApplicationId(packageName) || !Number.isSafeInteger(versionCode)) throw new Error("Identité Android invalide.");
    const bundle = await this.bundletool();
    if (!bundle) throw new Error("Bundletool est introuvable.");
    const { t, serial, name } = await this.prepareDevice(selection, progress);
    await onDeviceReady(name);
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "apppublisher-apks-"));
    const apks = path.join(temporary, "test.apks");
    try {
      // Explicitly use the isolated emulator; bundletool's debug signing is local only.
      progress("Conversion du fichier AAB en application installable…");
      await this.run(bundle.command, [...bundle.prefix, "build-apks", `--bundle=${aabPath}`, `--output=${apks}`, "--connected-device", `--device-id=${serial}`, `--adb=${t.adb}`], { env: t.env, timeout: 300_000 });
      if (await this.avdSerial(t, name) !== serial) throw new Error("Le téléphone virtuel a changé. Relancez le test.");
      progress("Installation de l'application sur le téléphone virtuel…");
      try {
        await this.run(bundle.command, [...bundle.prefix, "install-apks", `--apks=${apks}`, `--device-id=${serial}`, `--adb=${t.adb}`], { env: t.env, timeout: 180_000 });
      } catch (error) {
        if (/INSTALL_FAILED_(UPDATE_INCOMPATIBLE|VERSION_DOWNGRADE)/i.test(String(error))) {
          throw new Error("Une autre version ou signature est déjà installée. Choisissez un autre appareil virtuel ou désinstallez manuellement l'ancienne application si vous souhaitez effacer ses données.");
        }
        throw error;
      }
      if (await this.avdSerial(t, name) !== serial) throw new Error("Le téléphone virtuel a été déconnecté.");
      const installed = await this.run(t.adb, ["-s", serial, "shell", "dumpsys", "package", packageName], { env: t.env });
      if (Number(installed.match(/\bversionCode=(\d+)\b/)?.[1]) !== versionCode) throw new Error("La version installée ne correspond pas au fichier à tester.");
      // Capture the emulator clock before opening, so crash checks include startup.
      let startEpoch = null;
      try {
        const clock = (await this.run(t.adb, ["-s", serial, "shell", "date", "+%s"], { env: t.env, timeout: 10000 })).trim();
        if (/^\d{10}$/.test(clock)) startEpoch = Number(clock);
      } catch { /* The app can still be tested manually if the clock is unavailable. */ }
      progress("Ouverture de l'application…");
      await this.openApp(t, serial, name, packageName);
      return { deviceName: name, packageName, versionCode, serial, startEpoch,
        installedAt: installed.match(/\blastUpdateTime=([^\r\n]+)/)?.[1]?.trim() ?? null };
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
}

module.exports = { AndroidEmulator, listAvds, onlineEmulators, launcherComponents, profilePlan, selectProfileImage, validAvd, validSerial };
