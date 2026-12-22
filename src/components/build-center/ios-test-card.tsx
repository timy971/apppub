import { useEffect, useState } from "react";
import { CheckCircle2, Copy, Download, Loader2, RefreshCw, Smartphone, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { bridge } from "@/core/bridge";
import type { IosSimCatalog, IosTestReport, IosTestSelection } from "@/core/bridge/types";
import type { Project } from "@/core/types";
import { IosTestLabPanel, IosTestHistory } from "./ios-test-lab";
import { IosTestPrerequisites } from "./ios-test-prerequisites";

const favoriteKey = "apppublisher.ios-device-favorites";
function loadFavorites(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(favoriteKey) || "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}
const field = "w-full rounded-md border bg-background px-3 py-2 text-sm";
function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method ['"]ios-test:[^'"]+['"]:\s*(?:Error:\s*)?/, "") : "Le simulateur iOS n'a pas pu être préparé.";
}

export function IosTestCard({ project, building, onBusyChange }: {
  project: Project; building: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const [catalog, setCatalog] = useState<IosSimCatalog | null>(null);
  const [runtime, setRuntime] = useState("");
  const [selection, setSelection] = useState("");
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("all");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nativeBusy, setNativeBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const [favorites, setFavorites] = useState(loadFavorites);
  const [reports, setReports] = useState<IosTestReport[]>([]);
  const [labBusy, setLabBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const activeReport = reports.find(report => report.active);
  function updateReport(report: IosTestReport) {
    setReports(previous => [report, ...previous.filter(r => r.id !== report.id).map(r => ({ ...r, active: false }))].sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
  }
  // The main process owns the operation: navigation doesn't re-enable a second test.
  useEffect(() => {
    if (bridge().runtime !== "electron") return;
    let live = true;
    let previousBusy: boolean | undefined;
    const poll = () => {
      void bridge().iosTest.status().then(status => {
        if (!live) return;
        const native = Boolean(status);
        setNativeBusy(native);
        if (!native && previousBusy !== false) {
          void bridge().iosTest.history(project.id).then(next => {
            if (live) { setReports(next); setHistoryError(""); }
          }).catch(reason => { if (live) setHistoryError(errorText(reason)); });
        }
        previousBusy = native;
        if (status) setStage(status.projectId === project.id ? status.stage : "Un test iOS est en cours pour un autre projet.");
      }).catch(() => { /* Keep current progress. */ });
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => { live = false; window.clearInterval(timer); };
  }, [project.id]);
  useEffect(() => { onBusyChange(busy || nativeBusy || labBusy); }, [busy, nativeBusy, labBusy, onBusyChange]);

  async function openGuide(url: string) {
    try {
      if (!await bridge().shell.openExternal(url)) setError("Impossible d’ouvrir le lien. Ouvrez la page dans votre navigateur : " + url);
    } catch { setError("Impossible d’ouvrir le lien. Ouvrez la page dans votre navigateur : " + url); }
  }

  async function copyDiagnostic() {
    if (!catalog) return;
    const diagnostic = [
      "Diagnostic simulateur iOS / iPadOS",
      "État : " + catalog.setupState,
      "Interface : " + (catalog.viewer === "device-hub" ? "Device Hub" : catalog.viewer === "simulator" ? "Simulator" : "Non détectée"),
      ...(catalog.hint ? [catalog.hint] : []),
      `Versions détectées : ${catalog.runtimes.length}`,
      ...catalog.runtimes.map(r => `${r.name} — ${catalog.profiles.filter(p => p.runtimeId === r.id).length} modèles, ${catalog.devices.filter(d => d.runtimeId === r.id).length} appareils créés`),
    ].join("\n");
    try {
      if (!await bridge().system.copyText(diagnostic)) throw new Error("Copie indisponible.");
      setCopied(true);
    } catch { setError("Impossible de copier le diagnostic."); }
  }

  async function refresh() {
    setCopied(false);
    setLoading(true);
    setError("");
    try {
      const next = await bridge().iosTest.inspect();
      setCatalog(next);
      const hasModels = (id: string) => next.devices.some(d => d.runtimeId === id) || next.profiles.some(p => p.runtimeId === id);
      const sorted = [...next.runtimes].sort((a,b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
      // A newer runtime can be installed without models. Don't default to an empty list.
      setRuntime(previous => next.runtimes.some(r => r.id === previous && hasModels(previous)) ? previous :
        sorted.find(r => hasModels(r.id))?.id ?? sorted[0]?.id ?? "");
      setSelection("");
    } catch (reason) { setError(errorText(reason)); }
    finally { setLoading(false); }
  }
  async function download() {
    if (busy || nativeBusy || labBusy || activeReport || building || loading) return;
    setBusy(true); setError(""); setStage("Préparation du téléchargement…");
    try {
      if (!(await bridge().iosTest.download(project.id)).cancelled) await refresh();
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }
  const choices = [
    ...(catalog?.devices ?? []).filter(device => device.runtimeId === runtime).map(device => ({
      value: "existing:" + device.id, name: device.name, family: device.family, existing: true, state: device.state,
    })),
    ...(catalog?.profiles ?? []).filter(profile => profile.runtimeId === runtime).map(profile => ({
      value: "profile:" + profile.id, name: profile.name, family: profile.family, existing: false, state: "",
    })),
  ];
  const isFavorite = (value: string) => favorites.includes(runtime + "|" + value);
  const filtered = choices.filter(choice => (family === "all" || choice.family === family || (family === "favorites" && isFavorite(choice.value))) &&
    choice.name.toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()));
  const selected = choices.find(choice => choice.value === selection);
  function toggleFavorite() {
    if (!selected) return;
    const key = runtime + "|" + selected.value;
    const next = isFavorite(selected.value) ? favorites.filter(item => item !== key) : [...favorites, key];
    setFavorites(next);
    try { window.localStorage.setItem(favoriteKey, JSON.stringify(next)); }
    catch { setError("Impossible d’enregistrer les favoris sur ce Mac."); }
  }
  const disabled = busy || nativeBusy || labBusy || loading || building;
  async function run() {
    if (disabled || activeReport || !selected || !catalog?.ready) return;
    const id = selected.value.slice(selected.value.indexOf(":") + 1);
    const target: IosTestSelection = selected.existing ? { kind: "existing", id } : { kind: "profile", id, runtimeId: runtime };
    setBusy(true); setError(""); setStage("Préparation du test iOS…");
    try {
      const next = await bridge().iosTest.run({ projectId: project.id, selection: target });
      if (!next.cancelled) updateReport(next.report);
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }
  return (
    <Card className="scroll-mt-4 p-5 shadow-soft" aria-label="Tester sur un iPhone ou iPad">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-primary/10 p-3 text-primary"><Smartphone className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">Tester sur un iPhone ou iPad</h2>
          <p className="mt-1 text-sm text-muted-foreground">Compilez les fichiers locaux de {project.name} et ouvrez l’application dans le simulateur Apple. Aucun fichier AAB ni compte payant nécessaire.</p>
        </div>
      </div>
      {bridge().runtime !== "electron" ? <p className="mt-4 text-sm text-muted-foreground">Disponible dans AppPublisher installé sur macOS.</p> : (
        <div className="mt-4 space-y-3">
          {activeReport && <IosTestLabPanel key={activeReport.id} report={activeReport} disabled={busy || nativeBusy || building} onUpdated={updateReport} onBusyChange={setLabBusy} />}
          <IosTestPrerequisites state={catalog?.setupState} project={project} onOpenLink={(url) => void openGuide(url)} />
          {!catalog && <Button disabled={disabled} onClick={() => void refresh()}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
            {loading ? "Vérification de Xcode et des simulateurs…" : "Vérifier l’installation et choisir un appareil"}
          </Button>}
          {catalog && <>
            {catalog.hint && <p className="rounded-lg border p-3 text-sm" role="status">{catalog.hint}</p>}
            {catalog.ready && <div className="space-y-3 rounded-lg border p-3">
              {catalog.viewer === "device-hub" && <p className="text-xs text-muted-foreground">Xcode utilise Device Hub pour afficher les simulateurs.</p>}
              <label className="block space-y-1 text-sm font-medium">
                <span>Version iOS / iPadOS</span>
                <select className={field} value={runtime} onChange={event => { setRuntime(event.target.value); setSelection(""); }} disabled={disabled}>
                  {catalog.runtimes.map(r => {
                    const modelCount = catalog.profiles.filter(p => p.runtimeId === r.id).length;
                    const deviceCount = catalog.devices.filter(d => d.runtimeId === r.id).length;
                    return <option key={r.id} value={r.id}>{r.name} · {modelCount} modèles, {deviceCount} créés</option>;
                  })}
                </select>
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                <input className={field} aria-label="Rechercher un modèle Apple" placeholder="Rechercher un modèle…" value={query} onChange={event => setQuery(event.target.value)} disabled={disabled} />
                <select className={field} aria-label="Type d’appareil Apple" value={family} onChange={event => setFamily(event.target.value)} disabled={disabled}>
                  <option value="all">Tous les modèles</option><option value="iphone">iPhones</option><option value="ipad">iPads</option><option value="favorites">Favoris ★</option>
                </select>
              </div>
              <label className="block space-y-1 text-sm font-medium">
                <span>Appareil virtuel <span className="font-normal text-muted-foreground">· {choices.filter(c => !c.existing).length} modèles disponibles</span></span>
                <select className={field} value={selection} onChange={event => setSelection(event.target.value)} disabled={disabled}>
                  <option value="">Choisir un appareil</option>
                  {selected && !filtered.some(c => c.value === selection) && <option value={selection}>{selected.name} (sélection actuelle)</option>}
                  {filtered.some(c => c.existing) && <optgroup label="Appareils déjà créés">
                    {filtered.filter(c => c.existing).map(c => <option key={c.value} value={c.value}>{isFavorite(c.value) ? "★ " : ""}{c.name}{c.state === "Booted" ? " · démarré" : ""}</option>)}
                  </optgroup>}
                  {filtered.some(c => !c.existing) && <optgroup label="Créer ou réutiliser un modèle">
                    {filtered.filter(c => !c.existing).map(c => <option key={c.value} value={c.value}>{isFavorite(c.value) ? "★ " : ""}{c.name}</option>)}
                  </optgroup>}
                </select>
              </label>
              {selected && <Button variant="outline" size="sm" disabled={disabled} onClick={toggleFavorite}><Star className={"h-4 w-4 " + (isFavorite(selected.value) ? "fill-current" : "")} /> {isFavorite(selected.value) ? "Retirer des favoris" : "Ajouter aux favoris"}</Button>}
              {!filtered.length && <p className="text-xs text-muted-foreground">{choices.length ? "Aucun modèle compatible ne correspond à ces filtres." : "Aucun modèle disponible pour cette version d’iOS : choisissez une autre version ou installez un simulateur depuis Xcode."}</p>}
            </div>}
            <div className="flex flex-wrap gap-2">
              {catalog.ready && <Button disabled={disabled || Boolean(activeReport) || !selected} onClick={() => void run()}><Smartphone className="h-4 w-4" /> Compiler, installer et ouvrir</Button>}
              <Button variant="outline" disabled={disabled} onClick={() => void refresh()}><RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} /> Actualiser</Button>
              {catalog.canDownload && <Button variant="outline" disabled={disabled || Boolean(activeReport)} onClick={() => void download()}><Download className="h-4 w-4" /> {catalog.ready ? "Télécharger l’iOS proposé par Xcode" : "Installer le simulateur iOS"}</Button>}
              <Button variant="outline" disabled={loading} onClick={() => void copyDiagnostic()}>{copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}{copied ? "Diagnostic copié" : "Copier le diagnostic"}</Button>
            </div>
          </>}
          {(busy || nativeBusy) && <p className="rounded-lg bg-muted p-3 text-sm" role="status" aria-live="polite"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />{stage || "Préparation…"} Gardez AppPublisher ouvert.</p>}
          {error && <p className="rounded-lg border border-danger/40 p-3 text-sm break-words whitespace-pre-wrap" role="alert">{error}</p>}
          {historyError && <p className="text-sm" role="alert">Historique iOS : {historyError}</p>}
          <IosTestHistory reports={reports} />
          {activeReport && <p className="text-xs text-muted-foreground">Terminez la session en cours pour lancer un nouveau test iOS.</p>}
          <p className="text-xs text-muted-foreground">Build Debug local dans une copie temporaire. Pas de publication ni de signature de distribution. Testez aussi les fonctions matérielles sur un vrai iPhone.</p>
        </div>
      )}
    </Card>
  );
}
