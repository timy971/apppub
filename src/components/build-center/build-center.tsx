import { useCallback, useEffect, useRef, useState } from "react";
import type { AabValidationReport, Project } from "@/core/types";
import { AppStore, useSettings } from "@/core/store/app-store";
import { OperationRunner } from "@/core/operations/runner";
import type { OperationSnapshot } from "@/core/operations/types";
import { useOperationSnapshot } from "@/core/operations/use-operation";
import { OperationEstimator } from "@/core/operations/estimator";
import { createAndroidBuildOperation } from "@/core/operations/android-build";
import { HistoryService } from "@/core/history/service";
import { ProjectsService } from "@/core/projects/service";
import { patchAndroidConfig } from "@/core/projects/android-config";
import { BackupService } from "@/core/backup/service";
import { bridge } from "@/core/bridge";
import { AssistantOrAbove, ExpertOnly } from "@/components/mode-gate";
import { translateError } from "@/core/errors/translator";
import { toast } from "sonner";

import { BuildCenterHeader } from "./header";
import { ProgressPanel } from "./progress-panel";
import { StepsTimeline } from "./steps-timeline";
import { SidePanel } from "./side-panel";
import { LogConsole } from "./log-console";
import { ResultCard } from "./result-card";
import { BuildArtifactsCard } from "./build-artifacts-card";
import { AndroidTestCard } from "./android-test-card";
import { IosTestCard } from "./ios-test-card";
import { Button } from "@/components/ui/button";
import { BuildErrorPanel } from "./error-panel";
import { LiveStatus } from "./live-status";
import { BuildTips } from "./build-tips";
import { PreflightCard } from "./preflight-card";
import { AndroidCreateDialog } from "./android-create-dialog";

interface Props {
  project: Project;
}

/**
 * Build Center — écran principal d'exécution d'un build Android.
 *
 * Architecture :
 *  - Un OperationRunner générique porte l'état (steps, logs, statut).
 *  - Ce composant orchestre : lancement, annulation, enregistrement
 *    historique, notification système, reset.
 *  - Les sous-composants sont autonomes et re-rendent seuls.
 */
export function BuildCenter({ project }: Props) {
  const settings = useSettings();
  const [runner, setRunner] = useState<OperationRunner | null>(null);
  const [artifactRevision, setArtifactRevision] = useState(0);
  const snap = useOperationSnapshot(runner);
  const [now, setNow] = useState<number>(() => performance.now());
  const recordedRef = useRef<string | null>(null);
  const [preflightReady, setPreflightReady] = useState(false);
  const [androidInitializationAvailable, setAndroidInitializationAvailable] = useState(
    !project.detected.hasAndroid && project.detected.androidReadiness !== "blocked",
  );
  const [androidCreateOpen, setAndroidCreateOpen] = useState(false);
  const [preflightRevision, setPreflightRevision] = useState(0);
  const [testPlatform, setTestPlatform] = useState<"android" | "ios">("android");
  const [iosBusy, setIosBusy] = useState(false);

  // Chronomètre à 1Hz — suffit pour l'affichage humain, économe en CPU.
  useEffect(() => {
    if (snap.status !== "running") return;
    const id = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(id);
  }, [snap.status]);

  // Statistiques historiques (durée moyenne, dernier build).
  const stats = OperationEstimator.stats(project.id, "build");

  // Temps écoulé : depuis startedAt jusqu'à endedAt (fin) ou now (live).
  const elapsedMs = snap.startedAt != null ? (snap.endedAt ?? now) - snap.startedAt : 0;

  // Enregistre à la fin (une seule fois par run).
  useEffect(() => {
    if (!snap.startedAt || snap.status === "running" || snap.status === "idle") return;
    if (recordedRef.current === snap.id) return;
    recordedRef.current = snap.id;

    const durationMs = (snap.endedAt ?? performance.now()) - snap.startedAt;
    const artifact = snap.result as
      | {
          aabPath?: string;
          aabSize?: number;
          sourceCommit?: string;
          sourceDirty?: boolean;
          aabValidation?: AabValidationReport;
          aabReportPath?: string;
          versionName?: string;
          versionCode?: number;
          applicationId?: string;
          publicationManifestPath?: string;
        }
      | undefined;

    if (snap.status === "success") {
      const effectiveVersion = artifact?.versionName ?? project.currentVersion;
      const effectiveBuild = artifact?.versionCode ?? project.currentBuild;
      const effectiveApplicationId = artifact?.applicationId;
      if (
        effectiveVersion !== project.currentVersion ||
        effectiveBuild !== project.currentBuild ||
        (effectiveApplicationId &&
          effectiveApplicationId !== project.publishing?.android?.applicationId)
      ) {
        ProjectsService.update(project.id, {
          ...(effectiveApplicationId
            ? patchAndroidConfig(project, { applicationId: effectiveApplicationId })
            : {}),
          currentVersion: effectiveVersion,
          currentBuild: effectiveBuild,
        });
      }

      HistoryService.record({
        projectId: project.id,
        projectName: project.name,
        version: effectiveVersion,
        build: effectiveBuild,
        user: settings.userName || "vous",
        durationMs,
        outcome: "success",
        message:
          artifact?.aabValidation?.verdict === "blocked"
            ? "Fichier Android refusé par les contrôles"
            : artifact?.aabValidation?.verdict === "warnings"
              ? "Construction Android — avertissements"
              : "Construction Android — prêt pour Google Play",
        kind: "build",
        artifactPath: artifact?.aabPath,
        artifactSizeBytes: artifact?.aabSize,
        sourceCommit: artifact?.sourceCommit,
        sourceDirty: artifact?.sourceDirty,
        aabValidation: artifact?.aabValidation,
        aabReportPath: artifact?.aabReportPath,
        publicationManifestPath: artifact?.publicationManifestPath,
      });
      setArtifactRevision((value) => value + 1);
      notify(
        "Fichier Android créé",
        `${project.name} · ${artifact?.aabPath ? artifact.aabPath.split(/[\\/]/).pop() : "fichier prêt"}`,
      );
      if (artifact?.aabValidation?.verdict === "blocked") {
        toast.error("Fichier Android créé, mais refusé pour Google Play", {
          description: artifact.aabValidation.issues.find((issue) => issue.severity === "error")
            ?.detail,
          duration: 10_000,
        });
      } else if (artifact?.aabValidation?.verdict === "warnings") {
        toast.warning("Fichier Android créé avec des avertissements", {
          description: artifact.aabValidation.issues[0]?.detail,
          duration: 8_000,
        });
      } else {
        toast.success("Fichier Android prêt pour Google Play", {
          description: artifact?.aabPath?.split(/[\\/]/).pop(),
        });
      }
      AppStore.refreshProjects();
    } else if (snap.status === "error") {
      const err = translateError(snap.error);
      HistoryService.record({
        projectId: project.id,
        projectName: project.name,
        version: project.currentVersion,
        build: project.currentBuild,
        user: settings.userName || "vous",
        durationMs,
        outcome: "failure",
        message: err.title,
        kind: "build",
      });
      notify("Création du fichier Android échouée", err.title);
    } else if (snap.status === "cancelled") {
      notify("Création du fichier Android annulée", `${project.name}`);
    }
  }, [
    snap.status,
    snap.id,
    snap.endedAt,
    snap.startedAt,
    snap.result,
    snap.error,
    project,
    settings.userName,
  ]);

  const start = useCallback(async () => {
    if (bridge().runtime !== "electron") {
      toast.error("Création disponible dans l’application installée", {
        description: "L’aperçu Web ne modifie pas votre projet et ne simule plus de réussite.",
      });
      return;
    }
    if (iosBusy || await bridge().iosTest.status()) {
      toast.error("Un test iOS est en cours. Attendez la fin de la compilation.");
      return;
    }
    if (settings.autoBackupEnabled) {
      try {
        await BackupService.create(project, "build");
      } catch (error) {
        toast.error("Création interrompue : sauvegarde impossible", {
          description:
            error instanceof Error ? error.message : "Vérifiez l'accès au dossier du projet.",
          duration: 10_000,
        });
        return;
      }
    }
    requestNotificationPermission();
    const r = new OperationRunner(createAndroidBuildOperation(project));
    setRunner(r);
    void r.run();
  }, [project, settings.autoBackupEnabled, iosBusy]);

  const cancel = useCallback(() => {
    runner?.cancel();
  }, [runner]);

  const reset = useCallback(() => {
    setRunner(null);
    recordedRef.current = null;
  }, []);

  const translated = snap.status === "error" ? translateError(snap.error) : null;

  return (
    <div className="space-y-4">
      <BuildCenterHeader
        project={project}
        snap={runner ? snap : null}
        elapsedMs={elapsedMs}
        onStart={start}
        onCancel={cancel}
        onReset={reset}
        canStart={preflightReady && !iosBusy}
        canInitializeAndroid={androidInitializationAvailable}
        onInitializeAndroid={() => setAndroidCreateOpen(true)}
      />

      <BuildArtifactsCard project={project} revision={`${snap.id}:${snap.status}:${artifactRevision}`} />
      <section className="space-y-2" aria-label="Tester mon application">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Tester mon application</h2>
          <div className="flex gap-1" role="group" aria-label="Plateforme de test">
            <Button size="sm" variant={testPlatform === "android" ? "default" : "outline"} aria-pressed={testPlatform === "android"} onClick={() => setTestPlatform("android")}>Android</Button>
            <Button size="sm" variant={testPlatform === "ios" ? "default" : "outline"} aria-pressed={testPlatform === "ios"} onClick={() => setTestPlatform("ios")}>iOS / iPadOS</Button>
          </div>
        </div>
        <div hidden={testPlatform !== "android"}>
          <AndroidTestCard
            project={project}
            revision={`${snap.id}:${snap.status}:${artifactRevision}`}
            building={snap.status === "running" || iosBusy}
          />
        </div>
        <div hidden={testPlatform !== "ios"}>
          <IosTestCard key={project.id} project={project} building={snap.status === "running"} onBusyChange={setIosBusy} />
        </div>
      </section>

      <div
        className={
          settings.mode === "discovery"
            ? "grid gap-4"
            : "grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]"
        }
      >
        <div className="space-y-4">
          {runner ? (
            <>
              <ProgressPanel snap={snap} elapsedMs={elapsedMs} stats={stats} />
              {snap.status === "running" && (
                <AssistantOrAbove>
                  <LiveStatus step={snap.steps.find((s) => s.status === "running")} />
                </AssistantOrAbove>
              )}
              <StepsTimeline steps={snap.steps} nowMs={now} />
              {snap.status === "running" && (
                <AssistantOrAbove>
                  <BuildTips />
                </AssistantOrAbove>
              )}
            </>
          ) : (
            <>
              <PreflightCard
                project={project}
                onReady={setPreflightReady}
                onAndroidInitializationAvailable={setAndroidInitializationAvailable}
                onInitializeAndroid={() => setAndroidCreateOpen(true)}
                refreshToken={preflightRevision}
              />
              <IntroCard />
            </>
          )}

          {snap.status === "success" && (
            <ResultCard
              project={project}
              snap={snap}
              elapsedMs={elapsedMs}
              stats={stats}
              onCorrected={reset}
            />
          )}

          {translated && <BuildErrorPanel error={translated} onRetry={reset} />}
        </div>

        <AssistantOrAbove>
          <SidePanel
            project={project}
            settings={settings}
            snap={runner ? snap : null}
            stats={stats}
          />
        </AssistantOrAbove>
      </div>

      {runner && (
        <ExpertOnly>
          <LogConsole logs={snap.logs} mode={settings.mode} />
        </ExpertOnly>
      )}

      <AndroidCreateDialog
        project={project}
        open={androidCreateOpen}
        onOpenChange={setAndroidCreateOpen}
        onSuccess={() => {
          setAndroidInitializationAvailable(false);
          setPreflightRevision((value) => value + 1);
          toast.success("Projet Android créé. Configurez maintenant la clé de signature.");
        }}
      />
    </div>
  );
}

function IntroCard() {
  return (
    <div className="rounded-2xl border bg-gradient-to-br from-primary/5 via-background to-background p-8 text-center shadow-soft">
      <div className="mx-auto max-w-md">
        <h2 className="text-xl font-semibold">Prêt à construire.</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          AppPublisher va préparer votre projet, compiler l'application web, synchroniser Android
          puis produire le fichier .aab prêt à envoyer sur Google Play. Vous pouvez annuler à tout
          moment.
        </p>
      </div>
    </div>
  );
}

// ---------- Notifications système ----------

function requestNotificationPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission === "default") {
    try {
      void Notification.requestPermission();
    } catch {
      /* certains navigateurs exigent un contexte utilisateur */
    }
  }
}

function notify(title: string, body: string) {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  try {
    new Notification(title, { body });
  } catch {
    /* pas critique */
  }
}

