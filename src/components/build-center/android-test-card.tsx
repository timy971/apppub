import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, Smartphone } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { bridge } from "@/core/bridge";
import type { AndroidTestDevices, AndroidTestResult, AndroidTestSelection } from "@/core/bridge/types";
import { HistoryService } from "@/core/history/service";
import type { Project, PublishRecord } from "@/core/types";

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
  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Extract<AndroidTestResult, { cancelled: false }> | null>(null);
  const [verified, setVerified] = useState(false);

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
      setSelection((previous) => {
        const choices = [
          ...next.devices.map((name) => `existing:${name}`),
          ...next.profiles.map((profile) => `profile:${profile.id}`),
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
    if (!record || !selection || !devices?.ready || building || busy) return;
    const separator = selection.indexOf(":");
    const kind = selection.slice(0, separator);
    if (kind !== "existing" && kind !== "profile") return;
    const target: AndroidTestSelection = { kind, id: selection.slice(separator + 1) };
    setBusy(true);
    setVerified(false);
    setResult(null);
    setError("");
    setStage("Préparation du test…");
    try {
      const next = await bridge().androidTest.run({ projectId: project.id, recordId: record.id, selection: target });
      if (!next.cancelled) setResult(next);
    } catch (reason) {
      setError(androidTestError(reason, "Le test Android n’a pas pu démarrer."));
    } finally { setBusy(false); }
  }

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
            <Button onClick={() => void refresh()} disabled={loading || building}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
              {loading ? "Recherche des appareils…" : "Choisir un téléphone"}
            </Button>
          )}
          {devices && (
            <>
              {devices.hint && <p className="rounded-lg border p-3 text-sm" role="status">{devices.hint}</p>}
              {devices.ready && (
                <div className="space-y-2">
                  <label htmlFor="android-test-device" className="text-sm font-medium">Appareil virtuel</label>
                  <select
                    id="android-test-device"
                    className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                    value={selection}
                    disabled={busy || loading || building}
                    onChange={(event) => { setSelection(event.target.value); setResult(null); setVerified(false); }}
                  >
                    {devices.devices.length > 0 && (
                      <optgroup label="Appareils déjà créés">
                        {devices.devices.map((name) => <option key={name} value={`existing:${name}`}>{name}</option>)}
                      </optgroup>
                    )}
                    {devices.profiles.length > 0 && (
                      <optgroup label="Créer ou réutiliser un profil">
                        {devices.profiles.map((profile) => <option key={profile.id} value={`profile:${profile.id}`}>{profile.label}</option>)}
                      </optgroup>
                    )}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    Le premier démarrage peut nécessiter un téléchargement de plusieurs Go.
                    Le téléphone s'ouvrira dans une fenêtre séparée.
                  </p>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void run()} disabled={!devices.ready || !selection || busy || loading || building}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
                  {busy ? "Test en cours…" : "Installer et ouvrir l’application"}
                </Button>
                <Button variant="outline" disabled={busy || loading || building} onClick={() => void refresh()}>
                  <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Actualiser
                </Button>
              </div>
            </>
          )}
          {busy && <p role="status" aria-live="polite" className="rounded-lg bg-muted p-3 text-sm">{stage} Gardez AppPublisher ouvert.</p>}
          {error && <p role="alert" className="rounded-lg border border-danger/40 p-3 text-sm break-words">{error}</p>}
          {result && (
            <div className="space-y-3 rounded-xl border p-4">
              <h3 className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-5 w-5 text-primary" /> {verified ? "Test manuel confirmé" : "Application ouverte — à vous de jouer"}</h3>
              <p className="text-sm text-muted-foreground">
                v{result.versionName} · build {result.versionCode} · {result.deviceName}. Vérifiez les écrans, la navigation et les fonctions principales.
                La copie utilise une signature de test : certaines fonctions liées à la signature Google Play peuvent différer.
              </p>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={verified} onChange={(event) => setVerified(event.target.checked)} />
                J’ai testé cette version et elle fonctionne.
              </label>
              {verified && <Button asChild><Link to="/publish">Continuer vers la publication</Link></Button>}
            </div>
          )}
          <p className="text-xs text-muted-foreground">Test facultatif, local et manuel. Aucun envoi vers Google Play. Ne remplace pas un test sur un vrai téléphone.</p>
        </div>
      )}
    </Card>
  );
}
