/** Local iOS test evidence: only the exact simulator and installed app of this session. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const BUNDLE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const CHECKS = ["display", "navigation", "features", "rotation", "offline"];
const STATES = ["untested", "pass", "fail"];
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PROCESSES = ["runningboardd", "SpringBoard", "ReportCrash"];
const SIGNAL = /crash|watchdog|jetsam|SIGABRT|SIGSEGV/i;
function crashSignals(raw, bundle, since, until) {
  if (!BUNDLE.test(bundle) || !Number.isFinite(since)) throw new Error("Session de diagnostic invalide.");
  const events = JSON.parse(raw);
  if (!Array.isArray(events)) throw new Error("Format du journal iOS non reconnu.");
  const exact = new RegExp("(^|[^A-Za-z0-9.-])" + bundle.replace(/\./g, "\\.") + "(?![A-Za-z0-9.-])");
  const found = new Set();
  for (const event of events) {
    const process = path.basename(String(event?.processImagePath || event?.process || ""));
    const timestamp = Date.parse(event?.timestamp);
    const message = event?.eventMessage;
    if (!PROCESSES.includes(process) || !Number.isFinite(timestamp) || timestamp < since || timestamp > until ||
        typeof message !== "string" || !exact.test(message) || !SIGNAL.test(message)) continue;
    found.add(JSON.stringify([timestamp, process, message]));
  }
  return found.size;
}
function checklist(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Checklist invalide.");
  return Object.fromEntries(CHECKS.map(key => {
    if (!STATES.includes(value[key])) throw new Error("Checklist invalide.");
    return [key, value[key]];
  }));
}
function pngFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size < 24 || stat.size > 32 * 1024 * 1024) throw new Error("Capture PNG invalide.");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(8);
    fs.readSync(fd, header, 0, 8, 0);
    if (!header.equals(PNG)) throw new Error("Capture PNG invalide.");
  } finally { fs.closeSync(fd); }
}
class IosTestLab {
  constructor({ emulator, root, reveal, now = () => new Date().toISOString(), id = crypto.randomUUID }) {
    Object.assign(this, { emulator, root, reveal, now, id });
    this.active = null;
    this.busy = false;
  }
  read() {
    try {
      const file = path.join(this.root, "reports.json");
      if (fs.statSync(file).size > 8 * 1024 * 1024) throw new Error("Historique iOS trop volumineux.");
      const reports = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(reports)) throw new Error("Historique iOS invalide.");
      return reports;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }
  write(reports) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const temp = path.join(this.root, ".reports-" + this.id() + ".tmp");
    try {
      fs.writeFileSync(temp, JSON.stringify(reports, null, 2), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, path.join(this.root, "reports.json"));
    } finally { fs.rmSync(temp, { force: true }); }
  }
  update(report) { this.write([report, ...this.read().filter(r => r.id !== report.id)]); }
  publicReport(report) {
    const { deviceId, installIdentity, ...visible } = report;
    return { ...visible, active: this.active === report.id, deviceBound: Boolean(deviceId && installIdentity) };
  }
  history(projectId) {
    return this.read().filter(r => r.projectId === projectId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(r => this.publicReport(r));
  }
  begin(meta) {
    if (typeof meta.projectId !== "string" || !UUID.test(meta.deviceId) || !BUNDLE.test(meta.bundleId) ||
        !Number.isFinite(Date.parse(meta.launchedAt))) throw new Error("Session iOS invalide.");
    const report = {
      id: this.id(), projectId: meta.projectId, deviceId: meta.deviceId,
      deviceName: meta.deviceName, runtime: meta.runtime, bundleId: meta.bundleId,
      versionName: meta.versionName ?? null, buildNumber: meta.buildNumber ?? null,
      lockReconciled: Boolean(meta.lockReconciled), viewer: meta.viewer, viewerOpened: meta.viewerOpened,
      startedAt: meta.launchedAt, updatedAt: this.now(), finishedAt: null, installIdentity: meta.installIdentity,
      checklist: Object.fromEntries(CHECKS.map(key => [key, "untested"])), screenshots: [], crashCheck: null,
    };
    this.update(report);
    this.active = report.id;
    return this.publicReport(report);
  }
  find(projectId, id) {
    if (typeof id !== "string" || !UUID.test(id)) throw new Error("Session iOS invalide.");
    const report = this.read().find(r => r.id === id && r.projectId === projectId);
    if (!report) throw new Error("Session iOS introuvable.");
    return report;
  }
  async transport(report) {
    if (!report.installIdentity || !UUID.test(report.deviceId) || !BUNDLE.test(report.bundleId)) {
      throw new Error("Impossible de confirmer l’application installée. Relancez le test.");
    }
    const t = await this.emulator.tools();
    const catalog = await this.emulator.catalog(t);
    if (!catalog.devices.some(d => d.id === report.deviceId && d.state === "Booted")) {
      throw new Error("Cet appareil virtuel n’est plus démarré. Relancez le test.");
    }
    const actual = await this.emulator.appIdentity(t, report.deviceId, report.bundleId);
    if (!actual || JSON.stringify(actual) !== JSON.stringify(report.installIdentity)) {
      throw new Error("L’application installée a changé. Relancez le test.");
    }
    return t;
  }
  directory(report, create = false) {
    if (!UUID.test(report.id)) throw new Error("Session iOS invalide.");
    const root = fs.realpathSync(this.root);
    const directory = path.join(root, report.id);
    if (create && !fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) throw new Error("Dossier de captures invalide.");
    return directory;
  }
  revealCapture(projectId, sessionId, screenshotId) {
    const report = this.find(projectId, sessionId);
    if (typeof screenshotId !== "string" || !UUID.test(screenshotId) || !report.screenshots.some(s => s.id === screenshotId)) {
      throw new Error("Capture introuvable.");
    }
    const file = path.join(this.directory(report), screenshotId + ".png");
    pngFile(file);
    this.reveal(file);
  }
  async control({ projectId, sessionId, action, checklist: checks }) {
    if (this.busy) throw new Error("Une action iOS est déjà en cours.");
    if (!["capture", "crashes", "open-viewer", "checklist", "finish"].includes(action)) throw new Error("Action iOS inconnue.");
    const report = this.find(projectId, sessionId);
    if (this.active !== report.id) throw new Error("Cette session n’est plus active. Relancez un test.");
    this.busy = true;
    try {
      if (action === "checklist" || action === "finish") {
        report.checklist = checklist(checks);
        if (action === "finish") report.finishedAt = this.now();
      } else {
        const t = await this.transport(report);
        if (action === "open-viewer") Object.assign(report, await this.emulator.openViewer(t, report.deviceId));
        if (action === "capture") {
          const id = this.id();
          const file = path.join(this.directory(report, true), id + ".png");
          if (fs.existsSync(file)) throw new Error("Capture déjà existante.");
          try {
            await t.sim(["io", report.deviceId, "screenshot", "--type=png", file], 30000);
            pngFile(file);
            fs.chmodSync(file, 0o600);
            report.screenshots.push({ id, createdAt: this.now() });
            report.updatedAt = this.now();
            this.update(report);
          } catch (error) { fs.rmSync(file, { force: true }); throw error; }
          return this.publicReport(report);
        }
        if (action === "crashes") {
          const until = Date.parse(this.now());
          const started = Date.parse(report.startedAt);
          const elapsed = Math.max(1, Math.ceil((until - started) / 1000));
          const windowSeconds = Math.min(86400, elapsed);
          const predicate = '(' + PROCESSES.map(p => 'process == "' + p + '"').join(" OR ") +
            ') AND eventMessage CONTAINS[c] "' + report.bundleId + '" AND (' +
            ["crash", "watchdog", "jetsam", "SIGABRT", "SIGSEGV"].map(s => 'eventMessage CONTAINS[c] "' + s + '"').join(" OR ") + ')';
          let signals;
          try {
            const raw = await t.sim(["spawn", report.deviceId, "log", "show", "--style", "json", "--last", windowSeconds + "s", "--predicate", predicate], 60000);
            signals = crashSignals(raw, report.bundleId, Math.max(started, until - windowSeconds * 1000), Date.parse(this.now()));
          } catch { throw new Error("Le journal du simulateur n’a pas pu être analysé. Aucun résultat de diagnostic n’a été enregistré."); }
          report.crashCheck = { signals, checkedAt: this.now(), windowSeconds, limited: elapsed > windowSeconds };
        }
      }
      report.updatedAt = this.now();
      this.update(report);
      if (action === "finish") this.active = null;
      return this.publicReport(report);
    } finally { this.busy = false; }
  }
}
module.exports = { IosTestLab, crashSignals };
