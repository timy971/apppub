import type { ReactNode } from "react";
import { CheckCircle2, Circle, AlertCircle, ExternalLink, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { IosSetupState } from "@/core/bridge/types";
import type { Project } from "@/core/types";

const XCODE_URL = "https://apps.apple.com/fr/app/xcode/id497799835?mt=12";
const COMPONENTS_URL = "https://developer.apple.com/documentation/xcode/downloading-and-installing-additional-xcode-components";
const NODE_URL = "https://nodejs.org/en/download";
const PODS_URL = "https://guides.cocoapods.org/using/getting-started.html";
type Status = "ok" | "missing" | "unknown";

function SetupItem({ status, title, children }: { status: Status; title: string; children: ReactNode }) {
  const Icon = status === "ok" ? CheckCircle2 : status === "missing" ? AlertCircle : Circle;
  return <div className="flex items-start gap-2">
    <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${status === "ok" ? "text-success" : status === "missing" ? "text-warning" : "text-muted-foreground"}`} aria-hidden="true" />
    <div className="min-w-0 flex-1 space-y-1">
      <p className="text-sm font-medium">{title} <span className="ml-1 text-xs font-normal text-muted-foreground">· {status === "ok" ? "Détecté" : status === "missing" ? "À faire" : "À vérifier"}</span></p>
      {children}
    </div>
  </div>;
}

export function IosTestPrerequisites({ state, project, onOpenLink }: {
  state?: IosSetupState; project: Project; onOpenLink: (url: string) => void;
}) {
  const xcode: Status = state === "xcode-missing" ? "missing" : state && state !== "unsupported" ? "ok" : "unknown";
  const initial: Status = state === "xcode-setup" ? "missing" :
    state === "ready" || state === "runtime-missing" || state === "catalog-empty" || state === "catalog-error" ? "ok" : "unknown";
  const runtime: Status = state === "runtime-missing" ? "missing" :
    state === "ready" || state === "catalog-empty" ? "ok" : "unknown";
  return (
    <details className="group rounded-lg border bg-muted/20 p-3" open={state !== "ready"}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <span>Prérequis pour tester sur iPhone / iPad</span>
        <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground">
          {state === "ready" ? "Xcode et iOS détectés" : "Guide d’installation"}
          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-muted-foreground">Un Mac avec une version de macOS compatible, une connexion Internet et plusieurs Go d’espace libre sont nécessaires. Aucun compte Apple Developer payant n’est requis.</p>
        <SetupItem status={xcode} title="1. Xcode complet (gratuit)">
          <p className="text-xs text-muted-foreground">Installez Xcode depuis le Mac App Store. Les outils en ligne de commande seuls ne comprennent pas le simulateur.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenLink(XCODE_URL)}><ExternalLink className="h-3.5 w-3.5" /> Télécharger Xcode</Button>
        </SetupItem>
        <SetupItem status={initial} title="2. Première ouverture de Xcode">
          <p className="text-xs text-muted-foreground">Ouvrez Xcode depuis le dossier Applications, acceptez la licence et installez les composants initiaux. Si Xcode n’est pas reconnu, vérifiez Xcode → Settings → Locations → Command Line Tools (sélectionnez Xcode). Revenez ensuite dans AppPublisher et cliquez sur Actualiser.</p>
        </SetupItem>
        <SetupItem status={runtime} title="3. Simulateur iOS / iPadOS">
          <p className="text-xs text-muted-foreground">Une version d’iOS doit être installée. Après la vérification, AppPublisher propose le bouton « Installer le simulateur iOS » si nécessaire. Pour choisir une autre version : Xcode → Settings → Components (ou Platforms selon la version). Xcode 27 et versions ultérieures utilisent Device Hub au lieu de l’ancienne application Simulator.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenLink(COMPONENTS_URL)}><ExternalLink className="h-3.5 w-3.5" /> Guide officiel Apple</Button>
        </SetupItem>
        {project.detected.hasPackageJson && <SetupItem status="unknown" title="4. Outils pour compiler le projet web">
          <p className="text-xs text-muted-foreground">Node.js (version LTS compatible avec le projet) et le gestionnaire de paquets {project.detected.packageManager ?? "npm"} doivent être disponibles sur le Mac. AppPublisher installe les dépendances du projet dans sa copie de test ; il n’installe pas Node.js.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenLink(NODE_URL)}><ExternalLink className="h-3.5 w-3.5" /> Télécharger Node.js</Button>
        </SetupItem>}
        {project.detected.hasIos && <div className="rounded-md border p-2 text-xs text-muted-foreground">
          <p><strong>CocoaPods (si nécessaire) :</strong> si le projet iOS utilise un fichier Podfile, CocoaPods peut être requis. Ce composant n’est pas obligatoire pour les projets utilisant Swift Package Manager.</p>
          <Button type="button" variant="link" size="sm" className="h-auto px-0 py-1" onClick={() => onOpenLink(PODS_URL)}>Instructions CocoaPods <ExternalLink className="h-3 w-3" /></Button>
        </div>}
      </div>
    </details>
  );
}
