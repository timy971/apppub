import { useState } from "react";
import { Camera, CheckCircle2, Loader2, RotateCw, Wifi, WifiOff } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { bridge } from "@/core/bridge";
import type {
  AndroidTestAction, AndroidTestCheck, AndroidTestChecklist, AndroidTestCheckState, AndroidTestReport,
} from "@/core/bridge/types";

const CHECKS: { key: AndroidTestCheck; label: string; optional?: boolean }[] = [
  { key: "display", label: "Affichage et lisibilité des écrans" },
  { key: "navigation", label: "Navigation, boutons et retours" },
  { key: "features", label: "Fonctions principales de l’application" },
  { key: "rotation", label: "Rotation et adaptation de l’affichage", optional: true },
  { key: "offline", label: "Comportement avec une connexion dégradée", optional: true },
];

function manualPassed(report: AndroidTestReport) {
  return ["display", "navigation", "features"].every((key) => report.checklist[key as AndroidTestCheck] === "pass") &&
    !Object.values(report.checklist).includes("fail");
}
function manualLabel(report: AndroidTestReport) {
  if (Object.values(report.checklist).includes("fail")) return "Problème signalé";
  if (manualPassed(report)) return "Checklist validée";
  return "À vérifier";
}
const dateLabel = (value: string) => new Date(value).toLocaleString("fr-FR");
function errorText(reason: unknown) {
  return reason instanceof Error
    ? reason.message.replace(/^Error invoking remote method ['"]android-test:[^'"]+['"]:\s*(?:Error:\s*)?/, "")
    : "L’action n’a pas pu être effectuée.";
}

export function AndroidTestLabPanel({
  report, disabled, onBusy, onUpdated, onRefresh,
}: {
  report: AndroidTestReport;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onUpdated: (report: AndroidTestReport) => void;
  onRefresh: () => Promise<void>;
}) {
  const [checklist, setChecklist] = useState<AndroidTestChecklist>(report.checklist);
  const [working, setWorking] = useState<AndroidTestAction | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const locked = disabled || working !== null;

  async function act(action: AndroidTestAction) {
    if (locked) return;
    setWorking(action);
    onBusy(true);
    setError("");
    setFeedback("");
    try {
      const updated = await bridge().androidTest.control({
        projectId: report.projectId, sessionId: report.id, action,
        ...(action === "checklist" || action === "finish" ? { checklist } : {}),
      });
      onUpdated(updated);
      setFeedback(action === "capture" ? "Capture enregistrée." : action === "checklist" ? "Bilan enregistré." : action === "crashes" ? "Journal Android consulté." : "Réglage appliqué.");
    } catch (reason) {
      setError(errorText(reason));
      await onRefresh();
    } finally { setWorking(null); onBusy(false); }
  }

  return (
    <div className="space-y-4 rounded-xl border p-4">
      <div>
        <h3 className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-5 w-5 text-primary" /> Application ouverte — centre de tests</h3>
        <p className="mt-1 text-sm text-muted-foreground">v{report.versionName} · build {report.versionCode} · {report.deviceName}. La copie locale utilise une signature de test.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-2 rounded-lg border p-3">
          <h4 className="flex items-center gap-2 text-sm font-medium"><RotateCw className="h-4 w-4" /> Rotation de l’écran</h4>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={report.rotation === "rotate-0" ? "default" : "outline"} disabled={locked} onClick={() => void act("rotate-0")}>0°</Button>
            <Button size="sm" variant={report.rotation === "rotate-90" ? "default" : "outline"} disabled={locked} onClick={() => void act("rotate-90")}>90°</Button>
            <Button size="sm" variant="outline" disabled={locked} onClick={() => void act("rotation-original")}>Rétablir</Button>
          </div>
          <p className="text-xs text-muted-foreground">Certaines applications imposent leur orientation.</p>
        </div>
        <div className="space-y-2 rounded-lg border p-3">
          <h4 className="flex items-center gap-2 text-sm font-medium"><Wifi className="h-4 w-4" /> Conditions de connexion</h4>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={report.network === "offline" ? "default" : "outline"} disabled={locked} onClick={() => void act("offline")}><WifiOff className="h-4 w-4" /> Hors ligne</Button>
            <Button size="sm" variant={report.network === "slow" ? "default" : "outline"} disabled={locked} onClick={() => void act("slow")}>Réseau lent</Button>
            <Button size="sm" variant="outline" disabled={locked} onClick={() => void act("network-original")}>Rétablir</Button>
          </div>
          <p className="text-xs text-muted-foreground">Mode avion et Wi-Fi/données coupés, ou réseau cellulaire EDGE simulé. Contrôlez le résultat dans l’application.</p>
        </div>
        <div className="space-y-2 rounded-lg border p-3">
          <h4 className="flex items-center gap-2 text-sm font-medium"><Camera className="h-4 w-4" /> Captures d’écran</h4>
          <Button size="sm" variant="outline" disabled={locked} onClick={() => void act("capture")}>Capturer l’écran</Button>
          <CaptureLinks report={report} />
          <p className="text-xs text-muted-foreground">PNG local de l’écran actuel. Évitez les informations personnelles sur les captures destinées au Store.</p>
        </div>
        <div className="space-y-2 rounded-lg border p-3">
          <h4 className="text-sm font-medium">Crashs et blocages Android</h4>
          <Button size="sm" variant="outline" disabled={locked} onClick={() => void act("crashes")}>Vérifier les erreurs</Button>
          <CrashSummary report={report} />
          <p className="text-xs text-muted-foreground">Recherche d’événements Android depuis le lancement dans le journal disponible. Ne détecte pas toutes les erreurs Web ou fonctionnelles.</p>
        </div>
      </div>
      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Checklist manuelle</h4>
        {CHECKS.map(({ key, label, optional }) => (
          <label key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
            <span>{label}{optional && <span className="text-xs text-muted-foreground"> (facultatif)</span>}</span>
            <select className="rounded-md border bg-background px-2 py-1 text-sm" disabled={locked}
              value={checklist[key]} onChange={(event) => setChecklist((current) => ({ ...current, [key]: event.target.value as AndroidTestCheckState }))}>
              <option value="untested">Non testé</option><option value="pass">OK</option><option value="fail">Problème</option>
            </select>
          </label>
        ))}
        <p className="text-xs text-muted-foreground">Le bilan est valable uniquement pour cet appareil et cet AAB. Rien n’est publié automatiquement.</p>
      </div>
      {working && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Action en cours…</p>}
      {feedback && <p role="status" className="text-sm text-muted-foreground">{feedback}</p>}
      {error && <p role="alert" className="rounded-lg border border-danger/40 p-3 text-sm break-words">{error}</p>}
      {report.restorePending && <p className="text-xs text-muted-foreground">Des réglages de simulation sont actifs. Terminez le test pour les rétablir. En cas de fermeture soudaine, ils seront rétablis au prochain test sur cet appareil.</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={locked} onClick={() => void act("checklist")}>Enregistrer mon bilan</Button>
        <Button size="sm" disabled={locked} onClick={() => void act("finish")}>Terminer ce test</Button>
      </div>
    </div>
  );
}

function CaptureLinks({ report }: { report: AndroidTestReport }) {
  const [error, setError] = useState("");
  return (
    <div className="space-y-1">
      {report.screenshots.map((shot, index) => (
        <Button key={shot.id} variant="ghost" size="sm" className="h-auto px-1 text-xs"
          onClick={() => {
            setError("");
            void bridge().androidTest.revealCapture({ projectId: report.projectId, sessionId: report.id, screenshotId: shot.id })
              .catch((reason) => setError(errorText(reason)));
          }}>
          Afficher la capture {index + 1} · {dateLabel(shot.createdAt)}
        </Button>
      ))}
      {error && <p role="alert" className="text-xs">{error}</p>}
    </div>
  );
}

function CrashSummary({ report }: { report: AndroidTestReport }) {
  if (!report.crashCheck) return <p className="text-xs text-muted-foreground">Journal pas encore vérifié.</p>;
  const { crashes, anrs, checkedAt } = report.crashCheck;
  return <p className="text-sm">{crashes || anrs ? `${crashes} crash(s) · ${anrs} blocage(s) détecté(s)` : "Aucun crash ou blocage détecté dans le journal consulté."} <span className="text-xs text-muted-foreground">({dateLabel(checkedAt)})</span></p>;
}

export function AndroidTestHistory({ reports, recordId, artifactSha256 }: { reports: AndroidTestReport[]; recordId?: string; artifactSha256?: string }) {
  const [expanded, setExpanded] = useState(false);
  if (!reports.length) return null;
  const sameRecord = reports.filter((report) => report.recordId === recordId);
  const fingerprint = artifactSha256 ?? sameRecord[0]?.artifactSha256;
  const current = sameRecord.filter((report) => report.artifactSha256.toUpperCase() === fingerprint?.toUpperCase());
  const tested = new Set(current.map((report) => report.deviceName)).size;
  const confirmed = new Set(current.filter(manualPassed).map((report) => report.deviceName)).size;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Historique des tests</h3>
          <p className="text-xs text-muted-foreground">{tested} appareil(s) essayé(s) pour cet AAB · {confirmed} checklist(s) validée(s).</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}>{expanded ? "Réduire" : "Voir les rapports"}</Button>
      </div>
      {expanded && <div className="max-h-96 space-y-2 overflow-y-auto">
        {reports.map((report) => (
          <div key={report.id} className="space-y-1 rounded-md border p-3 text-sm">
            <p className="font-medium">{report.deviceName} · v{report.versionName} ({report.versionCode})</p>
            <p className="text-xs text-muted-foreground">{dateLabel(report.startedAt)} · {manualLabel(report)}{report.active ? " · En cours" : ""} · {report.artifactSha256.slice(0, 10)}</p>
            {report.restorePending && !report.active && <p className="text-xs">Rétablissement des réglages en attente du prochain test sur cet appareil.</p>}
            <CrashSummary report={report} />
            <CaptureLinks report={report} />
          </div>
        ))}
      </div>}
      {current.some((report) => !report.active && manualPassed(report)) && <Button asChild size="sm" variant="outline"><Link to="/publish">Continuer vers la publication</Link></Button>}
    </div>
  );
}
