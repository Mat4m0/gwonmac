/**
 * The canonical contracts between main, the preload and the renderer: the IPC
 * channels, the settings, the progress and socket shapes, the Enhancement
 * capability profiles, the ceiling on requests in flight to ArenaNet, and the
 * closed vocabularies each side validates against.
 *
 * These are types and frozen values only. Nothing here has behaviour, imports
 * Electron, or touches a filesystem, which is what lets both processes and the
 * bundled preloads share one definition rather than three copies that agree
 * until they do not.
 *
 * The closed unions are the load-bearing part. A channel, a notice, a refusal
 * or a capability profile exists only if it is listed here, so adding one is a
 * deliberate edit that the compiler then demands both sides honour. Codes cross
 * these boundaries; the sentence a player reads is written in the renderer,
 * where it can be tested against what is actually shown.
 */
import type { HubSettingsApi } from "./hub-settings.js";
import type { ErrorCode } from "./errors.js";
import {
  ENHANCEMENT_CAPABILITY_FIELDS,
  type EnhancementCapability,
  type EnhancementCapabilityProfile,
  type EnhancementCapabilities,
  type EnhancementProgram,
  type EnhancementSelection,
} from "./enhancement-contracts.js";
import type { Invoke, Subscribe } from "./ipc/channel-table.js";
import type { GameChannels as G } from "./ipc/game.js";
import type { ToolsNativeApiExtension } from "./ipc/tools.js";
import type {
  VisualCaptureFailure,
  VisualCaptureStage,
} from "./visual-capture.js";
import type { TravelUserPreferences } from "./travel.js";
import type { AppSettings, RendererWritableSetting } from "./settings/index.js";
import { RELEASE_REPO } from "./project-identity.js";
import { TRADE_SOURCE_URLS } from "./trade-chat.js";

export type BuildKind = "jspi";

export interface SnapshotMetadata {
  size: number;
  chunkSize: number;
  chunkHashes: string[];
  residentBits: Uint8Array;
}

/**
 * Requests in flight to ArenaNet, summed over every scheduler this application
 * runs: the main process chunk store and patch client, and the renderer's
 * snapshot image reader. They spend one budget against infrastructure every
 * installation shares, so lowering this is a decision and raising it is a
 * defect.
 */
export const ARENANET_REQUEST_CEILING = 8;

/**
 * The game client's WASM heap maximum, compiled into ArenaNet's build: the
 * glue's `getHeapMax()` returns exactly this. Every surface that reasons
 * about heap headroom — the renderer's watermark notice, the crash detail,
 * the diagnostics summary — derives from this one number, so a future client
 * built with a larger cap (`-sMAXIMUM_MEMORY=4GB` is the upstream ask) is a
 * one-line change here rather than a hunt for stale "2048 MiB" literals.
 */
export const WASM_HEAP_CAP_BYTES = 2_147_483_648;

/**
 * The bounds a build template transfer is held to, in both directions.
 *
 * One declaration because two processes enforce them and must not disagree:
 * `app/renderer/template-format.ts` applies them while parsing what a player
 * picked, and `app/main/template-export.ts` re-applies them to the payload that
 * arrives over IPC, which is the only version of these numbers that is a trust
 * boundary rather than a format rule.
 *
 * `entries` sits well past the game's own 550-per-root ceiling, so a real
 * collection is never refused; it is here to bound one gesture. `nameLength`
 * is the client's `WCHAR name[260]` record minus `.txt` and its terminator —
 * `matchingEntries` in `app/renderer/template-save-compatibility.ts` drops
 * anything at or past that, so a longer name would import successfully and
 * then be invisible in game.
 */
export const TEMPLATE_CEILINGS = {
  entries: 4_000,
  codeLength: 512,
  nameLength: 255,
} as const;

/**
 * One build template on its way out to a folder the player chose. `path` is
 * relative to that folder, `/`-separated, and already sanitised by the renderer
 * that read it out of the mount; `app/main/template-export.ts` re-checks it
 * before writing, because a path is the one field that decides where a write
 * lands. `contents` is the code alone — the game writes no trailing newline and
 * a file that gains one stops being the same file.
 */
/**
 * How an export ended. A value rather than a rejection for the same reason
 * `FullDownloadOutcome` is one: Electron flattens a rejection to its message,
 * and the sentence belongs to `app/renderer/failure-messages.ts`.
 */
export type TemplateExportResult =
  | { status: "cancelled" }
  | { status: "written"; count: number }
  | { status: "failed"; errorCode: ErrorCode };

/**
 * Why a ready client is not simply "ready": the launch took a fallback the
 * player may want to know about. A closed union for the same reason failure
 * codes are one: the sentence the player reads belongs to the launcher
 * (`playableNoticePresentation`, `app/ui/launcher/src/update-game-files-copy.ts`),
 * where it can be tested.
 */
export const NOTICE_CODES = [
  "cached-live-probe",
  "rejected-candidate-fallback",
  "update-failed-previous-restored",
  "offline-using-cached-client",
] as const;

export type NoticeCode = (typeof NOTICE_CODES)[number];

/**
 * A client preparation that is still running. `label` is the last English the
 * main process writes into this channel, and the renderer already substitutes
 * its own text for every phase but `image`.
 */
export interface DownloadActivity {
  phase:
    | "starting"
    | "checking"
    | "client"
    | "image"
    | "ready";
  label: string;
  received: number;
  total: number;
  bytesPerSecond: number;
  secondsRemaining: number | null;
  /** Canonical state of the automatic complete-game download, when active or settled. */
  fullDownload?: FullDownloadState;
}

/**
 * A client preparation that failed. The code is the entire payload: this used
 * to be a finished English sentence built in the main process, which put the
 * wording of a user-facing failure in the one place that cannot see the UI and
 * cannot be tested against it. The launcher (`backgroundDownloadFailure`,
 * `app/ui/launcher/src/update-game-files-copy.ts`) is now the only place that
 * sentence is chosen, and a code is also the only thing the diagnostics export
 * is allowed to carry.
 *
 * A separate member rather than a nullable field on the one above, so that a
 * failure without a code and a code without a failure are both build errors.
 */
export interface DownloadFailure {
  phase: "error";
  errorCode: ErrorCode;
}

export type DownloadProgress = DownloadActivity | DownloadFailure;

export type FullDownloadState =
  | { status: "running" }
  | { status: "stopping" }
  | { status: "complete" }
  | { status: "paused" }
  | { status: "failed"; errorCode: ErrorCode };

/**
 * How a full-game download ended. It replaces a `boolean` plus a rejected
 * promise carrying an English sentence: Electron flattens a rejection to its
 * message, so a *value* is the only way a code can cross to the renderer, and
 * the renderer is where the sentence belongs. Verified data survives all
 * three, which is why "failed" needs no separate "how much was kept".
 */
export type FullDownloadOutcome =
  | { status: "complete" }
  | { status: "stopped" }
  | { status: "failed"; errorCode: ErrorCode };

export interface CacheInfo {
  bytes: number;
  chunks: number;
  totalBytes: number;
  totalChunks: number;
  /**
   * Free bytes on the game-data volume when this info was built, or -1 when
   * the volume could not be measured. Advisory: the download preflight in
   * chunk-store.ts re-measures and is the enforcement.
   */
  freeBytes: number;
  /**
   * How many more bytes must be freed before the full download could start,
   * or 0 when it fits (or cannot be judged). Computed in the main process
   * beside the preflight's own margin, because the renderer cannot import
   * that constant at runtime and a second copy of it would drift. ClientRuntime
   * owns both the active cache and this advisory projection.
   */
  fullDownloadShortfall: number;
}

export interface SocketOpenedEvent {
  type: "open";
  socketId: number;
  /** Destination port from the closed allowlist; never a host name. */
  port: number;
}

export interface SocketDataEvent {
  type: "data";
  socketId: number;
  data: Uint8Array;
}

/**
 * Why a socket closed. Closed vocabulary because this value crosses to the
 * renderer *and* into the diagnostics export; it used to be free text, and one
 * of its five producers passed `error.message` straight through.
 */
export type SocketCloseReason =
  | "requested"
  | "peer"
  | "owner"
  | "timeout"
  | "error";

/**
 * Why a socket failed. Node's `errno` set is open and its messages quote the
 * destination address, so failures are classified into this allowlist and
 * anything unrecognised becomes "other".
 */
export type SocketFailureCode =
  | "timeout"
  | "refused"
  | "reset"
  | "unreachable"
  | "dns"
  | "other";

export interface SocketClosedEvent {
  type: "close";
  socketId: number;
  reason: SocketCloseReason;
}

export interface SocketErrorEvent {
  type: "error";
  socketId: number;
  code: SocketFailureCode;
}

export type SocketEvent =
  | SocketOpenedEvent
  | SocketDataEvent
  | SocketClosedEvent
  | SocketErrorEvent;

export interface GraphicsDiagnostics {
  userAgent: string;
  jspi: boolean;
  webglVersion: string;
  renderer: string;
  vendor: string;
  hardwareAcceleration: boolean;
  canvasWidth: number;
  canvasHeight: number;
  offscreenWidth: number;
  offscreenHeight: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  devicePixelRatio: number;
  renderScale: AppSettings["renderScale"];
  antialias: boolean;
  samples: number;
}

export interface ClockSyncResponse {
  mainReceiveUs: number;
  mainSendUs: number;
}

export const DIAGNOSTIC_PROFILES = [
  "standard",
  "no-gl-overrides",
  "official-baseline",
  "direct-canvas",
] as const;
export type DiagnosticProfile = (typeof DIAGNOSTIC_PROFILES)[number];

export type AppSettingsPatch = Partial<AppSettings>;

/** Settings fields the sandboxed game renderer may write through generic IPC. */
export type RendererSettingsPatch = Readonly<Partial<Pick<AppSettings, RendererWritableSetting>>>;

export type SettingsResetOutcome =
  | Readonly<{
      status: "complete";
      settings: AppSettings;
      /** Null when a Core launch intentionally leaves stored Tools data alone. */
      travelPreferences: TravelUserPreferences | null;
    }>
  | Readonly<{
      status: "partial";
      settings: AppSettings;
      travelPreferences: TravelUserPreferences | null;
      pending: "travel";
    }>;


export interface StoredCredentials {
  username: string;
  password: string;
}

/**
 * Why an interactive Steam sign-in produced no token. A closed vocabulary that
 * crosses to the renderer so the player can be told what happened instead of
 * silently landing back on the login screen; the sentence itself lives in
 * `app/renderer/failure-messages.ts`. `cancelled` stays silent by design —
 * the player closed the window and needs no explanation of their own action.
 */
export type SteamRefusalReason =
  | "cancelled"
  | "state-mismatch"
  | "no-token"
  | "failed";

/**
 * What a Steam token request produced. `reason` is present only when an
 * interactive sign-in ran and did not complete; a silent probe with nothing
 * stored answers `{ token: null }` alone, which is a normal launch, not news.
 */
export type SteamTokenResult =
  | { token: string; reason?: never }
  | { token: null; reason?: never }
  | { token: null; reason: SteamRefusalReason };

export type ExternalLinkKind =
  | "github"
  | "bugReport"
  | "featureRequest"
  | "discord"
  | "arenaNetSupport"
  | "donate"
  | "releases"
  | "store"
  | "kamadanTrade"
  | "preSearingTrade";

/**
 * Directories the renderer may ask to reveal in Finder. A closed enum, never
 * a path: the renderer names an intent, main resolves the location, and no
 * filesystem path crosses the bridge in either direction.
 */
export type RevealKind = "gameData";

// The application and website both use this canonical release location.
export const EXTERNAL_URLS: Record<ExternalLinkKind, string> = {
  github: `https://github.com/${RELEASE_REPO}`,
  bugReport: `https://github.com/${RELEASE_REPO}/issues/new?template=bug-report.yml`,
  featureRequest: `https://github.com/${RELEASE_REPO}/issues/new?template=feature-request.yml`,
  discord: "https://discord.gg/Z9ft52RBD3",
  arenaNetSupport: "https://help.guildwars.com/hc/en-us/requests/new",
  donate: "https://ko-fi.com/mat4m0",
  releases: `https://github.com/${RELEASE_REPO}/releases`,
  // Official ArenaNet store, for players who do not own the game yet.
  store: "https://store.guildwars.com/en-us",
  kamadanTrade: TRADE_SOURCE_URLS.kamadan.website,
  preSearingTrade: TRADE_SOURCE_URLS["pre-searing"].website,
};

/**
 * Why a release check produced no answer. Closed vocabulary because the
 * renderer renders one message per member, and because "we could not tell"
 * must never arrive looking like "you are up to date".
 *
 * `rate-limited` remains separate from `server`: a static host may still ask
 * a client to slow down, and that answer needs its own sentence.
 */
export type AppUpdateErrorCode =
  | "rate-limited"
  | "offline"
  | "timeout"
  | "server"
  | "unreadable"
  | "unsupported-build"
  | "updater-unavailable"
  | "feed-invalid"
  | "download-failed";

/**
 * One closed state union. `latestVersion` is re-rendered from the parsed
 * version rather than passed through from the API response, so no free text
 * from the network reaches the UI.
 */
export type AppUpdateState =
  | {
      phase: "idle";
      currentVersion: string;
      lastCheckedAt?: string;
    }
  | {
      phase: "checking";
      currentVersion: string;
      lastCheckedAt?: string;
    }
  | {
      phase: "up-to-date";
      currentVersion: string;
      latestVersion: string;
      checkedAt: string;
    }
  | {
      phase: "downloading";
      currentVersion: string;
      latestVersion: string;
      checkedAt: string;
    }
  | {
      phase: "ready";
      currentVersion: string;
      latestVersion: string;
      checkedAt: string;
    }
  | {
      /**
       * Returning to Stable would be a downgrade, which Squirrel must never
       * perform. The renderer may open only the fixed Releases page and name
       * this exact stable version; no asset URL crosses the bridge.
       */
      phase: "manual-stable-return";
      currentVersion: string;
      checkedAt: string;
      stableVersion: string;
    }
  | {
      phase: "failed";
      currentVersion: string;
      lastCheckedAt?: string;
      reason: AppUpdateErrorCode;
    };

export type SettingsPane =
  | "data"
  | "templates"
  | "display"
  | "maps"
  | "controls"
  | "updates"
  | "advanced";

/**
 * Why a selected or required feature is absent from the served session:
 * the verifier refused this Guild Wars build, a proved module could not be
 * prepared, or the build could not be checked at all (the verifier timed out,
 * crashed or answered malformed; the next start checks again).
 */
export type UnavailableReason = "game-update" | "preparation-failed" | "check-failed";

/** What a player reads when this build could not be checked (`check-failed`). */
export const BUILD_CHECK_FAILED = "Couldn’t check this Guild Wars build. Trying again at next start.";

export type RequiredFeatureStatus =
  | Readonly<{ status: "available" }>
  | Readonly<{ status: "unavailable"; reason: UnavailableReason }>;

export type OptionalFeatureStatus =
  | RequiredFeatureStatus
  | Readonly<{ status: "off" }>;

/**
 * The certified client stages a Feature can name in `uses` besides the Enhancement capabilities:
 * each is its own transform of the official module, proved by the verifier on its own.
 */
export const STAGE_USES = Object.freeze(["cartography"] as const);
export type StageUse = (typeof STAGE_USES)[number];
/** What a Feature can name in `uses`: an Enhancement capability or a certified stage. */
export type FeatureUse = EnhancementCapability | StageUse;

export interface ClientCompatibility {
  /**
   * sha256 of ArenaNet's official module for this session. It names the build,
   * so a notice can be acknowledged per build instead of per launch.
   */
  clientSha256: string;
  /** Main's effective state from the exact module served for this session. */
  features: Readonly<{
    gameFileSaving: RequiredFeatureStatus;
    nativeDoubleClick: OptionalFeatureStatus;
  } & Record<FeatureUse, OptionalFeatureStatus>>;
}

export const ENHANCEMENT_RUNTIME_FEATURES = ENHANCEMENT_CAPABILITY_FIELDS;
export type EnhancementRuntimeFeature = EnhancementCapability;

export type ClientTransforms = Readonly<{
  templateSave: boolean;
  cartography: boolean;
  nativeDoubleClick: boolean;
  soundDecodeRepair: boolean;
}>;

export type RuntimeEnhancementFeatureVerdict = Readonly<{
  status: "off" | "proved" | "changed" | "ambiguous";
  /** Always sourced from the verifier's closed invariant vocabulary. */
  invariant: string | null;
  candidates: number | null;
}>;

export type RuntimeEnhancementVerification = Readonly<{
  requestedProfile: EnhancementCapabilityProfile | null;
  effectiveProfile: EnhancementCapabilityProfile | null;
  preparationFailureStage:
    | "template-save"
    | "enhancement"
    | "cartography"
    | "native-double-click"
    | "sound-decode-repair"
    | null;
  featureVerdicts: Readonly<Record<
    EnhancementCapability,
    RuntimeEnhancementFeatureVerdict
  >> | null;
}>;

/** Effective launch state written into diagnostics without renderer inference. */
export type RuntimeDiagnosticState =
  | Readonly<{
      status: "preparing";
      diagnosticProfile: DiagnosticProfile;
      enhancementProgram: EnhancementProgram;
      enhancementCapabilitiesRequested: EnhancementCapabilities;
    }>
  | Readonly<{
      status: "active";
      generation: number;
      diagnosticProfile: DiagnosticProfile;
      enhancementProgram: EnhancementProgram;
      presentationPath: "direct-canvas" | "offscreen-imagebitmap";
      artifactKind: "official" | "derived";
      officialWasmSha256: string | null;
      officialJsSha256: string | null;
      selectedWasmSha256: string | null;
      selectedJsSha256: string | null;
      enhancementCapabilitiesRequested: EnhancementCapabilities;
      enhancementFeaturesEffective: ClientCompatibility["features"] | null;
      enhancementVerification: RuntimeEnhancementVerification;
      transforms: ClientTransforms;
      observers: Readonly<{
        heapGrowth: true;
        textureCalls: boolean;
        glProgramCache: boolean;
      }>;
      snapshot: Readonly<{
        size: number;
        chunkSize: number;
        chunkCount: number;
      }>;
    }>;

/**
 * The candidate generation this renderer is serving. A renderer captures it
 * before loading the game glue and returns that exact value only after its own
 * first-frame and socket-open evidence. Main refuses a token for any other
 * active generation or candidate marker.
 */
export interface ClientHealthToken {
  readonly generation: number;
  readonly fingerprint: string;
}

/**
 * What this session is running. Compatibility is `null` while the client is
 * prepared, and for the official fallback when its hash cannot be read.
 * `appVersion` is always known, because a user filing a bug should not have to
 * hunt through the menu bar for it. `healthToken` exists only while the active
 * generation is awaiting renderer health evidence.
 */
export type ClientSession = {
  appVersion: string;
  compatibility: ClientCompatibility | null;
  healthToken: ClientHealthToken | null;
};

/**
 * Everything the renderer must know before its first script runs. It used to
 * ride on the renderer URL as query parameters, which forced the trust root to
 * allow-list them — including the Core cursor capability, which is launch
 * state and has no business in a navigation check. It travels as a preload argument
 * instead, so `isCanonicalRendererUrl` accepts no query string at all.
 */
export interface RendererInit {
  /** Enables bounded console evidence. Always false in packaged builds. */
  development: boolean;
  /** Fixed developer program for this launch. Always `none` when packaged. */
  enhancementProgram: EnhancementProgram;
  /** The independently selected Enhancement tools for this launch. */
  enhancementSelection: EnhancementSelection;
  /** Effective restart-required isolation profile for this renderer. */
  diagnosticProfile: DiagnosticProfile;
  /** Template filesystem syscall trace. Unpackaged builds only. */
  templateFsTrace: boolean;
  /** Opaque, immutable generation selected when this game window opened. */
  texturePackGeneration: string | null;
  /**
   * The player's macOS double-click interval in milliseconds, read when this
   * game window opened; null when unset, which means the system default.
   */
  doubleClickMs: number | null;
}

/**
 * Prefix of the single `webPreferences.additionalArguments` entry that carries
 * a JSON `RendererInit`. The preload is the only reader.
 */
export const RENDERER_INIT_ARGUMENT = "--gw-renderer-init=";

/**
 * dirfd markers by which ArenaNet's derived client reaches the renderer.
 * `app/client/certification/template-save-compat.ts` appends forwarders that hand the
 * stub's arguments to `__syscall_newfstatat` behind one of these, and
 * `app/renderer/template-save-compatibility.ts` answers them against the
 * mounted IDBFS. No real call can produce a negative dirfd.
 *
 * Canonical here rather than beside the transform because both halves need the
 * values and neither can import the other: the renderer is a sandboxed classic
 * script, so its copy travels through the bundled game preload. When the two were
 * hand-mirrored, drift silently turned every bridged call into an ordinary
 * `stat` — no error, no log, just templates that stopped saving.
 */
export const WASM_BRIDGE_MARKERS = {
  ensureDirectory: -70_001,
  findFiles: -70_002,
  fileBaseName: -70_003,
  deleteFile: -70_004,
  fileExists: -70_005,
} as const;

export type WasmBridgeMarkers = typeof WASM_BRIDGE_MARKERS;

/**
 * The closed set of things the main process asks the renderer to do. These
 * arrived as JavaScript source built by string interpolation and run with
 * `executeJavaScript` — one of them spliced a capture level into the source.
 * They are events, so they travel as events and `level` travels as a number.
 */
export type RendererCommand =
  | { type: "hub.toggle" }
  | { type: "hub.settings" }
  /** Command-Q: show the in-game quit-or-reload panel; "unhandled" sends main to its native dialog. */
  | { type: "quit.panel" }
  | { type: "input.reset" }
  | { type: "input.release"; code: string }
  | { type: "text.edit"; command: TextEditCommand }
  | { type: "accounts.settings.open" }
  | { type: "tools.toggle" }
  | { type: "trade.toggle" }
  | { type: "whispers.toggle" }
  | { type: "storage.open" }
  | { type: "travel.toggle" }
  | { type: "character.toggle" }
  | { type: "game.call-target" }
  | { type: "game.resign" }
  | { type: "filesystem.sync" }
  | { type: "input.trace"; enabled: boolean }
  | { type: "diagnostics.toggle" }
  | { type: "diagnostics.visual"; token: string }
  | {
      type: "diagnostics.capture";
      action:
        | "reset"
        | "stopped"
        | "flush"
        | "problem-marked"
        | "visual-problem";
    }
  | { type: "diagnostics.capture"; action: "started"; level: 1 | 2 };

/** What the renderer can truthfully acknowledge over IPC. */
export const RENDERER_COMMAND_COMPLETIONS = [
  "completed",
  "unhandled",
  "failed",
] as const;
export type RendererCommandCompletion =
  (typeof RENDERER_COMMAND_COMPLETIONS)[number];

/** Main adds its own bounded-wait result to the renderer's acknowledgement. */
export const RENDERER_COMMAND_OUTCOMES = [
  ...RENDERER_COMMAND_COMPLETIONS,
  "timed-out",
] as const;
export type RendererCommandOutcome =
  (typeof RENDERER_COMMAND_OUTCOMES)[number];

/** The visual-report metadata written into a diagnostics ZIP manifest. */
export interface VisualProblemManifest {
  rendererOutcome: RendererCommandOutcome;
  gameWindowCount: number;
  screenshotRequested: boolean;
  includedStages: readonly VisualCaptureStage[];
  missingStages: Readonly<Partial<Record<VisualCaptureStage, VisualCaptureFailure>>>;
  screenshotPrivacy: "player-consented-unscanned";
}

/**
 * The two `gw://` routes the build editor fetches.
 *
 * Named here for the same reason `IPC` is: both sides of a process boundary
 * spell them, and a rename that only lands on one side compiles, lints, and
 * fails at runtime as an empty skill picker. `app/main/protocol.ts` serves
 * them and `app/ui/tools/src/host.ts` asks for them.
 */
export const SKILL_CATALOGUE_ROUTE = "skill-catalog.json";
export const SKILL_ICON_ROUTE = (skillId: number): string =>
  `skill-icons/${skillId}.bmp`;
/** What `SKILL_ICON_ROUTE` produces, as the server's matcher. */
export const SKILL_ICON_PATTERN = /^skill-icons\/([0-9]{1,7})\.bmp$/u;

export type GameTextEditRequest =
  | { command: "copy"; text: string }
  | { command: "cut"; text: string }
  /** A `secret` field (password or email) receives the clipboard unchanged. */
  | { command: "paste"; field: "text" | "secret" }
  | { command: "selectAll" };

export type GameTextEditCommand = GameTextEditRequest["command"];
/**
 * A macOS Edit command. Undo and Redo edit only an ordinary gwonmac field;
 * the Guild Wars editor keeps its own text, so they never reach it.
 */
export type TextEditCommand = GameTextEditCommand | "undo" | "redo";

export const GAME_RELOAD_CAUSES = [
  "memory-warning",
  "menu",
  "crash-retry",
  "command-q",
] as const;
export type GameReloadCause = (typeof GAME_RELOAD_CAUSES)[number];

// Far above any text a game field holds, low enough that a renderer gone
// wrong cannot stuff megabytes into the OS pasteboard.
export const CLIPBOARD_TEXT_CEILING = 64 * 1024;

export interface CoreGwNativeApiBase {
  /** Launch-time configuration, available before the first renderer script. */
  init: RendererInit;
  /**
   * The derived client's dirfd markers. Not a capability — a constant the
   * sandboxed renderer cannot import, carried by the one bridge that can.
   */
  wasmBridgeMarkers: WasmBridgeMarkers;
  commands: {
    /**
     * Register the renderer's single command handler. A second registration is
     * an error. Main receives success or failure only after the returned
     * promise settles, so an awaited capture flush cannot be acknowledged
     * early or have a rejection disguised as success.
     */
    handle(
      handler: (
        command: RendererCommand,
      ) => void | "unhandled" | Promise<void | "unhandled">,
    ): void;
  };
  inputTrace: {
    onEntry: Subscribe<G["inputTraceEvent"]>;
  };
  snapshot: {
    metadata: Invoke<G["snapshotMetadata"]>;
  };
  dns: {
    resolve: Invoke<G["dnsResolve"]>;
  };
  sockets: {
    connect: Invoke<G["socketConnect"]>;
    send: Invoke<G["socketSend"]>;
    close: Invoke<G["socketClose"]>;
    onEvent: Subscribe<G["socketEvent"]>;
  };
  settings: {
    get: Invoke<G["settingsGet"]>;
    set: Invoke<G["settingsSet"]>;
    onChange: Subscribe<G["settingsEvent"]>;
  };
  credentials: {
    load: Invoke<G["credentialsLoad"]>;
    save: Invoke<G["credentialsSave"]>;
    clear: Invoke<G["credentialsClear"]>;
  };
  /**
   * The Steam login token, which the game client redeems in `login.xml`.
   *
   * Deliberately a sibling of `credentials` rather than part of it: the two
   * secrets have different shapes and different validators, and `credentials`
   * is the one the saved-login invariant is written about.
   *
   * Fetched on demand and never cached in the renderer, so the token exists
   * there only for as long as it takes to hand to the client.
   */
  steam: {
    /**
     * The token to log in with, or a refusal.
     *
     * `silent` is the client's launch-time probe: it may only read what is
     * already stored. A non-silent request is the player having clicked the
     * button, and is the only thing that may open a Steam sign-in window.
     */
    getToken: Invoke<G["steamToken"]>;
    /**
     * Hand back what the account service returned. Refreshes the stored
     * expiry only when the token matches the one already held; anything else
     * is ignored, because overwriting a working credential with a value that
     * cannot be replayed would cost the player their next login.
     */
    store: Invoke<G["steamStore"]>;
    /** Forget the stored token. Signing out here does not unlink the account. */
    clear: Invoke<G["steamClear"]>;
  };
  diagnostics: {
    clockSync: Invoke<G["diagnosticsClockSync"]>;
    recordClockOffset: Invoke<G["diagnosticsClockResult"]>;
    recordGraphics: Invoke<G["diagnosticsGraphics"]>;
    recordRendererMetrics: Invoke<G["diagnosticsRendererMetrics"]>;
    recordRendererFrames: Invoke<G["diagnosticsRendererFrames"]>;
    recordRendererMilestone: Invoke<G["diagnosticsRendererMilestone"]>;
    current: Invoke<G["diagnosticsCurrent"]>;
    submitVisualCapture: Invoke<G["diagnosticsVisualSubmit"]>;
  };
  accounts: {
    get: Invoke<G["hubAccountsGet"]>;
    open: Invoke<G["hubAccountOpen"]>;
  };
  hubSettings: HubSettingsApi;
  app: {
    showLauncher: Invoke<G["appShowLauncher"]>;
    openExternal: Invoke<G["appOpenExternal"]>;
    /** Reveal a named app directory in Finder. */
    reveal: Invoke<G["appRevealPath"]>;
    /** Shows the launcher's Settings, at a section or control when given. */
    openSettings: Invoke<G["appOpenSettings"]>;
    requestQuit: Invoke<G["appRequestQuit"]>;
    /**
     * The account's Quit-or-Reload confirmation sheet, the same one Command-Q opens. "stayed"
     * means this window keeps playing; undefined means another request already owns the sheet.
     */
    showQuitOrReload: Invoke<G["appShowQuitOrReload"]>;
    reloadGame: Invoke<G["appReloadGame"]>;
    claimRelogIntent: Invoke<G["appClaimRelogIntent"]>;
  };
  clipboard: {
    /**
     * Copy out of the game's text proxy. The Emscripten client ships no
     * clipboard platform layer, so the only text that can truthfully reach
     * the OS clipboard is what a proxy field holds; canvas-rendered text
     * never arrives here.
     */
    writeText: Invoke<G["clipboardWriteText"]>;
    /** Apply one validated request to the game's active text field. */
    edit: Invoke<G["clipboardEdit"]>;
    /**
     * Read the OS pasteboard so a player can import build codes they copied
     * from a guild page or a forum post.
     *
     * This is the one capability here that widens what the renderer can reach:
     * whatever was last copied — plausibly a password — becomes readable by a
     * process that persists files. It is bounded by the same ceiling as the
     * write direction, it is only ever called from an explicit "Import from
     * Clipboard" click, and nothing it returns is written until the player has
     * seen the parsed result and confirmed it.
     */
    readText: Invoke<G["clipboardReadText"]>;
  };
  templates: {
    /**
     * Write the game's saved build templates into a folder the player chooses.
     * The renderer supplies the tree because only it can see the mount; main
     * owns the dialog, the destination, and the refusal of any path that would
     * not stay inside it.
     */
    export: Invoke<G["templatesExport"]>;
  };
  /** Main's facts for this window's Feature decision; the renderer adds where the character stands. */
  features: {
    get: Invoke<G["featuresGet"]>;
    onChange: Subscribe<G["featuresEvent"]>;
  };
  client: {
    healthy: Invoke<G["clientHealthy"]>;
    session: Invoke<G["clientSession"]>;
    featureFailure: Invoke<G["clientFeatureFailure"]>;
    readyToPresent: Invoke<G["gameReadyToPresent"]>;
  };
  profileTemplates: {
    loadTemplates: Invoke<G["profileTemplatesLoad"]>;
    saveTemplates: Invoke<G["profileTemplatesSave"]>;
  };
}

type LaunchRendererInit<Tools extends boolean> = Omit<
  RendererInit,
  "enhancementSelection"
> & Readonly<{
  enhancementSelection: Omit<EnhancementSelection, "tools">
    & Readonly<{ tools: Tools }>;
}>;

type LaunchGwNativeApi<Tools extends boolean> = Omit<CoreGwNativeApiBase, "init">
  & Readonly<{ init: LaunchRendererInit<Tools> }>;

/** The capability surface the Core preload exposes. */
export type CoreGwNativeApi = LaunchGwNativeApi<false>;

/** The complete API only the Tools preload exposes. */
export type ToolsGwNativeApi = LaunchGwNativeApi<true> & ToolsNativeApiExtension;

/** Historical full-bridge name retained for standalone Tools and fixtures. */
export type GwNativeApi = ToolsGwNativeApi;

/** The game renderer receives exactly one launch-discriminated surface. */
export type RendererGwNativeApi = CoreGwNativeApi | ToolsGwNativeApi;
