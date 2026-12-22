import { useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { bridge } from "@/core/bridge";
import type { AndroidTestDevices, AndroidTestReport, AndroidTestSelection } from "@/core/bridge/types";
import { HistoryService } from "@/core/history/service";
import type { Project, PublishRecord } from "@/core/types";
import { AndroidTestLabPanel, AndroidTestHistory } from "./android-test-lab";
import { AndroidDevicePicker, defaultCustom, validCustom } from "./android-device-picker";

function androidTestError(reason: unknown, fallback: string): string {
  if (!(reason instanceof Error)) return fallback;
  // Electron prepends the IPC method to native errors. Keep the actual
  // diagnostic rather than exposing the transport error to the user.
  return reason.message.replace(/^Error invoking remote method ['"]android-test:[^'"]+['"]:\s*(?:Error:\s*)?/, "") || fallback;
}

export function AndroidTestCard({
  project,
  revision,
  building,
}: {
  project: Project;
  revision: string;
  building: boolean;
}) {
  const record = useMemo(
    () => HistoryService.forProject(project.id).find(
      (entry) => entry.outcome === "success" &&
        entry.version === project.currentVersion &&
        entry.build === project.currentBuild &&
        entry.artifactPath?.toLowerCase().endsWith(".aab"),
    ),
    [project.id, project.currentVersion, project.currentBuild, revision],
  );
  return <TestPanel key={`${project.id}:${record?.id ?? "none"}`} project={project} record={record} building={building} />;
}

function TestPanel({ project, record, building }: { project: Project; record?: PublishRecord; building: boolean }) {
  const [devices, setDevices] = useState<AndroidTestDevices | null>(null);
  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const [imageId, setImageId] = useState("");
  const [custom, setCustom] = useState(defaultCustom);
  const [loadingImages, setLoadingImages] = useState(false);
  const [loading, setLoading] = useState(false);
  const [installingTools, setInstallingTools] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [reports, setReports] = useState<AndroidTestReport[]>([]);
  const [labBusy, setLabBusy] = useState(false);
  const activeReport = reports.find((report) => report.active && report.recordId === record?.id);

  async function refreshHistory() {
    try { setReports(await bridge().androidTest.history(project.id)); }
    catch (reason) { setError(androidTestError(reason, "Impossible de charger l’historique des tests.")); }
  }

  useEffect(() => {
    let active = true;
    if (bridge().runtime === "electron") {
      void bridge().androidTest.history(project.id).then((next) => {
        if (active) setReports(next);
      }).catch((reason) => {
        if (active) setError(androidTestError(reason, "Impossible de charger l’historique des tests."));
      });
    }
    return () => { active = false; };
  }, [project.id]);

  useEffect(() => {
    if (!busy) return;
    let active = true;
    const poll = () => {
      void bridge().androidTest.status().then((status) => {
        if (active && status?.projectId === project.id) setStage(status.stage);
      }).catch(() => { /* Keep the last known progress instead of interrupting the test. */ });
    };
    const timer = window.setInterval(poll, 1500);
    poll();
    return () => { active = false; window.clearInterval(timer); };
  }, [busy, project.id]);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const next = await bridge().androidTest.inspect();
      setDevices(next);
      setImageId("");
      setSelection((previous) => {
        const choices = [
          ...next.devices.map((name) => `existing:${name}`),
          ...next.profiles.map((profile) => `profile:${profile.id}`),
          ...(next.customAvailable ? ["custom:custom"] : []),
        ];
        return choices.includes(previous)
          ? previous
          : next.devices.length ? `existing:${next.devices[0]}`
            : next.profiles.some((profile) => profile.id === "standard") ? "profile:standard"
              : choices[0] ?? "";
      });
    } catch (reason) {
      setDevices(null);
      setError(androidTestError(reason, "Impossible de détecter les appareils virtuels."));
    } finally { setLoading(false); }
  }

  async function run() {
    if (!record || !selection || !devices?.ready || building || busy || labBusy || activeReport || installingTools || loadingImages || loading) return;
    const separator = selection.indexOf(":");
    const kind = selection.slice(0, separator);
    if (!["existing", "profile", "custom"].includes(kind)) return;
    if (kind !== "existing" && devices.profilesReady === false) return;
    if (kind === "custom" && (!devices.customAvailable || !validCustom(custom))) return;
    const id = selection.slice(separator + 1);
    const image = imageId ? { imageId } : {};
    const target: AndroidTestSelection = kind === "existing" ? { kind, id } :
      kind === "custom" ? { kind, id: "custom", custom, ...image } : { kind: "profile", id, ...image };
    setBusy(true);
    setError("");
    setStage("Préparation du test…");
    try {
      const next = await bridge().androidTest.run({ projectId: project.id, recordId: record.id, selection: target });
      if (!next.cancelled) setReports((previous) => [next.report, ...previous.map((report) => ({ ...report, active: false }))]);
    } catch (reason) {
      setError(androidTestError(reason, "Le test Android n’a pas pu démarrer."));
    } finally { await refreshHistory(); setBusy(false); }
  }

  async function installTools() {
    if (installingTools || busy || labBusy || building || activeReport || loadingImages) return;
    setInstallingTools(true);
    setError("");
    try {
      const result = await bridge().androidTest.installTools(project.id);
      if (!result.cancelled) await refresh();
    } catch (reason) {
      setError(androidTestError(reason, "Impossible d’installer les outils Android."));
    } finally { setInstallingTools(false); }
  }

  async function listImages() {
    if (loadingImages || busy || loading || building || installingTools || labBusy || activeReport) return;
    setLoadingImages(true);
    setError("");
    try {
      const images = await bridge().androidTest.listImages(project.id);
      setDevices((previous) => previous ? { ...previous, images } : previous);
      setImageId((previous) => images.some((image) => image.id === previous) ? previous : "");
    } catch (reason) {
      setError(androidTestError(reason, "Impossible de rechercher les versions Android."));
    } finally { setLoadingImages(false); }
  }

  const profileNeedsTools = !selection.startsWith("existing:") && devices?.profilesReady === false;
  const customInvalid = selection === "custom:custom" && !validCustom(custom);

  return (
    <Card id="android-test" className="scroll-mt-4 p-5 shadow-soft" aria-label="Tester sur un téléphone virtuel">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-primary/10 p-3 text-primary"><Smartphone className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">Tester sur un téléphone virtuel</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Essayez votre application avant de la publier, avec l'émulateur officiel Android.
          </p>
          {record && <p className="mt-2 text-sm font-medium">{project.name} · v{record.version} · build {record.build}</p>}
        </div>
      </div>
      {!record ? (
        <p className="mt-4 rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          Créez d'abord le fichier AAB de la version actuelle. Vous pourrez ensuite le tester ici.
        </p>
      ) : bridge().runtime !== "electron" ? (
        <p className="mt-4 text-sm text-muted-foreground">Disponible dans AppPublisher installé sur votre ordinateur.</p>
      ) : (
        <div className="mt-4 space-y-3">
          {!devices && (
            <Button onClick={() => void refresh()} disabled={loading || building || labBusy || busy || installingTools}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
              {loading ? "Recherche des appareils…" : "Choisir un téléphone"}
            </Button>
          )}
          {devices && (
            <>
              {devices.hint && <p className="rounded-lg border p-3 text-sm" role="status">{devices.hint}</p>}
              {devices.ready && (
                <div className="space-y-2">
                  <AndroidDevicePicker devices={devices} selection={selection} onSelection={setSelection}
                    custom={custom} onCustom={setCustom} imageId={imageId} onImage={setImageId}
                    disabled={busy || loading || building || labBusy || installingTools || loadingImages || !!activeReport}
                    loadingImages={loadingImages} onListImages={() => void listImages()} />
                  <p className="text-xs text-muted-foreground">
                    AppPublisher réutilise une image Android compatible déjà téléchargée si possible.
                    Sinon, le premier démarrage peut nécessiter plusieurs Go.
                    Le téléphone s'ouvrira dans une fenêtre séparée.
                  </p>
                  {devices.setupHint && (
                    <div className="space-y-2 rounded-lg border p-3 text-sm">
                      <p className="font-medium">Créer d’autres modèles de téléphones</p>
                      <p className="text-muted-foreground">{devices.setupHint}</p>
                      {devices.canInstallTools ? (
                        <Button size="sm" onClick={() => void installTools()} disabled={installingTools || loading || busy || building || labBusy || !!activeReport}>
                          {installingTools && <Loader2 className="h-4 w-4 animate-spin" />}
                          {installingTools ? "Installation des outils Android…" : "Installer les outils Android"}
                        </Button>
                      ) : <p className="text-xs">Dans Android Studio, ouvrez SDK Manager → SDK Tools et installez Android SDK Command-line Tools (latest), puis cliquez sur Actualiser.</p>}
                      {activeReport && <p className="text-xs">Terminez d’abord le test en cours.</p>}
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void run()} disabled={!devices.ready || !selection || busy || loading || building || labBusy || installingTools || loadingImages || profileNeedsTools || customInvalid || !!activeReport}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
                  {busy ? "Test en cours…" : "Installer et ouvrir l’application"}
                </Button>
                <Button variant="outline" disabled={busy || loading || building || labBusy || installingTools || loadingImages} onClick={() => void refresh()}>
                  <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Actualiser
                </Button>
              </div>
              {activeReport && <p className="text-xs text-muted-foreground">Terminez le test en cours avant de tester un autre appareil. Fermez ensuite le téléphone virtuel si vous ne l’utilisez plus.</p>}
              {profileNeedsTools && <p className="text-xs text-muted-foreground">Installez les outils Android pour rendre ce modèle disponible.</p>}
            </>
          )}
          {busy && <p role="status" aria-live="polite" className="rounded-lg bg-muted p-3 text-sm">{stage} Gardez AppPublisher ouvert.</p>}
          {error && <p role="alert" className="rounded-lg border border-danger/40 p-3 text-sm break-words">{error}</p>}
          {activeReport && (
            <AndroidTestLabPanel key={activeReport.id} report={activeReport} disabled={busy || building || loadingImages}
              onBusy={setLabBusy} onRefresh={refreshHistory}
              onUpdated={(updated) => setReports((previous) => previous.map((report) => report.id === updated.id ? updated : report))} />
          )}
          <p className="text-xs text-muted-foreground">Test facultatif, local et manuel. Aucun envoi vers Google Play. Ne remplace pas un test sur un vrai téléphone.</p>
        </div>
      )}
      {reports.length > 0 && <div className="mt-3"><AndroidTestHistory reports={reports} recordId={record?.id} artifactSha256={record?.aabValidation?.artifactSha256} /></div>}
    </Card>
  );
}
