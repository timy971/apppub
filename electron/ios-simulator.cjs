/** Local iOS testing only. No signing credentials, archives, or App Store actions. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { spawn } = require("node:child_process");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const TYPE = /^com\.apple\.CoreSimulator\.SimDeviceType\.[A-Za-z0-9-]+$/;
// Some newer runtimes have a device-specific suffix, e.g. iOS-27-2-iPhone19-4.
const RUNTIME = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-\d+(?:-\d+){1,2}(?:-[A-Za-z][A-Za-z0-9-]{0,80})?$/;
const BUNDLE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const label = (value) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 160) : "";
const family = (name) => /^iPhone\b/i.test(name) ? "iphone" : /^iPad\b/i.test(name) ? "ipad" : null;
const typeFamily = (id) => typeof id === "string" && TYPE.test(id) ? family(id.split(".").at(-1)) : null;
const available = (item) => item?.isAvailable === true || (item?.isAvailable === undefined && item?.availability === "(available)");
function versionNumber(version) {
  const match = /^(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?$/.exec(version || "");
  return match ? Number(match[1]) * 65536 + Number(match[2]) * 256 + Number(match[3] || 0) : null;
}
function parseCatalog(raw) {
  const data = typeof raw === "string" ? JSON.parse(raw) : raw;
  const runtimes = (Array.isArray(data?.runtimes) ? data.runtimes : []).filter((r) =>
    available(r) && RUNTIME.test(r.identifier) && versionNumber(r.version) !== null)
    .map(r => ({ id: r.identifier, name: label(r.name) || "iOS " + r.version, version: r.version,
      supported: Array.isArray(r.supportedDeviceTypes) ? r.supportedDeviceTypes.flatMap(t => {
        const id = typeof t === "string" ? t : t?.identifier;
        return typeof id === "string" && TYPE.test(id) ? [id] : [];
      }) : null }));
  const types = (Array.isArray(data?.devicetypes) ? data.devicetypes : []).filter(t => TYPE.test(t.identifier) && family(t.name))
    .map(t => ({ id: t.identifier, name: label(t.name), family: family(t.name), min: Number(t.minRuntimeVersion), max: Number(t.maxRuntimeVersion) }));
  const devices = [];
  for (const runtime of runtimes) {
    const list = data.devices?.[runtime.id];
    if (!Array.isArray(list)) continue;
    for (const device of list) {
      if (!available(device) || !UUID.test(device.udid)) continue;
      const type = types.find(t => t.id === device.deviceTypeIdentifier);
      const kind = type?.family ?? (device.deviceTypeIdentifier ? typeFamily(device.deviceTypeIdentifier) : family(device.name));
      if (!kind) continue;
      devices.push({ id: device.udid, name: label(device.name), family: kind, runtimeId: runtime.id, state: label(device.state), typeId: type?.id ?? device.deviceTypeIdentifier });
    }
  }
  const profiles = [];
  for (const runtime of runtimes) {
    const version = versionNumber(runtime.version);
    for (const type of types) {
      const knownRange = Number.isFinite(type.min) && Number.isFinite(type.max) && version >= type.min && version <= type.max;
      const alreadyExists = devices.some(d => d.runtimeId === runtime.id && d.typeId === type.id);
      if (!alreadyExists && (runtime.supported ? !runtime.supported.includes(type.id) : !knownRange)) continue;
      profiles.push({ id: type.id, name: type.name, family: type.family, runtimeId: runtime.id });
    }
  }
  return { runtimes: runtimes.map(({ supported, ...r }) => r), devices, profiles };
}

function resolveSelection(catalog, selection) {
  if (selection?.kind === "existing" && UUID.test(selection.id)) {
    const device = catalog.devices.find(d => d.id === selection.id);
    if (device) return device;
  }
  if (selection?.kind === "profile" && TYPE.test(selection.id) && RUNTIME.test(selection.runtimeId)) {
    const profile = catalog.profiles.find(d => d.id === selection.id && d.runtimeId === selection.runtimeId);
    if (profile) return profile;
  }
  throw new Error("Cet iPhone ou iPad n'est plus disponible. Actualisez le catalogue.");
}

function npmLockMismatch(message) {
  // Retry only the specific frozen-lockfile error, not network, script,
  // authentication, or peer dependency errors.
  const text = String(message ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  return /(?:npm ci|clean-install).*?(?:package\.json|package-lock\.json).*?(?:in sync|lockfileVersion)/is.test(text) ||
    /(?:can only install packages with an existing|can only install with an existing).*?(?:package-lock\.json|npm-shrinkwrap\.json)/is.test(text);
}

function commandFailure(command, code, stderr, stdout) {
  const clean = (stderr + "\n" + stdout).replace(/\x1b\[[0-9;]*m/g, "").trim();
  let detail = clean;
  if (path.basename(command) === "npm") {
    // npm appends several screens of usage help to EUSAGE errors. Keep the
    // cause at the beginning instead of reporting only the help at the end.
    const lines = clean.split(/\r?\n/);
    const usage = lines.findIndex(line => /^npm (?:error|ERR!)\s+(?:Usage:|Clean install a project|Options:)/i.test(line));
    if (usage > 0) {
      const first = lines.slice(0, usage).filter(line => !/^npm (?:warn|WARN)\b/i.test(line)).join("\n").trim();
      const log = lines.findLast(line => /complete log of this run can be found/i.test(line));
      if (first) detail = first + (log ? "\n" + log : "");
    }
  }
  if (detail.length > 2200) detail = detail.slice(0, 1000) + "\n…\n" + detail.slice(-1150);
  const error = new Error(detail || "Commande terminée avec le code " + code);
  error.npmLockMismatch = path.basename(command) === "npm" && npmLockMismatch(clean);
  return error;
}

function execute(command, args, { cwd, env, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", expired = false;
    const collect = (before, data) => (before + data.toString()).slice(-8 * 1024 * 1024);
    child.stdout.on("data", data => { stdout = collect(stdout, data); });
    child.stderr.on("data", data => { stderr = collect(stderr, data); });
    const timer = setTimeout(() => {
      expired = true;
      // Kill the entire build process group before removing the temporary project.
      try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
    }, timeout);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (expired) reject(new Error("Le délai maximal de cette étape a été dépassé."));
      else if (code !== 0) reject(commandFailure(command, code, stderr, stdout));
      else resolve(stdout);
    });
  });
}
function contained(root, file) {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative);
}
function inside(root, file) {
  const resolved = fs.realpathSync(file);
  if (!contained(fs.realpathSync(root), resolved)) throw new Error("Fichier situé hors de la copie de test.");
  return resolved;
}
const SKIP = new Set([".git", "node_modules", ".gradle", ".next", ".output", "dist", "dist-app", "DerivedData", "Pods", "xcuserdata", ".DS_Store"]);
async function copyProject(source, target) {
  await fs.promises.cp(source, target, {
    recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true,
    filter: async (from) => {
      if (from === source) return true;
      const parts = path.relative(source, from).split(path.sep);
      if (parts.some(part => SKIP.has(part)) || parts[0] === "android" ||
          /\.(?:p12|pfx|mobileprovision|jks|keystore|aab|ipa)$/i.test(parts.at(-1))) return false;
      const stat = await fs.promises.lstat(from);
      // A linked source could make build tools write back to the original project.
      if (stat.isSymbolicLink()) throw new Error("Le projet contient un lien symbolique. La copie de test isolée ne peut pas être garantie.");
      if (!stat.isFile() && !stat.isDirectory()) throw new Error("Le projet contient un fichier spécial non pris en charge.");
      return true;
    },
  });
}
// .git is intentionally excluded from the isolated copy. Capture source
// provenance before copying, not from an unrelated parent repository.
async function sourceRevision(run, source, env) {
  try {
    const git = args => run("git", args, { cwd: source, env, timeout: 10000 });
    const root = (await git(["rev-parse", "--show-toplevel"])).trim();
    if (fs.realpathSync(root) !== fs.realpathSync(source)) return null;
    const sha = (await git(["rev-parse", "--verify", "HEAD"])).trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return null;
    // Do not attribute locally edited or untracked sources to a commit.
    if ((await git(["status", "--porcelain", "--untracked-files=normal"])).trim()) return null;
    return sha;
  } catch { return null; }
}
function sourceBuildEnvironment(env, revision) {
  const clean = { ...env };
  // Do not inherit CI metadata from AppPublisher itself.
  delete clean.VITE_GIT_COMMIT_SHA;
  delete clean.GITHUB_SHA;
  delete clean.VERCEL_GIT_COMMIT_SHA;
  if (revision) clean.VITE_GIT_COMMIT_SHA = revision;
  return clean;
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function findContainer(root) {
  // Prefer CocoaPods workspace, then a single explicit project. Ignore generated
  // project.xcworkspace directories nested inside .xcodeproj.
  const directories = [path.join(root, "ios", "App"), path.join(root, "ios"), root];
  for (const directory of directories) {
    if (!fs.existsSync(directory)) continue;
    const files = fs.readdirSync(directory);
    const workspaces = files.filter(f => f.endsWith(".xcworkspace"));
    const projects = files.filter(f => f.endsWith(".xcodeproj"));
    const candidates = workspaces.length ? workspaces : projects;
    if (candidates.length > 1) throw new Error("Plusieurs projets Xcode ont été détectés. Ce cas nécessite une sélection manuelle dans Xcode.");
    if (candidates.length === 1) {
      const file = inside(root, path.join(directory, candidates[0]));
      return [workspaces.length ? "-workspace" : "-project", file];
    }
  }
  throw new Error("Aucun projet Xcode n'a été trouvé dans la copie de test.");
}
function selectScheme(output, configured) {
  const data = JSON.parse(output);
  const schemes = (data.workspace?.schemes ?? data.project?.schemes ?? []).filter(s => typeof s === "string" && s.length <= 160 && !s.startsWith("-") && !/[\r\n\x00]/.test(s));
  if (configured && schemes.includes(configured)) return configured;
  if (configured) throw new Error("Le schéma Xcode configuré est introuvable.");
  if (schemes.includes("App")) return "App";
  if (schemes.length === 1) return schemes[0];
  throw new Error("Plusieurs schémas Xcode sont disponibles. Renseignez le schéma iOS du projet dans AppPublisher ou utilisez Xcode.");
}
function appFromSettings(output, derived) {
  const settings = JSON.parse(output);
  if (!Array.isArray(settings)) throw new Error("Paramètres de compilation Xcode illisibles.");
  const found = new Set();
  for (const entry of settings) {
    const s = entry?.buildSettings;
    if (s?.PRODUCT_TYPE !== "com.apple.product-type.application" || s.PLATFORM_NAME !== "iphonesimulator" ||
        typeof s.TARGET_BUILD_DIR !== "string" || typeof s.FULL_PRODUCT_NAME !== "string" ||
        !/^[^/\\]+\.app$/.test(s.FULL_PRODUCT_NAME)) continue;
    const app = path.join(s.TARGET_BUILD_DIR, s.FULL_PRODUCT_NAME);
    if (fs.existsSync(app)) found.add(inside(derived, app));
  }
  if (found.size !== 1) throw new Error("Impossible d'identifier une application iOS de test unique dans la compilation.");
  return [...found][0];
}
function testBundleId(project, candidate) {
  for (const id of [project.publishing?.ios?.bundleId, candidate, project.publishing?.android?.applicationId]) {
    if (typeof id === "string" && id.length <= 155 && BUNDLE.test(id)) return id;
  }
  return "app.apppublisher.test.p" + crypto.createHash("sha256").update(String(project.id)).digest("hex").slice(0, 16);
}
function fixedVersion(value) { return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(value); }
function packageCommand(manager, action, packages = []) {
  if (action === "install") return manager === "npm" ? ["npm", ["install", "--include=dev", "--no-audit", "--no-fund"]]
    : [manager, ["install"]];
  if (action === "add") {
    return manager === "npm" ? ["npm", ["install", "--save-exact", "--include=dev", "--no-audit", "--no-fund", ...packages]]
      : [manager, ["add", "--exact", ...packages]];
  }
  return [manager, ["run", "build"]];
}

// Xcode 27 ships Device Hub outside Developer/Applications. Do not equate
// presence of the legacy Simulator.app with a full Xcode installation.
function xcodeDeveloper(candidate) {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)) return null;
  try {
    const directory = fs.realpathSync(candidate.endsWith(".app") ? path.join(candidate, "Contents", "Developer") : candidate);
    const contents = path.dirname(directory);
    if (path.basename(directory) !== "Developer" || path.basename(contents) !== "Contents" ||
        !path.basename(path.dirname(contents)).endsWith(".app")) return null;
    if (!fs.statSync(path.join(contents, "Info.plist")).isFile() ||
        !fs.statSync(path.join(directory, "usr", "bin", "xcodebuild")).isFile()) return null;
    return directory;
  } catch { return null; }
}

function simulatorViewer(developer) {
  const candidates = [
    { kind: "device-hub", file: path.join(developer, "..", "Applications", "DeviceHub.app") },
    { kind: "device-hub", file: path.join(developer, "Applications", "DeviceHub.app") },
    { kind: "simulator", file: path.join(developer, "Applications", "Simulator.app") },
    { kind: "simulator", file: path.join(developer, "..", "Applications", "Simulator.app") },
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate.file).isDirectory()) return candidate;
    } catch { /* Not present in this Xcode release. */ }
  }
  return null;
}

function setupError(setupState, message) {
  return Object.assign(new Error(message), { setupState });
}

class IosSimulator {
  constructor({ platform = process.platform, run = execute, tempRoot = os.tmpdir(), analyze, capacitorVersion, findDeveloper, applicationsDirs = ["/Applications", path.join(os.homedir(), "Applications")] } = {}) {
    this.platform = platform; this.run = run; this.tempRoot = tempRoot;
    this.analyze = analyze; this.capacitorVersion = capacitorVersion; this.findDeveloper = findDeveloper;
    this.applicationsDirs = applicationsDirs;
  }
  async developer() {
    if (this.platform !== "darwin") throw setupError("unsupported", "Le simulateur iOS est disponible uniquement sur macOS.");
    if (this.findDeveloper) return this.findDeveloper();
    let selected = "";
    try { selected = (await this.run("/usr/bin/xcode-select", ["-p"], { timeout: 10000 })).trim(); } catch {}
    const active = xcodeDeveloper(selected);
    if (active) return active;
    // xcode-select may still point at CommandLineTools. Use a full Xcode
    // locally, without sudo or changing the system's active developer directory.
    for (const directory of this.applicationsDirs) {
      const standard = xcodeDeveloper(path.join(directory, "Xcode.app"));
      if (standard) return standard;
      let entries = [];
      try { entries = fs.readdirSync(directory).filter(name => /^Xcode[^/]*\.app$/i.test(name)).sort(); } catch {}
      for (const name of entries) {
        const candidate = xcodeDeveloper(path.join(directory, name));
        if (candidate) return candidate;
      }
    }
    throw setupError("xcode-missing", "Xcode complet introuvable. Vérifiez sa présence dans Applications, puis Xcode → Settings → Locations → Command Line Tools, et actualisez.");
  }
  async tools() {
    const developer = await this.developer();
    const env = { ...process.env, DEVELOPER_DIR: developer };
    const xcode = path.join(developer, "usr/bin/xcodebuild");
    try { await this.run(xcode, ["-checkFirstLaunchStatus"], { env, timeout: 20000 }); }
    catch { throw setupError("xcode-setup", "Ouvrez Xcode, acceptez sa licence et terminez l'installation des composants initiaux."); }
    return { developer, env, xcode, viewer: simulatorViewer(developer),
      sim: (args, timeout = 120000) => this.run("/usr/bin/xcrun", ["simctl", ...args], { env, timeout }) };
  }
  async catalog(t) { return parseCatalog(await t.sim(["list", "-j"], 30000)); }
  async inspect() {
    try {
      const tools = await this.tools();
      const catalog = await this.catalog(tools);
      const ready = catalog.runtimes.length > 0 && (catalog.devices.length + catalog.profiles.length > 0);
      const setupState = ready ? "ready" : catalog.runtimes.length ? "catalog-empty" : "runtime-missing";
      return { ready, canDownload: true, setupState, viewer: tools.viewer?.kind ?? "manual", ...catalog,
        hint: ready ? undefined : setupState === "runtime-missing"
          ? "Aucune version iOS n'est installée. Cliquez sur Installer le simulateur iOS."
          : "Aucun iPhone ou iPad compatible détecté. Vérifiez les composants iOS de Xcode, puis actualisez." };
    } catch (error) {
      const setupState = error.setupState || "catalog-error";
      return { ready: false, canDownload: false, setupState, runtimes: [], devices: [], profiles: [],
        hint: setupState === "catalog-error"
          ? "Le catalogue iOS est inaccessible. Ouvrez Xcode et vérifiez les composants iOS dans Settings → Components, puis actualisez."
          : label(error.message) };
    }
  }
  async download(progress) {
    const t = await this.tools();
    progress("Téléchargement de la version iOS proposée par Xcode…");
    await this.run(t.xcode, ["-downloadPlatform", "iOS"], { env: t.env, timeout: 45 * 60 * 1000 });
  }
  async describe(selection) {
    const t = await this.tools();
    const catalog = await this.catalog(t);
    const device = resolveSelection(catalog, selection);
    return device.name + " · " + catalog.runtimes.find(r => r.id === device.runtimeId).name;
  }
  async prepareDevice(t, selection, progress) {
    const catalog = await this.catalog(t);
    const choice = resolveSelection(catalog, selection);
    let id = choice.id;
    if (selection.kind === "profile") {
      const name = "AppPublisher " + choice.name;
      const existing = catalog.devices.find(d => d.typeId === choice.id && d.runtimeId === choice.runtimeId && d.name === name);
      if (existing) id = existing.id;
      else {
        progress("Création du simulateur Apple…");
        id = (await t.sim(["create", name, choice.id, choice.runtimeId], 60000)).trim();
        if (!UUID.test(id)) throw new Error("Le simulateur créé n'a pas fourni un identifiant valide.");
      }
    }
    const refreshed = await this.catalog(t);
    const device = refreshed.devices.find(d => d.id === id && d.runtimeId === choice.runtimeId);
    if (!device) throw new Error("Le simulateur sélectionné n'est plus disponible.");
    if (device.state !== "Booted") {
      progress("Démarrage du simulateur Apple…");
      if (device.state !== "Booting") await t.sim(["boot", id], 60000);
    }
    await t.sim(["bootstatus", id, "-b"], 240000);
    return { id, name: device.name, runtime: refreshed.runtimes.find(r => r.id === device.runtimeId).name };
  }
  async appIdentity(t, id, bundle) {
    if (!UUID.test(id) || !BUNDLE.test(bundle)) throw new Error("Identité du simulateur invalide.");
    try {
      const container = (await t.sim(["get_app_container", id, bundle, "app"], 20000)).trim();
      if (!path.isAbsolute(container) || !container.endsWith(".app")) return null;
      const real = fs.realpathSync(container);
      const parts = real.split(path.sep);
      const device = parts.findIndex((part, index) => part === "Devices" && parts[index + 1]?.toLowerCase() === id.toLowerCase());
      if (device < 0 || parts.slice(device + 2, device + 6).join("/") !== "data/Containers/Bundle/Application") return null;
      const plist = path.join(real, "Info.plist");
      const stat = fs.lstatSync(plist);
      if (!stat.isFile()) return null;
      return { path: real, dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size };
    } catch { return null; }
  }
  async openViewer(t, id) {
    if (!UUID.test(id)) throw new Error("Identifiant de simulateur invalide.");
    const viewer = t.viewer;
    if (!viewer) return { viewer: "manual", viewerOpened: false };
    const open = args => this.run("/usr/bin/open", args, { env: t.env, timeout: 20000 });
    if (viewer.kind === "device-hub") {
      // Device Hub must receive the link AFTER the simulated device is booted.
      try {
        await open(["-a", viewer.file, "devices://device/open?id=" + id]);
        return { viewer: viewer.kind, viewerOpened: true };
      } catch {
        try { await open(["-a", viewer.file]); } catch {}
        return { viewer: viewer.kind, viewerOpened: false };
      }
    }
    try {
      // No legacy -CurrentDeviceUDID argument on an already booted device:
      // some releases display an erroneous duplicate-boot dialog.
      await open(["-a", viewer.file]);
      return { viewer: viewer.kind, viewerOpened: true };
    } catch { return { viewer: viewer.kind, viewerOpened: false }; }
  }
  async prepareSource(project, copy, t, progress) {
    const pkgFile = path.join(copy, "package.json");
    if (!fs.existsSync(pkgFile)) return; // Native Xcode project.
    const pkg = readJson(pkgFile);
    const analysis = this.analyze?.(copy) ?? {};
    const hasConfig = ["capacitor.config.ts", "capacitor.config.js", "capacitor.config.json"].some(f => fs.existsSync(path.join(copy, f)));
    const hasIos = fs.existsSync(path.join(copy, "ios"));
    if (!pkg.scripts?.build) {
      if (hasIos && !hasConfig) return;
      throw new Error("Aucun script npm « build » n'est défini dans le projet.");
    }
    if (!hasConfig && /next\s+build/i.test(pkg.scripts.build)) throw new Error("Un export web statique est nécessaire pour tester ce projet Next.js sur iOS.");
    if (hasConfig && analysis.blockers?.some(message => /config\.|webDir|appId|export web/i.test(message))) throw new Error("Vérifiez la configuration Capacitor et le dossier de sortie web.");
    const manager = ["npm", "bun", "yarn", "pnpm"].includes(analysis.packageManager) ? analysis.packageManager : "npm";
    const run = async (command, args) => this.run(command, args, { cwd: copy, env: t.env, timeout: 20 * 60 * 1000 });
    progress("Installation des dépendances dans la copie temporaire…");
    const install = manager === "npm" && (fs.existsSync(path.join(copy, "package-lock.json")) || fs.existsSync(path.join(copy, "npm-shrinkwrap.json")))
      ? ["npm", ["ci", "--include=dev", "--no-audit", "--no-fund"]] : packageCommand(manager, "install");
    let lockReconciled = false;
    try {
      await run(...install);
    } catch (error) {
      if (install[0] !== "npm" || install[1][0] !== "ci" ||
          !(error?.npmLockMismatch === true || npmLockMismatch(error?.message))) throw error;
      progress("Fichier de dépendances désynchronisé : mise à jour dans la copie de test uniquement…");
      await run(...packageCommand("npm", "install"));
      lockReconciled = true;
    }
    const installedVersion = (name) => {
      try { return readJson(path.join(copy, "node_modules", "@capacitor", name, "package.json")).version; } catch { return undefined; }
    };
    const version = installedVersion("core") ?? this.capacitorVersion;
    if (!fixedVersion(version)) throw new Error("Impossible de déterminer une version Capacitor compatible.");
    const missing = ["core", "cli", "ios"].filter(name => installedVersion(name) !== version);
    if (missing.length) {
      progress("Préparation des composants Capacitor iOS…");
      await run(...packageCommand(manager, "add", missing.map(name => "@capacitor/" + name + "@" + version)));
    }
    if (!hasConfig) {
      const webDir = analysis.webDir || "dist";
      if (path.isAbsolute(webDir) || webDir.split(/[\\/]/).includes("..") || webDir === ".") throw new Error("Dossier web invalide.");
      fs.writeFileSync(path.join(copy, "capacitor.config.json"), JSON.stringify({
        appId: testBundleId(project, undefined), appName: label(project.name) || "Application", webDir,
      }, null, 2), { flag: "wx" });
    }
    progress("Compilation de l'application web…");
    await run(...packageCommand(manager, "build"));
    const cap = inside(copy, path.join(copy, "node_modules", "@capacitor", "cli", "bin", "capacitor"));
    const node = "node";
    progress("Préparation du projet iOS temporaire…");
    if (!hasIos) {
      // SPM avoids a separate CocoaPods installation for fresh modern projects.
      const manager = Number(version.split(".")[0]) >= 6 ? ["--packagemanager", "SPM"] : [];
      await run(node, [cap, "add", "ios", ...manager]);
    }
    await run(node, [cap, "sync", "ios"]);
    return { lockReconciled };
  }
  async test({ project, source, selection, progress }) {
    const t = await this.tools();
    // Reject stale or forged selections before performing project work.
    resolveSelection(await this.catalog(t), selection);
    const directory = await fs.promises.mkdtemp(path.join(this.tempRoot, "apppublisher-ios-test-"));
    try {
      const copy = path.join(directory, "source");
      const derived = path.join(directory, "derived");
      progress("Création d'une copie isolée du projet…");
      const revisionBefore = await sourceRevision(this.run, source, t.env);
      await copyProject(source, copy);
      const revisionAfter = await sourceRevision(this.run, source, t.env);
      const revision = revisionBefore && revisionBefore === revisionAfter ? revisionBefore : null;
      const preparation = await this.prepareSource(project, copy, { ...t, env: sourceBuildEnvironment(t.env, revision) }, progress);
      const choices = findContainer(copy);
      const device = await this.prepareDevice(t, selection, progress);
      progress("Recherche du schéma Xcode…");
      const runXcode = args => this.run(t.xcode, args, { cwd: copy, env: t.env, timeout: 20 * 60 * 1000 });
      const scheme = selectScheme(await runXcode([...choices, "-list", "-json"]), project.publishing?.ios?.scheme);
      const build = [...choices, "-scheme", scheme, "-configuration", "Debug", "-sdk", "iphonesimulator",
        "-destination", "platform=iOS Simulator,id=" + device.id, "-derivedDataPath", derived,
        "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO"];
      progress("Compilation iOS pour le simulateur…");
      await runXcode([...build, "-quiet", "build"]);
      const app = appFromSettings(await runXcode([...build, "-showBuildSettings", "-json"]), derived);
      const bundle = (await this.run("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", inside(app, path.join(app, "Info.plist"))], { env: t.env })).trim();
      if (!BUNDLE.test(bundle)) throw new Error("Identifiant de l'application iOS invalide.");
      progress("Installation et ouverture de l'application…");
      const latest = await this.catalog(t);
      if (!latest.devices.some(d => d.id === device.id && d.state === "Booted")) throw new Error("Le simulateur a été arrêté. Relancez le test.");
      await t.sim(["install", device.id, app], 180000);
      const launchedAt = new Date().toISOString();
      const launched = await t.sim(["launch", device.id, bundle], 60000);
      if (!launched.trim().startsWith(bundle + ":") || !/:[ \t]*\d+\s*$/.test(launched)) throw new Error("L'application est installée, mais son lancement n'a pas pu être confirmé.");
      progress("Ouverture de la fenêtre du simulateur Apple…");
      const viewer = await this.openViewer(t, device.id);
      const installIdentity = await this.appIdentity(t, device.id, bundle);
      const readVersion = async key => {
        try {
          const value = (await this.run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", inside(app, path.join(app, "Info.plist"))], { env: t.env, timeout: 10000 })).trim();
          return /^\d+(?:\.\d+){0,3}$/.test(value) ? value : null;
        } catch { return null; }
      };
      const [versionName, buildNumber] = await Promise.all([readVersion("CFBundleShortVersionString"), readVersion("CFBundleVersion")]);
      return { deviceName: device.name, runtime: device.runtime, bundleId: bundle, ...viewer, deviceId: device.id, launchedAt, installIdentity, versionName, buildNumber,
        ...(preparation?.lockReconciled ? { lockReconciled: true } : {}) };
    } finally { await fs.promises.rm(directory, { recursive: true, force: true }); }
  }
}
module.exports = { IosSimulator, parseCatalog, resolveSelection, copyProject, findContainer, selectScheme, appFromSettings, testBundleId, xcodeDeveloper, simulatorViewer, commandFailure, npmLockMismatch, sourceRevision, sourceBuildEnvironment };
