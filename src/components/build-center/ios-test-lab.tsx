import { useState } from "react";
import { Camera, CheckCircle2, ClipboardList, FolderOpen, History, Loader2, Smartphone, Stethoscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { bridge } from "@/core/bridge";
import type { AndroidTestCheck, AndroidTestCheckState, IosTestAction, IosTestReport } from "@/core/bridge/types";

const checks: { key: AndroidTestCheck; label: string; hint: string }[] = [
  { key: "display", label: "Affichage", hint: "Texte, boutons, défilement et zones proches de l’encoche." },
  { key: "navigation", label: "Navigation", hint: "Menus, retour, liens et écrans principaux." },
  { key: "features", label: "Fonctionnalités", hint: "Parcours essentiels de l’application." },
  { key: "rotation", label: "Portrait / paysage", hint: "Dans Device Hub : Controls → Device Orientation ; dans Simulator, menu Device ou Hardware → Rotate. Vérifiez le rendu dans les deux orientations autorisées." },
  { key: "offline", label: "Sans connexion", hint: "Sur un vrai iPhone en mode avion (Wi-Fi désactivé), ou dans un environnement de test réseau isolé. Le simulateur partage le réseau du Mac : AppPublisher ne le coupe pas." },
];
const states: { value: AndroidTestCheckState; label: string }[] = [
  { value: "untested", label: "Non testé" }, { value: "pass", label: "Réussi" }, { value: "fail", label: "À corriger" },
];
const date = (value: string) => new Date(value).toLocaleString("fr-FR");
function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method ['"]ios-test:[^'"]+['"]:\s*(?:Error:\s*)?/, "") : "L’action iOS a échoué.";
}
function version(report: IosTestReport) {
  return [report.versionName && "v" + report.versionName, report.buildNumber && "build " + report.buildNumber].filter(Boolean).join(" · ") || "Version non détectée";
}
function summary(report: IosTestReport) {
  return checks.map(c => report.checklist[c.key]).reduce((acc, value) => ({ ...acc, [value]: acc[value] + 1 }), { pass: 0, fail: 0, untested: 0 });
}
export function IosTestLabPanel({ report, disabled, onUpdated, onBusyChange }: {
  report: IosTestReport; disabled: boolean; onUpdated: (report: IosTestReport) => void; onBusyChange: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState<IosTestAction | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  async function act(action: IosTestAction, checklist = report.checklist) {
    if (busy || disabled) return;
    setBusy(action); onBusyChange(true); setError(""); setFeedback("");
    try {
      const updated = await bridge().iosTest.control({ projectId: report.projectId, sessionId: report.id, action, checklist });
      onUpdated(updated);
      setFeedback(action === "capture" ? "Capture enregistrée dans le rapport." :
        action === "open-viewer" ? updated.viewerOpened ? "Fenêtre du simulateur demandée." : "Ouvrez Device Hub ou Simulator depuis Xcode et sélectionnez cet appareil." :
        action === "crashes" ? "Diagnostic enregistré." : "Checklist enregistrée.");
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(null); onBusyChange(false); }
  }
  const locked = Boolean(busy) || disabled;
  const counts = summary(report);
  return (
    <section className="space-y-4 rounded-lg border border-success/40 p-4" aria-label="Laboratoire de test iOS">
      <div>
        <h3 className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-5 w-5 text-success" /> Session de test iOS</h3>
        <p className="mt-1 text-sm font-medium">{report.deviceName} · {report.runtime} · {version(report)}</p>
        <p className="text-xs text-muted-foreground break-all">{report.bundleId} · {date(report.startedAt)}</p>
        {report.lockReconciled && <p className="mt-2 text-xs text-muted-foreground">Dépendances npm recalculées uniquement dans la copie de test ; le projet d’origine est inchangé.</p>}
        {!report.deviceBound && <p className="mt-2 text-sm text-muted-foreground">L’installation n’a pas pu être identifiée avec certitude. La checklist reste disponible ; relancez un test pour les captures et diagnostics.</p>}
        {!report.viewerOpened && <p className="mt-2 text-xs text-muted-foreground">Ouvrez Xcode → Open Developer Tool → Device Hub (ou Simulator) et sélectionnez {report.deviceName}.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={locked || !report.deviceBound} onClick={() => void act("open-viewer")}><Smartphone className="h-4 w-4" /> Afficher le simulateur</Button>
        <Button size="sm" disabled={locked || !report.deviceBound} onClick={() => void act("capture")}><Camera className="h-4 w-4" /> Capturer l’écran</Button>
        <Button size="sm" variant="outline" disabled={locked || !report.deviceBound} onClick={() => void act("crashes")}><Stethoscope className="h-4 w-4" /> Vérifier les plantages</Button>
      </div>
      <p className="text-xs text-muted-foreground">La capture correspond à l’écran actuellement affiché sur cet appareil virtuel. Évitez les données personnelles.</p>
      <CaptureList report={report} />
      {report.crashCheck && <div className="rounded-md bg-muted p-3 text-sm" role="status">
        <p className="font-medium">{report.crashCheck.signals ? report.crashCheck.signals + " signal(aux) potentiel(s) de plantage" : "Aucun signal détecté dans le journal consulté"}</p>
        <p className="mt-1 text-xs text-muted-foreground">Analyse du journal iOS sur la période du test{report.crashCheck.limited ? " (dernières 24 heures seulement)" : ""}, le {date(report.crashCheck.checkedAt)}. Un événement n’est pas nécessairement un plantage ; l’absence de signal ne garantit pas la stabilité.</p>
      </div>}
      <div className="space-y-2 border-t pt-3">
        <h4 className="flex items-center gap-2 text-sm font-semibold"><ClipboardList className="h-4 w-4" /> Checklist de validation</h4>
        <p className="text-xs text-muted-foreground">{counts.pass} réussi(s) · {counts.fail} à corriger · {counts.untested} non testé(s). Les réponses sont enregistrées automatiquement.</p>
        {checks.map(check => <label key={check.key} className="flex flex-wrap items-start gap-2 rounded-md border p-2 text-sm">
          <span className="min-w-[10rem] flex-1"><span className="font-medium">{check.label}</span><span className="mt-1 block text-xs text-muted-foreground">{check.hint}</span></span>
          <select aria-label={check.label} className="rounded-md border bg-background px-2 py-1 text-sm" disabled={locked} value={report.checklist[check.key]} onChange={event => void act("checklist", { ...report.checklist, [check.key]: event.target.value as AndroidTestCheckState })}>
            {states.map(state => <option key={state.value} value={state.value}>{state.label}</option>)}
          </select>
        </label>)}
      </div>
      {busy && <p className="text-sm" role="status"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Enregistrement / analyse en cours…</p>}
      {error && <p className="text-sm text-destructive break-words" role="alert">{error}</p>}
      {feedback && <p className="text-sm text-muted-foreground" role="status">{feedback}</p>}
      <Button variant="outline" disabled={locked} onClick={() => void act("finish")}>Terminer et enregistrer le rapport</Button>
      <p className="text-xs text-muted-foreground">Terminer le rapport ne ferme pas le simulateur et ne publie pas l’application. Les éléments non testés restent non validés.</p>
    </section>
  );
}

function CaptureList({ report }: { report: IosTestReport }) {
  const [error, setError] = useState("");
  async function revealCapture(screenshotId: string) {
    setError("");
    try { await bridge().iosTest.revealCapture({ projectId: report.projectId, sessionId: report.id, screenshotId }); }
    catch (reason) { setError(errorText(reason)); }
  }
  return <div className="space-y-1">
    {report.screenshots.map(shot => <Button key={shot.id} variant="ghost" size="sm" className="max-w-full whitespace-normal text-left" onClick={() => void revealCapture(shot.id)}><FolderOpen className="h-4 w-4 shrink-0" /> Capture du {date(shot.createdAt)} · Finder</Button>)}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </div>;
}

export function IosTestHistory({ reports }: { reports: IosTestReport[] }) {
  if (!reports.length) return null;
  return <section className="space-y-2 rounded-lg border p-3" aria-label="Historique des tests iOS">
    <h3 className="flex items-center gap-2 font-medium"><History className="h-4 w-4" /> Historique iOS / iPadOS</h3>
    <p className="text-xs text-muted-foreground">Rapports et captures enregistrés localement sur ce Mac, pour cette application.</p>
    {reports.map(report => {
      const counts = summary(report);
      return <details key={report.id} className="rounded-md border p-2 text-sm">
        <summary className="cursor-pointer font-medium">{report.deviceName} · {report.runtime} · {version(report)} <span className="text-xs font-normal text-muted-foreground"> · {date(report.startedAt)}</span></summary>
        <p className="mt-2 text-xs text-muted-foreground">{report.active ? "En cours" : report.finishedAt ? "Terminé" : "Session interrompue / remplacée"} · {counts.pass}/5 réussi(s) · {counts.fail} à corriger · {counts.untested} non testé(s)</p>
        <p className="text-xs text-muted-foreground break-all">{report.bundleId}{report.lockReconciled ? " · dépendances recalculées dans la copie de test" : ""}</p>
        <ul className="my-2 space-y-1 text-xs">{checks.map(check => <li key={check.key}>{check.label} : {states.find(state => state.value === report.checklist[check.key])?.label}</li>)}</ul>
        {report.crashCheck && <p className="text-xs text-muted-foreground">{report.crashCheck.signals} signal(aux) potentiel(s) dans le journal consulté · {date(report.crashCheck.checkedAt)}. Diagnostic non exhaustif.</p>}
        <CaptureList report={report} />
      </details>;
    })}
  </section>;
}
