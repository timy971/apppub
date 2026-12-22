/** Parse only local SDK definitions and native-ABI Google Android images. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function nativeAbi(arch) {
  return arch === "arm64" ? "arm64-v8a" : arch === "x64" ? "x86_64" : null;
}

function safeDeviceId(id) {
  // IDs may contain spaces and parentheses (generic hardware profiles).
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_. ()-]{0,119}$/.test(id);
}

function classifyDevice(id, label, tag = "") {
  const descriptor = [id, label, tag].join(" ").replace(/[_-]/g, " ").toLowerCase();
  if (/\b(wear|watch|television|tv|automotive|car|desktop|chromebook|xr|headset|glasses)\b/.test(descriptor)) return null;
  if (/fold|flip|rollable|resizable|dual screen/.test(descriptor)) return "foldable";
  if (/tablet|nexus [79]\b|nexus 10\b|pixel c\b/.test(descriptor)) return "tablet";
  if (/compact|small phone|mini\b|pixel 4a\b|pixel 3a\b|pixel 5\b/.test(descriptor)) return "compact";
  if (/large phone|\bxl\b|\bultra\b|\bpro\b/.test(descriptor)) return "large";
  return "phone";
}

function parseDeviceCatalog(text) {
  const seen = new Set();
  const result = [];
  let device = null;
  const flush = () => {
    if (!device || !safeDeviceId(device.device) || !device.label || seen.has(device.device)) return;
    const category = classifyDevice(device.device, device.label, device.tag);
    if (!category) return;
    seen.add(device.device);
    result.push({ ...device, id: "sdk:" + device.device, category });
  };
  for (const line of String(text).split(/\r?\n/)) {
    const id = /^\s*id:\s*\d+\s+or\s+"([^"]+)"\s*$/i.exec(line);
    if (id) { flush(); device = { device: id[1], label: "", manufacturer: "", tag: "" }; continue; }
    if (!device) continue;
    const property = /^\s*(Name|OEM|Tag)\s*:\s*(.*?)\s*$/i.exec(line);
    if (!property) continue;
    const value = property[2].replace(/[\x00-\x1f\x7f]/g, "").slice(0, 140);
    if (property[1].toLowerCase() === "name") device.label = value;
    else if (property[1].toLowerCase() === "oem") device.manufacturer = value;
    else device.tag = value;
  }
  flush();
  return result.slice(0, 300);
}

function parseImageId(id, arch) {
  const abi = nativeAbi(arch);
  if (!abi || typeof id !== "string") return null;
  const match = /^system-images;android-(\d{2});(google_apis|google_apis_playstore);(arm64-v8a|x86_64)$/.exec(id);
  if (!match || match[3] !== abi || Number(match[1]) < (arch === "arm64" ? 30 : 29)) return null;
  return { id, api: Number(match[1]), tag: match[2], abi };
}

function imageFile(sdk, image) {
  return path.join(sdk, "system-images", "android-" + image.api, image.tag, image.abi, "system.img");
}

function localImages(sdk, arch) {
  if (!sdk) return [];
  let names;
  try { names = fs.readdirSync(path.join(sdk, "system-images")); } catch { return []; }
  const images = [];
  for (const name of names) {
    for (const tag of ["google_apis", "google_apis_playstore"]) {
      const image = parseImageId("system-images;" + name + ";" + tag + ";" + nativeAbi(arch), arch);
      if (image && fs.existsSync(imageFile(sdk, image))) images.push({ ...image, installed: true });
    }
  }
  return images.sort((a, b) => b.api - a.api || a.tag.localeCompare(b.tag));
}

function remoteImages(text, sdk, arch) {
  const images = new Map(localImages(sdk, arch).map((image) => [image.id, image]));
  for (const line of String(text).split(/\r?\n/)) {
    const id = line.trim().split(/\s*\|\s*/)[0];
    const image = parseImageId(id, arch);
    if (image && !images.has(id)) images.set(id, { ...image, installed: false });
  }
  return [...images.values()].sort((a, b) => b.api - a.api || Number(b.installed) - Number(a.installed) || a.tag.localeCompare(b.tag));
}

function shortHash(value) { return crypto.createHash("sha256").update(value).digest("hex").slice(0, 10); }
function deviceStem(device) {
  return device.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 46) + "_" + shortHash(device);
}

function validateCustom(spec) {
  if (!spec || !["phone", "tablet"].includes(spec.form)) throw new Error("Format personnalisé invalide.");
  const { width, height, density, ramMb } = spec;
  if (![width, height, density, ramMb].every(Number.isSafeInteger) ||
      width < 480 || width > 2560 || height < 640 || height > 3200 ||
      width * height > 8000000 || density < 120 || density > 640 ||
      ramMb < 1024 || ramMb > 4096 || ramMb % 256 !== 0) {
    throw new Error("Dimensions, densité ou mémoire hors limites. Choisissez entre 480–2560 × 640–3200 px, 120–640 dpi et 1–4 Go de RAM.");
  }
  return { form: spec.form, width, height, density, ramMb };
}

function customStem(spec) {
  return "Custom_" + spec.form + "_" + spec.width + "x" + spec.height + "_" + shortHash(JSON.stringify(spec));
}

function customConfig(spec) {
  return {
    "hw.lcd.width": String(spec.width),
    "hw.lcd.height": String(spec.height),
    "hw.lcd.density": String(spec.density),
    "hw.ramSize": String(spec.ramMb),
    "hw.initialOrientation": spec.width > spec.height ? "landscape" : "portrait",
    "skin.name": spec.width + "x" + spec.height,
    "skin.path": "_no_skin",
    "showDeviceFrame": "no",
  };
}

function readConfig(file) {
  if (!fs.statSync(file).isFile() || fs.statSync(file).size > 1024 * 1024) throw new Error("Configuration AVD invalide.");
  return fs.readFileSync(file, "utf8");
}

function ensureOwnedConfig(root, directory) {
  const canonicalRoot = fs.realpathSync(root);
  const canonicalDirectory = fs.realpathSync(directory);
  const file = fs.realpathSync(path.join(directory, "config.ini"));
  if (path.dirname(canonicalDirectory) !== canonicalRoot || file !== path.join(canonicalDirectory, "config.ini")) {
    throw new Error("Le profil personnalisé n'est pas dans le dossier AppPublisher autorisé.");
  }
  return file;
}

function configureCustomDevice(root, directory, spec, created) {
  const file = ensureOwnedConfig(root, directory);
  const content = readConfig(file);
  const wanted = customConfig(validateCustom(spec));
  if (!created) {
    const values = Object.fromEntries(content.split(/\r?\n/).flatMap((line) => {
      const i = line.indexOf("=");
      return i < 0 ? [] : [[line.slice(0, i).trim(), line.slice(i + 1).trim()]];
    }));
    if (!Object.entries(wanted).every(([key, value]) => values[key] === value)) throw new Error("Les paramètres de cet appareil personnalisé ont changé. Choisissez un autre format.");
    return;
  }
  const lines = content.split(/\r?\n/).filter((line) => !Object.hasOwn(wanted, line.split("=")[0].trim()));
  const updated = lines.join("\n").trimEnd() + "\n" + Object.entries(wanted).map(([key, value]) => key + "=" + value).join("\n") + "\n";
  const temporary = file + ".apppublisher-" + crypto.randomUUID();
  try {
    fs.writeFileSync(temporary, updated, { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

module.exports = {
  nativeAbi, safeDeviceId, classifyDevice, parseDeviceCatalog, parseImageId, imageFile, localImages, remoteImages,
  deviceStem, validateCustom, customStem, configureCustomDevice,
};
