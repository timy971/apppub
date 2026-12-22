/**
 * SystemBridge — contrat unique entre le renderer et le monde extérieur.
 * Web (preview Lovable) : implémenté par un adapter simulé.
 * Electron (binaire distribué) : implémenté par le preload qui expose
 * `window.appPublisher` via `contextBridge`.
 */
import type {
  DetectedFiles,
  ExecLineHandler,
  ExecOptions,
  ExecResult,
  ScannedProject,
  SystemInfo,
  GitRelation,
  AabExpectedIdentity,
  AabValidationReport,
  AndroidCorrectionDesired,
  AndroidCorrectionPlan,
  AndroidCorrectionResult,
} from "@/core/types";

export interface GitRemoteInfo {
  remoteUrl: string;
  defaultBranch: string;
  branches: string[];
}

export interface GitProjectStatus {
  remoteUrl: string;
  branch: string;
  headSha: string;
  shortSha: string;
  upstream?: string;
  ahead: number;
  behind: number;
  relation: GitRelation;
  workingTree: "clean" | "dirty";
  changedFiles: string[];
  ignoredBackupFiles?: number;
  checkedAt: string;
}

export interface GitCloneResult {
  localPath: string;
  reused: boolean;
  status: GitProjectStatus;
  detected: DetectedFiles;
}

export interface GitSyncResult {
  backupRef?: string;
  updated: boolean;
  previousHeadSha: string;
  status: GitProjectStatus;
  detected: DetectedFiles;
}

export interface PublicationWorkspaceResult {
  workspacePath: string;
  managedProjectPath: string;
  remoteUrl: string;
  branch: string;
  sourceSha: string;
  shortSha: string;
  sourceRelation: GitRelation;
  sourceWorkingTree: "clean" | "dirty";
  createdAt: string;
  detected: DetectedFiles;
}

export interface PublicationArtifactPromotionResult {
  artifactPath: string;
  reportPath?: string;
  manifestPath: string;
  artifactSizeBytes: number;
  artifactSha256: string;
  storedAt: string;
}

export interface PublicationArtifactRecoveryResult {
  projectId: string;
  projectName?: string;
  versionName: string;
  versionCode: number;
  applicationId: string;
  artifactPath: string;
  artifactSizeBytes: number;
  artifactSha256: string;
  reportPath?: string;
  manifestPath: string;
  sourceCommit?: string;
  sourceBranch?: string;
  storedAt: string;
  notes?: string;
  preparedAt?: string;
  googlePlay?: {
    provider: "google-play";
    track: GooglePlayTrack;
    packageName: string;
    versionCode: number;
    releaseStatus: "completed";
    editId: string;
    accountEmail: string;
    authMode: "oauth" | "service-account";
    resumed?: boolean;
    recoveredCommit?: boolean;
    committedAt: string;
  };
}

export type AndroidPreparationStatus = "ready" | "preparable" | "blocked";
export type SupportedPackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface AndroidPreparationAnalysis {
  status: AndroidPreparationStatus;
  blockers: string[];
  warnings: string[];
  changes: string[];
  packageManager: SupportedPackageManager;
  buildScript?: string;
  capacitorConfigFile?: string;
  hasCapacitorConfig: boolean;
  hasCapacitorCore: boolean;
  hasCapacitorCli: boolean;
  hasCapacitorAndroid: boolean;
  hasAndroid: boolean;
  hasGradleWrapper: boolean;
  hasAndroidBuildFile: boolean;
  appName: string;
  applicationId: string;
  webDir: string;
  webOutputReady: boolean;
}

export interface AndroidPreparationRequest {
  appName: string;
  applicationId: string;
  webDir: string;
  packageManager: SupportedPackageManager;
}

export interface AndroidPreparationConfigResult {
  created: boolean;
  path: string;
  reason?: "already-exists";
}

export interface SigningKeystoreListArgs {
  keystorePath: string;
  /** Mot de passe du store — jamais persisté. */
  storepass: string;
  /** Optionnel : restreint la lecture à un alias donné. */
  alias?: string;
}

export interface SigningKeystoreListResult {
  ok: boolean;
  /** stdout brut (parsable par `parseKeytoolListOutput`). */
  stdout?: string;
  /** Code d'erreur classifié (jamais le stderr brut). */
  errorCode?:
    | "file-missing"
    | "wrong-password"
    | "alias-not-found"
    | "invalid-keystore"
    | "keytool-missing"
    | "unknown";
  errorHint?: string;
}

export interface SigningKeystoreCreateArgs {
  keystorePath: string;
  alias: string;
  storepass: string;
  keypass: string;
  /** DN complet, ex : "CN=CranioScan Release, O=TCC, C=FR". */
  dname: string;
  /** Durée de validité en jours (défaut 10000). */
  validityDays: number;
  keyalg?: "RSA";
  keysize?: number;
}

export interface SigningKeystoreCreateResult {
  ok: boolean;
  errorCode?: "file-exists" | "keytool-missing" | "invalid-args" | "unknown";
  errorHint?: string;
}

export interface SigningScanResult {
  path: string;
  /** Détecté à partir de l'extension. */
  storeType: "JKS" | "PKCS12" | "unknown";
  /** Taille en octets (informationnel). */
  size: number;
}

export interface SigningKeystoreResolveResult {
  ok: boolean;
  storedPath: string;
  resolvedPath?: string;
  testedPaths: string[];
  isAbsolute: boolean;
  readable: boolean;
  errorCode?: "not-found" | "multiple-matches" | "not-a-file" | "not-readable" | "invalid-path";
  candidates?: string[];
}

export interface SigningAabVerifyResult {
  ok: boolean;
  sha256?: string;
  certificate?: string;
  errorCode?:
    | "file-missing"
    | "empty-file"
    | "jarsigner-missing"
    | "unsigned"
    | "verification-failed";
  errorHint?: string;
}

export interface AabInspectionRequest {
  path: string;
  expected: AabExpectedIdentity;
  persistReport?: boolean;
}

export type SigningStoredValidationResult = Omit<SigningKeystoreListResult, "errorCode"> & {
  errorCode?:
    | SigningKeystoreListResult["errorCode"]
    | "keychain-unavailable"
    | "keychain-missing"
    | "profile-mismatch";
};

export type SigningPrepareBuildResult =
  | {
      ok: true;
      sessionId: string;
      keystorePath: string;
      storedPathWasAbsolute: boolean;
      testedPaths: string[];
    }
  | {
      ok: false;
      errorCode:
        | "profile-mismatch"
        | "project-not-authorized"
        | "file-missing"
        | "wrong-password"
        | "alias-not-found"
        | "invalid-keystore"
        | "keytool-missing"
        | "keychain-unavailable"
        | "keychain-missing"
        | "session-failed"
        | "unknown";
      errorHint?: string;
    };

export interface SecretsSupportInfo {
  platform: "darwin" | "win32" | "linux" | "web";
  available: boolean;
  reason?: string;
}

export interface GradleEnsureExecutableResult {
  ok: boolean;
  path?: string;
  errorCode?:
    | "project-not-authorized"
    | "wrapper-not-found"
    | "wrapper-not-file"
    | "chmod-failed"
    | "internal-error";
}

export interface BackupFileRecord {
  path: string;
  size: number;
}

export interface NativeBackupResult {
  location: string;
  files: BackupFileRecord[];
}

export interface GooglePlayConnectionArgs {
  projectPath: string;
  packageName: string;
  connectionId: string;
}

export type GooglePlayResult<T extends object = Record<string, never>> =
  | ({ ok: true } & T)
  | {
      ok: false;
      errorCode: string;
      errorHint?: string;
      status?: number;
      phase?: string;
      causeCode?: string;
    };

export type GooglePlayTrack = "internal" | "alpha" | "beta" | "production";

export interface GooglePlayTrackState {
  track: GooglePlayTrack;
  versionCodes: number[];
  countryAvailability?: {
    countries: string[];
    restOfWorld: boolean;
    syncWithProduction: boolean;
  };
  releases: Array<{
    name?: string;
    status?: string;
    userFraction?: number;
    versionCodes: number[];
  }>;
}

export interface GooglePlayPublishResult {
  packageName: string;
  track: GooglePlayTrack;
  editId: string;
  versionCode: number;
  releaseStatus: "completed";
  accountEmail: string;
  authMode: "oauth" | "service-account";
  resumed?: boolean;
  recoveredCommit?: boolean;
  committedAt?: string;
}

export interface AndroidCustomProfile {
  form: "phone" | "tablet";
  width: number;
  height: number;
  density: number;
  ramMb: number;
}
export type AndroidTestSelection =
  | { kind: "existing"; id: string }
  | { kind: "profile"; id: string; imageId?: string }
  | { kind: "custom"; id: "custom"; custom: AndroidCustomProfile; imageId?: string };
export type AndroidDeviceCategory = "compact" | "phone" | "large" | "tablet" | "foldable";
export interface AndroidTestImage {
  id: string;
  api: number;
  tag: "google_apis" | "google_apis_playstore";
  abi: string;
  installed: boolean;
}

export interface AndroidTestDevices {
  devices: string[];
  profiles: { id: string; label: string; manufacturer?: string; category?: AndroidDeviceCategory }[];
  dynamicCatalog?: boolean;
  catalogHint?: string;
  customAvailable?: boolean;
  images?: AndroidTestImage[];
  ready: boolean;
  hint?: string;
  profilesReady?: boolean;
  canInstallTools?: boolean;
  setupHint?: string;
}

export type AndroidTestCheck = "display" | "navigation" | "features" | "rotation" | "offline";
export type AndroidTestCheckState = "untested" | "pass" | "fail";
export type AndroidTestChecklist = Record<AndroidTestCheck, AndroidTestCheckState>;
export type AndroidTestAction =
  | "capture" | "crashes" | "rotate-0" | "rotate-90" | "rotation-original"
  | "offline" | "slow" | "network-original" | "checklist" | "finish";

export interface AndroidTestReport {
  id: string;
  projectId: string;
  recordId: string;
  deviceName: string;
  packageName: string;
  versionName: string;
  versionCode: number;
  artifactSha256: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  active: boolean;
  restorePending: boolean;
  checklist: AndroidTestChecklist;
  screenshots: { id: string; createdAt: string }[];
  network: "original" | "offline" | "slow";
  rotation: "original" | "rotate-0" | "rotate-90";
  crashCheck: { crashes: number; anrs: number; checkedAt: string } | null;
}

export type AndroidTestResult =
  | { cancelled: true }
  | {
      cancelled: false;
      deviceName: string;
      packageName: string;
      versionCode: number;
      versionName: string;
      artifactSha256: string;
      report: AndroidTestReport;
    };

export interface IosSimProfile {
  id: string;
  name: string;
  family: "iphone" | "ipad";
  runtimeId: string;
}
export interface IosSimDevice extends IosSimProfile {
  state: string;
  typeId?: string;
}
export type IosSetupState =
  | "unsupported" | "xcode-missing" | "xcode-setup" | "catalog-error"
  | "runtime-missing" | "catalog-empty" | "ready";

export type IosSimulatorViewer = "device-hub" | "simulator" | "manual";

export interface IosSimCatalog {
  setupState: IosSetupState;
  viewer?: IosSimulatorViewer;
  ready: boolean;
  canDownload: boolean;
  hint?: string;
  runtimes: { id: string; name: string; version: string }[];
  devices: IosSimDevice[];
  profiles: IosSimProfile[];
}
export type IosTestSelection =
  | { kind: "existing"; id: string }
  | { kind: "profile"; id: string; runtimeId: string };
export type IosTestAction = "capture" | "crashes" | "open-viewer" | "checklist" | "finish";
export interface IosTestReport {
  id: string;
  projectId: string;
  deviceName: string;
  runtime: string;
  bundleId: string;
  versionName: string | null;
  buildNumber: string | null;
  viewer: IosSimulatorViewer;
  viewerOpened: boolean;
  lockReconciled: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  active: boolean;
  deviceBound: boolean;
  checklist: AndroidTestChecklist;
  screenshots: { id: string; createdAt: string }[];
  crashCheck: { signals: number; checkedAt: string; windowSeconds: number; limited: boolean } | null;
}
export type IosTestResult = { cancelled: true } |
  { cancelled: false; deviceName: string; runtime: string; bundleId: string; viewer?: IosSimulatorViewer; viewerOpened?: boolean; lockReconciled?: boolean; report: IosTestReport };

export interface SystemBridge {
  readonly runtime: "electron" | "web";

  system: {
    detect(): Promise<SystemInfo>;
    ensureAndroidSdk?(): Promise<{
      ok: boolean;
      errorCode?: string;
      installed?: string[];
      state: NonNullable<SystemInfo["androidSdkState"]>;
    }>;
    copyText(value: string): Promise<boolean>;
  };

  projects: {
    detect(path: string): Promise<DetectedFiles | null>;
    scan(rootPath: string): Promise<ScannedProject[]>;
    chooseFolder(): Promise<string | null>;
    reauthorizeFolder(expectedPath: string): Promise<string | null>;
  };

  git: {
    inspectRemote(remoteUrl: string): Promise<GitRemoteInfo>;
    clone(args: { remoteUrl: string; branch: string }): Promise<GitCloneResult>;
    status(args: {
      projectPath: string;
      remoteUrl: string;
      branch: string;
    }): Promise<GitProjectStatus>;
    check(args: {
      projectPath: string;
      remoteUrl: string;
      branch: string;
    }): Promise<GitProjectStatus>;
    sync(args: {
      projectPath: string;
      remoteUrl: string;
      branch: string;
      backupLocalChanges?: boolean;
    }): Promise<GitSyncResult>;
  };

  publicationWorkspace: {
    prepare(args: {
      projectPath: string;
      remoteUrl: string;
      branch: string;
    }): Promise<PublicationWorkspaceResult>;
    release(args: {
      projectPath: string;
      workspacePath: string;
    }): Promise<{ released: boolean; workspacePath: string }>;
  };

  publicationArtifacts: {
    promote(args: {
      projectId: string;
      projectName?: string;
      projectPath: string;
      workspacePath: string;
      aabPath: string;
      reportPath?: string;
      sourceSha: string;
      branch?: string;
      applicationId: string;
      versionName: string;
      versionCode: number;
      signerSha256?: string;
      artifactSha256?: string;
      corrections?: string[];
      adjustments?: Array<Record<string, unknown>>;
    }): Promise<PublicationArtifactPromotionResult>;
    recordPreparation(args: {
      aabPath: string;
      notes: string;
      preparedAt?: string;
    }): Promise<{ manifestPath: string; preparedAt: string }>;
    recover(args: {
      projectId: string;
      applicationId?: string;
      versionName?: string;
      versionCode?: number;
    }): Promise<PublicationArtifactRecoveryResult | null>;
  };

  androidPreparation: {
    inspect(projectPath: string): Promise<AndroidPreparationAnalysis>;
    beginRollbackGuard(
      projectPath: string,
      request: AndroidPreparationRequest,
    ): Promise<{ token: string }>;
    rollbackCreatedArtifacts(projectPath: string, token: string): Promise<{ removed: string[] }>;
    completeRollbackGuard(
      projectPath: string,
      token: string,
    ): Promise<{ completed: boolean; created: string[] }>;
    createConfig(
      projectPath: string,
      request: AndroidPreparationRequest,
    ): Promise<AndroidPreparationConfigResult>;
  };

  androidCorrections: {
    preview(projectPath: string, desired: AndroidCorrectionDesired): Promise<AndroidCorrectionPlan>;
    apply(
      projectPath: string,
      desired: AndroidCorrectionDesired,
      token: string,
    ): Promise<AndroidCorrectionResult>;
  };

  iosTest: {
    inspect(): Promise<IosSimCatalog>;
    status(): Promise<{ projectId: string; stage: string } | null>;
    download(projectId: string): Promise<{ cancelled: boolean }>;
    run(args: { projectId: string; selection: IosTestSelection }): Promise<IosTestResult>;
    history(projectId: string): Promise<IosTestReport[]>;
    control(args: { projectId: string; sessionId: string; action: IosTestAction; checklist?: AndroidTestChecklist }): Promise<IosTestReport>;
    revealCapture(args: { projectId: string; sessionId: string; screenshotId: string }): Promise<void>;
  };

  androidTest: {
    inspect(): Promise<AndroidTestDevices>;
    listImages(projectId: string): Promise<AndroidTestImage[]>;
    installTools(projectId: string): Promise<{ cancelled: boolean }>;
    status(): Promise<{ projectId: string; stage: string } | null>;
    run(args: {
      projectId: string;
      recordId: string;
      selection: AndroidTestSelection;
    }): Promise<AndroidTestResult>;
    history(projectId: string): Promise<AndroidTestReport[]>;
    control(args: {
      projectId: string;
      sessionId: string;
      action: AndroidTestAction;
      checklist?: AndroidTestChecklist;
    }): Promise<AndroidTestReport>;
    revealCapture(args: { projectId: string; sessionId: string; screenshotId: string }): Promise<void>;
  };

  aab: {
    /** Inspecte l'identité, la signature et la structure d'un Android App Bundle. */
    inspect(request: AabInspectionRequest): Promise<AabValidationReport>;
  };

  gradle: {
    ensureExecutable(projectPath: string): Promise<GradleEnsureExecutableResult>;
    ensureSigningPatch(androidDir: string): Promise<{
      ok: boolean;
      changed?: boolean;
      errorCode?:
        | "project-not-authorized"
        | "gradle-missing"
        | "invalid-content"
        | "managed-block-corrupt"
        | "write-failed";
    }>;
  };

  backups: {
    create(
      projectPath: string,
      reason: "android-preparation" | "build" | "correction" | "manual" | "publish" | "version",
    ): Promise<NativeBackupResult>;
    restore(
      projectPath: string,
      location: string,
      files: BackupFileRecord[],
      createdPaths?: string[],
    ): Promise<NativeBackupResult & { removed?: string[] }>;
  };

  exec: {
    run(opts: ExecOptions, onLine?: ExecLineHandler, signal?: AbortSignal): Promise<ExecResult>;
  };

  fs: {
    exists(path: string): Promise<boolean>;
    readJson<T = unknown>(path: string): Promise<T | null>;
    readText(path: string): Promise<string | null>;
    stat(path: string): Promise<{ size: number; isFile: boolean; isDir: boolean } | null>;
    listDir(path: string): Promise<string[]>;
    findByExtension(dir: string, ext: string, maxDepth?: number): Promise<string[]>;
  };

  shell: {
    openFolder(path: string): Promise<void>;
    revealItem(path: string): Promise<void>;
    openExternal(url: string): Promise<boolean>;
  };

  net: {
    online(): Promise<boolean>;
  };

  googlePlay: {
    oauthStatus(): Promise<{ available: boolean }>;
    reusableConnections(args: { projectPath: string; packageName: string }): Promise<
      Array<{
        connectionId: string;
        accountEmail: string;
        authMode: "oauth" | "service-account";
        sourceProjectName: string;
      }>
    >;
    reuseConnection(args: {
      projectPath: string;
      packageName: string;
      connectionId: string;
    }): Promise<
      GooglePlayResult<{
        connectionId: string;
        accountEmail: string;
        authMode: "oauth" | "service-account";
        verified: true;
        initializationRequired: false;
      }>
    >;
    connectOAuth(args: { projectPath: string; packageName: string }): Promise<
      GooglePlayResult<{
        connectionId: string;
        accountEmail: string;
        authMode: "oauth";
        verified: boolean;
        initializationRequired: boolean;
      }>
    >;
    importServiceAccount(args: { projectPath: string; packageName: string }): Promise<
      GooglePlayResult<{
        connectionId: string;
        accountEmail: string;
        authMode: "service-account";
        serviceAccountEmail: string;
        cloudProjectId?: string;
      }>
    >;
    testConnection(args: GooglePlayConnectionArgs): Promise<
      GooglePlayResult<{
        accountEmail: string;
        authMode: "oauth" | "service-account";
        packageName: string;
      }>
    >;
    trackStatus(args: GooglePlayConnectionArgs): Promise<
      GooglePlayResult<{
        accountEmail: string;
        authMode: "oauth" | "service-account";
        packageName: string;
        tracks: GooglePlayTrackState[];
      }>
    >;
    latestVersionCode(args: GooglePlayConnectionArgs): Promise<
      GooglePlayResult<{
        accountEmail: string;
        authMode: "oauth" | "service-account";
        packageName: string;
        versionCode: number;
      }>
    >;
    disconnect(args: GooglePlayConnectionArgs): Promise<boolean>;
    promoteVersion(
      args: GooglePlayConnectionArgs & {
        aabPath: string;
        versionCode: number;
        track: Exclude<GooglePlayTrack, "internal">;
        notes: string;
      },
    ): Promise<GooglePlayResult<GooglePlayPublishResult & { promoted?: boolean }>>;
    publishTrack(
      args: GooglePlayConnectionArgs & {
        aabPath: string;
        track: GooglePlayTrack;
        notes: string;
      },
    ): Promise<GooglePlayResult<GooglePlayPublishResult>>;
    publishInternal(
      args: GooglePlayConnectionArgs & {
        aabPath: string;
        notes: string;
      },
    ): Promise<GooglePlayResult<GooglePlayPublishResult>>;
  };

  /**
   * Coffre de secrets système (macOS Keychain, Windows/Linux : stub).
   * INVARIANT : aucun secret ne transite par le journal, le diag ou
   * l'analytics. Seul le rendu qui vient de saisir le mot de passe le
   * connaît, le temps de l'envoyer au coffre.
   */
  secrets: {
    supported(): Promise<SecretsSupportInfo>;
    /** true si stocké avec succès. Un `false` = coffre indisponible. */
    set(profileId: string, field: "storepass" | "keypass", value: string): Promise<boolean>;
    /** Efface toutes les entrées associées à un profil. */
    remove(profileId: string): Promise<boolean>;
  };

  /**
   * Opérations dédiées aux signatures Android. Encapsulent `keytool` afin
   * que le renderer ne manipule jamais un stderr brut ni ne construise
   * lui-même une ligne de commande contenant un mot de passe.
   */
  signing: {
    /** Ouvre un dialog natif pour choisir un fichier .jks / .keystore. */
    chooseKeystore(): Promise<string | null>;
    /** Ouvre un dialog natif pour choisir un dossier de destination. */
    chooseOutputFolder(): Promise<string | null>;
    /** Lit un keystore via `keytool -list -v`. Ne persiste aucun secret. */
    keystoreList(args: SigningKeystoreListArgs): Promise<SigningKeystoreListResult>;
    /** Crée un keystore via `keytool -genkeypair`. Refuse si le fichier existe déjà. */
    keystoreCreate(args: SigningKeystoreCreateArgs): Promise<SigningKeystoreCreateResult>;
    /** Valide un profil enregistré sans ressortir son mot de passe du main process. */
    validateStored(args: {
      profileId: string;
      keystorePath: string;
      alias: string;
      projectPath?: string;
    }): Promise<SigningStoredValidationResult>;
    /** Prépare un jeton Gradle mono-usage ; aucun secret n'est retourné au renderer. */
    prepareBuild(args: {
      profileId: string;
      keystorePath: string;
      alias: string;
      projectPath: string;
      /** Projet géré propriétaire lorsqu'on signe depuis un workspace jetable. */
      sourceProjectPath?: string;
    }): Promise<SigningPrepareBuildResult>;
    /** Scan ciblé : uniquement les racines fournies. Jamais tout le disque. */
    scan(roots: string[]): Promise<SigningScanResult[]>;
    /** Normalise et vérifie le chemin du keystore avant tout lancement Gradle. */
    resolveKeystore(args: {
      storedPath: string;
      projectPath: string;
    }): Promise<SigningKeystoreResolveResult>;
    /** Vérifie qu'un AAB non vide porte une signature JAR valide. */
    verifyAab(path: string): Promise<SigningAabVerifyResult>;
  };
}

