/** Local test reports and narrowly scoped controls for the emulator selected by a verified AAB test. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { validAvd, validSerial } = require("./android-emulator.cjs");
const { isAndroidApplicationId } = require("./android-package-identity.cjs");

const CHECKS = ["display", "navigation", "features", "rotation", "offline"];
const STATES = ["untested", "pass", "fail"];
const ID = /^[a-f0-9-]{36}$/;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crashEvents(text, packageName, since) {
  if (!Number.isFinite(since) || !isAndroidApplicationId(packageName)) throw new Error("Horodatage du test indisponible : relancez le test.");
  const found = new Set();
  let crashes = 0, anrs = 0;
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+(?:\.\d+)?)\s+.*?\b(am_crash|am_anr)\s*:\s*\[\s*\d+\s*,\s*(\d+)\s*,\s*([^,\]]+)\s*,/);
    if (!m || Number(m[1]) < since) continue;
    const processName = m[4].trim();
    if (processName !== packageName && !processName.startsWith(packageName + ":")) continue;
    const key = [m[1], m[2], m[3], processName].join("|");
    if (found.has(key)) continue;
    found.add(key);
    if (m[2] === "am_crash") crashes++;
    else anrs++;
  }
  return { crashes, anrs };
}

function sanitizeChecklist(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Checklist invalide.");
  return Object.fromEntries(CHECKS.map((key) => {
    if (!STATES.includes(value[key])) throw new Error("Checklist invalide.");
    return [key, value[key]];
  }));
}

class AndroidTestLab {
  constructor({ emulator, root, reveal, now = () => new Date().toISOString(), id = crypto.randomUUID }) {
    this.emulator = emulator;
    this.root = root;
    this.reveal = reveal;
    this.now = now;
    this.id = id;
    this.active = null;
    this.busy = false;
  }

  read() {
    try {
      const file = path.join(this.root, "reports.json");
      if (fs.statSync(file).size > 8 * 1024 * 1024) throw new Error("Historique de test trop volumineux.");
      const reports = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(reports)) throw new Error("Historique de test invalide.");
      return reports;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  write(reports) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const target = path.join(this.root, "reports.json");
    const temporary = path.join(this.root, ".reports-" + this.id() + ".tmp");
    try {
      fs.writeFileSync(temporary, JSON.stringify(reports, null, 2), { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, target);
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  update(report) {
    const all = this.read();
    const others = all.filter((r) => r.id !== report.id);
    // Keep every report rather than silently deleting screenshots or previous results.
    this.write([report, ...others]);
  }

  publicReport(report) {
    const { baseline, serial, installedAt, startEpoch, ...visible } = report;
    return { ...visible, active: this.active?.id === report.id, restorePending: Boolean(baseline) };
  }

  history(projectId) {
    return this.read().filter((r) => r.projectId === projectId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((r) => this.publicReport(r));
  }

  begin(meta) {
    if (!validAvd(meta.deviceName) || !validSerial(meta.serial) || !isAndroidApplicationId(meta.packageName)) throw new Error("Appareil virtuel non valide.");
    const report = {
      id: this.id(), projectId: meta.projectId, recordId: meta.recordId,
      deviceName: meta.deviceName, packageName: meta.packageName, versionName: meta.versionName,
      versionCode: meta.versionCode, artifactSha256: meta.artifactSha256,
      serial: meta.serial, startEpoch: meta.startEpoch, installedAt: meta.installedAt,
      startedAt: this.now(), updatedAt: this.now(), checklist: Object.fromEntries(CHECKS.map((key) => [key, "untested"])),
      screenshots: [], network: "original", rotation: "original", crashCheck: null,
    };
    this.update(report);
    this.active = { id: report.id, serial: report.serial };
    return this.publicReport(report);
  }

  find(projectId, id) {
    if (typeof id !== "string" || !ID.test(id)) throw new Error("Session de test invalide.");
    const report = this.read().find((r) => r.id === id && r.projectId === projectId);
    if (!report) throw new Error("Session de test introuvable.");
    return report;
  }

  async transport(report, { restore = false } = {}) {
    const t = this.emulator.tools();
    if (!t.adb || !validAvd(report.deviceName) || !isAndroidApplicationId(report.packageName)) throw new Error("Téléphone virtuel indisponible.");
    const serial = await this.emulator.avdSerial(t, report.deviceName);
    if (!serial || !validSerial(serial) || (!restore && serial !== report.serial)) throw new Error("Le téléphone virtuel a changé ou a été fermé. Relancez le test.");
    const call = async (args, options = {}) => {
      if (await this.emulator.avdSerial(t, report.deviceName) !== serial) throw new Error("Le téléphone virtuel a été déconnecté.");
      const output = await this.emulator.run(t.adb, ["-s", serial, ...args], { env: t.env, timeout: 20000, ...options });
      if (typeof output === "string" && /^(?:KO:|Error:|SecurityException)/m.test(output)) throw new Error("L'émulateur a refusé la commande.");
      return output;
    };
    if (!restore) {
      const info = await call(["shell", "dumpsys", "package", report.packageName]);
      const updated = info.match(/\blastUpdateTime=([^\r\n]+)/)?.[1]?.trim() ?? null;
      if (Number(info.match(/\bversionCode=(\d+)\b/)?.[1]) !== report.versionCode ||
          (report.installedAt && updated !== report.installedAt)) {
        throw new Error("L'application installée a changé. Relancez le test de cet AAB.");
      }
    }
    return call;
  }

  async networkBaseline(call) {
    const values = {};
    for (const key of ["airplane_mode_on", "wifi_on", "mobile_data"]) {
      const value = String(await call(["shell", "settings", "get", "global", key])).trim();
      if (!/^[01]$/.test(value) && !(key === "wifi_on" && /^[23]$/.test(value)) &&
          !(key === "mobile_data" && value === "null")) {
        throw new Error("Impossible de mémoriser les réglages réseau de cet appareil. Utilisez les réglages Android de l'émulateur.");
      }
      values[key] = value;
    }
    return { airplane: values.airplane_mode_on === "1", wifi: ["1", "3"].includes(values.wifi_on), data: values.mobile_data === "null" ? null : values.mobile_data === "1", shaped: false };
  }

  async restoreNetwork(report, call) {
    const n = report.baseline?.network;
    if (!n) return;
    if (typeof n.airplane !== "boolean" || typeof n.wifi !== "boolean" ||
        (n.data !== null && typeof n.data !== "boolean")) throw new Error("Réglages réseau mémorisés invalides.");
    if (n.shaped) {
      await call(["emu", "network", "speed", "full"]);
      await call(["emu", "network", "delay", "none"]);
    }
    await call(["shell", "cmd", "connectivity", "airplane-mode", n.airplane ? "enable" : "disable"]);
    await call(["shell", "svc", "wifi", n.wifi ? "enable" : "disable"]);
    if (n.data !== null) await call(["shell", "svc", "data", n.data ? "enable" : "disable"]);
    delete report.baseline.network;
    report.network = "original";
  }

  async restoreRotation(report, call) {
    const rotation = report.baseline?.rotation;
    if (!rotation) return;
    if (!/^(?:free|lock [0-3])$/.test(rotation)) throw new Error("Rotation mémorisée invalide.");
    await call(["shell", "cmd", "window", "user-rotation", ...rotation.split(" ")]);
    delete report.baseline.rotation;
    report.rotation = "original";
  }

  async restore(report, call) {
    if (!report.baseline) return;
    try {
      await this.restoreNetwork(report, call);
      await this.restoreRotation(report, call);
    } finally {
      if (!Object.keys(report.baseline).length) delete report.baseline;
      report.updatedAt = this.now();
      this.update(report);
    }
  }

  async recoverDevice(deviceName) {
    // Restore only the exact AVD if a previous test was interrupted. Never
    // modify a different emulator or a physical phone.
    for (const previous of this.read().filter((r) => r.deviceName === deviceName && r.baseline)) {
      await this.restore(previous, await this.transport(previous, { restore: true }));
    }
  }

  async finishActive() {
    if (!this.active) return;
    const report = this.read().find((r) => r.id === this.active.id);
    if (report) {
      if (report.baseline) {
        try { await this.restore(report, await this.transport(report, { restore: true })); }
        catch { /* Preserve pending recovery; restore when this AVD next opens. */ }
      }
      report.finishedAt = this.now();
      this.update(report);
    }
    this.active = null;
  }

  async control({ projectId, sessionId, action, checklist }) {
    if (this.busy) throw new Error("Une action de test est déjà en cours.");
    this.busy = true;
    try {
      const report = this.find(projectId, sessionId);
      if (this.active?.id !== report.id) throw new Error("Cette session est terminée. Relancez le test pour contrôler le téléphone.");
      if (action === "checklist") {
        report.checklist = sanitizeChecklist(checklist);
      } else if (action === "finish") {
        if (checklist !== undefined) report.checklist = sanitizeChecklist(checklist);
        if (report.baseline) await this.restore(report, await this.transport(report, { restore: true }));
        report.finishedAt = this.now();
        this.active = null;
      } else {
        const call = await this.transport(report);
        if (action === "capture") {
          if (report.screenshots.length >= 20) throw new Error("Limite de 20 captures pour ce test. Relancez une session si nécessaire.");
          const png = await call(["exec-out", "screencap", "-p"], { encoding: "buffer" });
          if (!Buffer.isBuffer(png) || png.length < 24 || png.length > 16 * 1024 * 1024 || !png.subarray(0, 8).equals(PNG)) throw new Error("La capture d'écran est illisible.");
          const shot = { id: this.id(), createdAt: this.now() };
          const directory = path.join(this.root, report.id);
          fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
          if (!fs.realpathSync(directory).startsWith(fs.realpathSync(this.root) + path.sep)) {
            throw new Error("Dossier de captures non autorisé.");
          }
          const file = path.join(directory, shot.id + ".png");
          fs.writeFileSync(file, png, { mode: 0o600, flag: "wx" });
          report.screenshots.push(shot);
          try { this.update(report); } catch (error) { fs.rmSync(file, { force: true }); throw error; }
        } else if (action === "crashes") {
          if (!Number.isFinite(report.startEpoch)) throw new Error("L'heure de démarrage du test n'a pas pu être déterminée. Relancez le test.");
          const output = await call(["shell", "logcat", "-b", "events", "-d", "-v", "epoch", "-t", "2000", "-s", "am_crash", "am_anr"]);
          report.crashCheck = { ...crashEvents(output, report.packageName, report.startEpoch), checkedAt: this.now() };
        } else if (["rotate-0", "rotate-90"].includes(action)) {
          report.baseline ??= {};
          if (!report.baseline.rotation) {
            const rotation = String(await call(["shell", "cmd", "window", "user-rotation"])).trim();
            if (!/^(?:free|lock [0-3])$/.test(rotation)) throw new Error("Impossible de mémoriser la rotation actuelle. Utilisez la rotation dans l'émulateur.");
            report.baseline.rotation = rotation;
            this.update(report);
          }
          await call(["shell", "cmd", "window", "user-rotation", "lock", action === "rotate-0" ? "0" : "1"]);
          report.rotation = action;
        } else if (action === "rotation-original") {
          await this.restoreRotation(report, call);
        } else if (action === "offline" || action === "slow") {
          report.baseline ??= {};
          if (!report.baseline.network) report.baseline.network = await this.networkBaseline(call);
          if (action === "slow" && report.baseline.network.data === null) {
            throw new Error("Cet appareil n’a pas de réglage de données cellulaires disponible. Choisissez un téléphone virtuel pour simuler un réseau mobile lent.");
          }
          if (action === "slow") report.baseline.network.shaped = true;
          // Write recovery settings before changing any emulator state.
          this.update(report);
          await call(["shell", "cmd", "connectivity", "airplane-mode", action === "offline" ? "enable" : "disable"]);
          await call(["shell", "svc", "wifi", "disable"]);
          if (report.baseline.network.data !== null) await call(["shell", "svc", "data", action === "offline" ? "disable" : "enable"]);
          if (action === "slow") {
            await call(["emu", "network", "speed", "edge"]);
            await call(["emu", "network", "delay", "edge"]);
          }
          report.network = action;
        } else if (action === "network-original") {
          await this.restoreNetwork(report, call);
        } else throw new Error("Action de test inconnue.");
      }
      if (report.baseline && !Object.keys(report.baseline).length) delete report.baseline;
      report.updatedAt = this.now();
      this.update(report);
      return this.publicReport(report);
    } finally { this.busy = false; }
  }

  revealCapture(projectId, sessionId, screenshotId) {
    const report = this.find(projectId, sessionId);
    if (typeof screenshotId !== "string" || !ID.test(screenshotId) || !report.screenshots.some((s) => s.id === screenshotId)) throw new Error("Capture inconnue.");
    const file = fs.realpathSync(path.join(this.root, report.id, screenshotId + ".png"));
    const root = fs.realpathSync(this.root);
    if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) throw new Error("Capture indisponible.");
    this.reveal(file);
  }
}

module.exports = { AndroidTestLab, crashEvents, sanitizeChecklist };
