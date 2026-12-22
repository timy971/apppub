/** Install the official pinned Android SDK command-line tools without replacing existing SDK files. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { sdkmanagerCandidates } = require("./android-sdk-manager.cjs");
const execute = promisify(execFile);

// Google Android Studio download page, pinned archive and SHA-256.
const BUILD = "15859902";
const ARCHIVES = {
  "darwin:arm64": ["mac_arm64", "835b62a26162b229b441d1f6d4680383815a270809eb33522c0d480fa5002c4e"],
  "darwin:x64": ["mac_x86_64", "c5a6378ab5cf7e0d5701921405115befff13e9ff7417fb588389338f8bd050f3"],
  "linux:x64": ["linux", "4e4c464f145a7512b57d088ac6c278c03c9eea610886b35a5e0804e74eedf583"],
};

function commandToolsArchive(platform = process.platform, arch = process.arch) {
  const entry = ARCHIVES[platform + ":" + arch];
  if (!entry) return null;
  const [name, sha256] = entry;
  return { url: "https://dl.google.com/android/repository/commandlinetools-" + name + "-" + BUILD + "_latest.zip", sha256, version: BUILD };
}

function fileExists(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function findCommandTools(sdk) {
  if (!sdk) return {};
  const legacy = path.join(sdk, "tools", "bin", "sdkmanager");
  const candidates = sdkmanagerCandidates(sdk).filter((candidate) => candidate !== legacy);
  candidates.push(path.join(sdk, "cmdline-tools", "bin", "sdkmanager"), legacy);
  for (const sdkmanager of candidates) {
    const avdmanager = path.join(path.dirname(sdkmanager), "avdmanager");
    if (fileExists(sdkmanager) && fileExists(avdmanager)) return { sdkmanager, avdmanager };
  }
  return {};
}

async function sha256(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function installCommandTools({ sdk, platform = process.platform, arch = process.arch, run = execute, checksum = sha256 }) {
  if (!sdk || !fs.statSync(sdk).isDirectory()) throw new Error("SDK Android introuvable.");
  if (findCommandTools(sdk).avdmanager) return { installed: false };
  const archive = commandToolsArchive(platform, arch);
  if (!archive) throw new Error("Installez Android SDK Command-line Tools dans le SDK Manager d'Android Studio.");
  const sdkReal = fs.realpathSync(sdk);
  const root = path.join(sdkReal, "cmdline-tools");
  fs.mkdirSync(root, { recursive: true });
  if (fs.realpathSync(root) !== root) throw new Error("Dossier des outils Android non standard. Utilisez le SDK Manager d'Android Studio.");
  const latest = path.join(root, "latest");
  // Use Google's documented standard layout for a fresh installation. If
  // latest already exists (even partly), leave it intact and use our own folder.
  const target = fs.existsSync(latest) ? path.join(root, "apppublisher-" + BUILD) : latest;
  if (fs.existsSync(target)) throw new Error("Une installation des outils Android existe déjà mais semble incomplète. Réparez-la dans Android Studio, sans supprimer les autres outils.");
  const staging = fs.mkdtempSync(path.join(root, ".apppublisher-download-"));
  const file = path.join(staging, "tools.zip");
  try {
    try {
      await run(platform === "darwin" ? "/usr/bin/curl" : "curl", [
        "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
        "--proto-redir", "=https", "--max-time", "900", "--max-filesize", "300000000",
        "--output", file, archive.url,
      ], { timeout: 920000, maxBuffer: 1024 * 1024, shell: false });
    } catch { throw new Error("Impossible de télécharger les outils Android depuis Google. Vérifiez la connexion et réessayez, ou utilisez le SDK Manager."); }
    if (await checksum(file) !== archive.sha256) throw new Error("L'intégrité du téléchargement Android n'a pas pu être vérifiée. Aucun outil n'a été installé.");
    // Unpack only after matching the official pinned archive checksum.
    await run(platform === "darwin" ? "/usr/bin/unzip" : "unzip", ["-q", file, "-d", staging], { timeout: 120000, maxBuffer: 1024 * 1024, shell: false });
    const extracted = path.join(staging, "cmdline-tools");
    const bin = path.join(extracted, "bin");
    if (!fileExists(path.join(bin, "sdkmanager")) || !fileExists(path.join(bin, "avdmanager")) ||
        !fileExists(path.join(extracted, "source.properties")) || !fs.statSync(path.join(extracted, "lib")).isDirectory()) {
      throw new Error("Le contenu des outils Android est incomplet.");
    }
    fs.chmodSync(path.join(bin, "sdkmanager"), 0o755);
    fs.chmodSync(path.join(bin, "avdmanager"), 0o755);
    if (fs.existsSync(target)) throw new Error("Les outils Android ont été installés entre-temps. Actualisez la liste.");
    // Move the entire verified directory atomically; preserve existing tools.
    fs.renameSync(extracted, target);
    if (!findCommandTools(sdk).avdmanager) throw new Error("Les nouveaux outils Android ne sont pas détectés.");
    return { installed: true };
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

module.exports = { commandToolsArchive, findCommandTools, installCommandTools };
