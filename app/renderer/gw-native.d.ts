/**
 * The renderer's global surface: `window.gwNative`, the controllers the host
 * installs alongside it, and the shape of `Module` as this application uses it.
 *
 * Declarations only. Everything named here is implemented elsewhere — in the
 * preload, in the harness, or by ArenaNet's generated glue — so this file
 * changes nothing at runtime. It exists so the renderer's classic scripts are
 * checked against one description of that surface rather than against each
 * other's assumptions.
 */
import type { RendererGwNativeApi } from "../shared/contracts.js";
import type { FeatureFacts } from "../shared/feature-resolve.js";
import type { AppSettings, ToolsSettings } from "../shared/settings/index.js";
import type {
  VisualCaptureFailure,
  VisualCaptureMetadata,
} from "../shared/visual-capture.js";
import type {
  RendererEventName,
  RendererMetrics,
  TextureMemorySnapshot,
} from "../shared/diagnostics.js";
import type { ToolboxObservation } from "../shared/builds/live-party.js";
import type { PublishedCompanionState } from "./companion-snapshot.js";
import type {
  CompanionEffectIconState,
  CompanionPlayerEffectState,
} from "./companion-effect-snapshot.js";
import type { VirtualGamepadController } from "./virtual-gamepad.js";
import type { ControllerPromptTextureStats } from "./controller-prompt-texture.js";
import type {
  CartographyGridStats,
  CartographyModelStats,
  CartographyRouteDiagnostic,
  CompassRangeStats,
} from "../features/cartography/renderer/host.js";
import type {
  CompassFrameController,
  ExplorationController,
  MissionMapFrameController,
  WorldMapFrameController,
  WorldMapAnchorController,
} from "../shared/cartography-spike.js";
import type { CompanionCharacterListState } from "./companion-character-list-snapshot.js";
import type { GameHub } from "./hub-builtins.js";
import type {
  CharacterSwitchContext as SharedCharacterSwitchContext,
  CharacterSwitchHost,
  CharacterSwitchSource,
} from "../features/character-switch/renderer/host.js";
import type {
  InputTrace as SharedInputTrace,
  InputTraceEntry as SharedInputTraceEntry,
  InputTraceRecord as SharedInputTraceRecord,
} from '../shared/input-trace.js';

/**
 * Negative type test, run by every `tsc -p tsconfig.renderer.json`.
 *
 * `AppSettings` was used below without being imported, and `skipLibCheck: true`
 * hid the unresolved name, so the three renderer entry points that take
 * settings were typed against nothing. This declaration must stay an error: if
 * `AppSettings` ever stops constraining again, `renderScale: 3` becomes legal,
 * the directive goes unused, and `tsc` fails on that instead. It is exported
 * only because a type nothing references is not checked for use — it is not a
 * type to build on.
 */
// @ts-expect-error `renderScale` is the closed union 1 | 1.5 | 2; 3 is not a member.
export interface AppSettingsNegativeTypeTest extends AppSettings {
  renderScale: 3;
}

declare global {
  interface GameInputDiagnostics {
    event(name: string, value?: unknown): void;
  }

  interface GameInputController {
    releaseAll(): void;
    traceState(): void;
    cancelAutomaticEnter(): void;
    setLoginProviderChooser(visible: boolean): void;
    expectCharacterSelection(): void;
    submitSavedLogin(expiresAt?: number): Promise<AutomaticEnterOutcome>;
    playSelectedCharacter(): Promise<AutomaticEnterOutcome>;
    acceptReconnect(): Promise<AutomaticEnterOutcome>;
  }

  type AutomaticEnterOutcome =
    | "sent"
    | "physical"
    | "progressed"
    | "unfocused"
    | "cancelled";

  interface GwonmacSurfaceHandle {
    setOpen(open: boolean): void;
    /** A new page replaced the content: a click run that began before it is cancelled. */
    pageChanged(): void;
    raise(): void;
    dispose(): void;
  }

  interface GwonmacDialogHandle {
    show(): void;
    close(): void;
    /** A new page replaced the content: a click run that began before it is cancelled. */
    pageChanged(): void;
    dispose(): void;
  }

  interface GwonmacSurfaceController {
    register(surface: Readonly<{
      root: HTMLElement;
      priority: number;
      transient?: boolean;
      dismiss(): void;
      /** What Escape does once no inner level answered it; `dismiss` when absent. */
      escape?(): void;
    }>): GwonmacSurfaceHandle;
    registerDialog(dialog: Readonly<{
      root: HTMLDialogElement;
      priority: number;
      transient?: boolean;
      dismiss(): void;
      /** What a click on the backdrop does; `dismiss` when absent. */
      backdrop?(): void;
      restoreFocus(): HTMLElement | null;
    }>): GwonmacDialogHandle;
    dismissTransient(): void;
    /** Resolves once the press that activated a control has ended, before a native sheet opens. */
    afterPress(): Promise<void>;
  }

  type InputTraceEntry = SharedInputTraceEntry;
  type InputTraceRecord = SharedInputTraceRecord;
  type InputTrace = SharedInputTrace;

  interface LoadingController {
    set(message: string, fraction: number | null, detail?: string): void;
    fail(message: string, detail?: string): void;
    failFilesystem(): void;
    /**
     * The running game client stopped. `technicalDetail` is the abort's own
     * prose plus heap size — it renders behind a disclosure on the overlay and
     * never leaves the renderer; an omitted value keeps the text a previous
     * call supplied.
     */
    failCrash(technicalDetail?: string): void;
    /** True while the start or failure screen covers the game, so nothing beneath it can be seen. */
    covering(): boolean;
    done(): void;
  }

  interface ArenaNetEglImports {
    eglCreateContext(...args: unknown[]): unknown;
    eglSwapBuffers(...args: unknown[]): unknown;
    emscripten_get_device_pixel_ratio?: () => number;
    emscripten_set_canvas_element_size?(
      target: unknown,
      width: number,
      height: number,
    ): unknown;
  }

  interface ArenaNetGraphicsModule {
    canvas: HTMLCanvasElement | OffscreenCanvas;
  }

  interface RendererDiagnostics {
    resetForCapture(): Promise<void>;
    captureStarted(level: 1 | 2): void;
    captureStopped(): void;
    problemMarked(): void;
    visualProblem(token?: string): Promise<void>;
    event(name: RendererEventName, value?: unknown): void;
    snapshot(
      durationUs: number,
      bytes: number,
      source: "memory" | "native",
    ): void;
    cache(source: "memory" | "native" | "coalesced"): void;
    glProgramQuery(hit: boolean): void;
    scheduler(event: "eviction" | "promotion"): void;
    socketSend(
      started: number,
      syncUs: number,
      payloadBytes: number,
      sourceBackingBytes: number,
      compactBytes: number,
      pending: PromiseLike<unknown>,
    ): void;
    setVisible(visible: boolean): void;
    swap(
      swapUs: number,
      bitmapOutUs: number,
      bitmapPresentUs: number,
      presented?: boolean,
    ): void;
    flush(): Promise<void>;
  }

  interface VisualCaptureLease {
    webglPng: Uint8Array;
    offscreenPng: Uint8Array;
    metadata: VisualCaptureMetadata;
    release(): void;
  }

  interface VisualCaptureError extends Error {
    readonly visualCaptureFailure: VisualCaptureFailure;
  }

  interface VisualCaptureController {
    capture(): Promise<VisualCaptureLease>;
  }

  interface CompanionDeveloperRuntime {
    readonly status: "installed";
    readonly buildId: number;
    readonly programId: number;
    readonly companionAbi: number;
    readonly kernelSha256: string;
    readonly installation: number;
    readonly hertz: number;
    readonly lastRenderUs: number;
    readonly renderP95Us: number;
    readonly snapshotReads: number;
    readonly rejectedSnapshots: number;
    readonly cursorRefreshes: number;
    readonly cursorHiddenRetests: number;
    readonly cursorHiddenGapMs: number | null;
    readonly wasmMemoryBytes: number;
    readonly cursor: Readonly<{
      generation: number;
      pixelHash: number;
      hidden: boolean;
      valid: boolean;
      cssLength: number;
    }> | null;
    readonly readout: Readonly<{ visible: boolean; line: string }> | null;
    readonly toolbox: ToolboxObservation | null;
    /** Minimal roster identity projection exposed only for developer evidence. */
    readonly party: Readonly<{
      status: "ready";
      slotCount: number;
      agentIds: readonly number[];
    }> | Readonly<{ status: "waiting" }> | null;
    readonly xunlaiAccess: boolean | null;
    readonly playerEffects: CompanionPlayerEffectState | null;
    readonly effectIcons: CompanionEffectIconState | null;
  }

  interface CompanionObserverRuntime extends CompanionDeveloperRuntime {
    setHookEnabledForBenchmark(enabled: boolean): void;
  }

  type PreGameState = "unknown" | "character-select" | "reconnect" | "loading";
  type CharacterSwitchContext = SharedCharacterSwitchContext;

  interface PreGameControls {
    state(): PreGameState;
    switchContext(): CharacterSwitchContext;
    diagnosticMask(): number;
  }

  interface CharacterListSource {
    readonly state: CompanionCharacterListState;
    subscribe(listener: (state: CompanionCharacterListState) => void): () => boolean;
    dispose(): void;
  }

  interface EnhancementAutomation {
    set(stage: string): void;
    read(): Readonly<{
      stage: string;
      sequence: number;
      transitions: ReadonlyArray<{
        sequence: number;
        stage: string;
        atMs: number;
      }>;
      enhancementStatus: string;
      tickCount: number;
    }>;
  }

  interface Window {
    gwNativeHudStats?: () => Readonly<{available: boolean; [key: string]: boolean | number | null}>;
    gwNativeMapGraphicsStats?: () => Readonly<Record<"mission" | "world" | "mission_hover" | "world_hover" | "ranges",
      Readonly<{area: number; uploads: number; draws: number; created: number; destroyed: number}> | null>>;
    readonly gwNative: RendererGwNativeApi;
    FS?: {
      syncfs(
        populate: boolean,
        callback: (error?: unknown) => void,
      ): void;
    };
    Module?: {
      canvas?: HTMLCanvasElement & { offscreen?: OffscreenCanvas };
    };
    gwApplySettings?(settings: AppSettings, clientGeneration?: string): void;
    gwCartographyGridStats?(): CartographyGridStats;
    gwCompassRangeStats?(): CompassRangeStats;
    gwNativeCompassTerrainStats?(): Readonly<{ status: "hidden" | "ready" | "unavailable"; area: number; updates: number; uploads: number; created: number; destroyed: number; textureSize: number }>;
    /** Pointer-free atomic epoch and classification diagnostics; development only. */
    gwCartographyModelStats?(): CartographyModelStats;
    /** The last walking-route search: kernel status, steps, trapezoids expanded, milliseconds. */
    gwCartographyRouteStats?(): CartographyRouteDiagnostic | null;
    gwSurfaces: GwonmacSurfaceController;
    gwHub?: GameHub;
    /** Shows the in-game quit-or-reload panel; false while it cannot be shown. */
    gwQuitPanel?(): boolean;
    /**
     * Main's facts for this window's Feature decision (app/main/feature-decision.ts); null until
     * they arrive. app/renderer/feature-on.ts and the companion resolve from them.
     */
    gwFeatureFacts?(): FeatureFacts | null;
    /**
     * The Tools settings (app/shared/settings); it throws until boot() has loaded them.
     * The Hub's own fields stay optional, as before, for page-side test doubles.
     */
    gwToolsSettings(): Omit<ToolsSettings, "hubShortcuts" | "shortcutOverrides" | "calculatorRates">
      & Partial<Pick<ToolsSettings, "hubShortcuts" | "shortcutOverrides" | "calculatorRates">>;
    gwLoading: LoadingController;
    gwDiagnostics: RendererDiagnostics;
    gwVisualCapture?: VisualCaptureController;
    gwSnapshotState?(): Partial<RendererMetrics>;
    /** Current WASM linear-memory size; present once the client is hosted. */
    gwWasmHeapBytes?(): number;
    /** Bounded texture counters for local developer diagnostics. */
    gwTextureStats?(): TextureMemorySnapshot;
    /** Bounded atlas-sized upload fingerprints; unpackaged development only. */
    gwControllerPromptTextureStats?(): ControllerPromptTextureStats;
    /** Certified native Compass frame scalars, published while Maps is installed. */
    gwCompassFrame?: CompassFrameController;
    /** Certified native Mission Map frame scalars, published while Maps is installed. */
    gwMissionMapFrame?: MissionMapFrameController;
    gwWorldMapFrame?: WorldMapFrameController;
    gwWorldMapAnchor?: WorldMapAnchorController;
    /** Certified exploration bitmap dimensions and bounded bit reader, published while Maps is installed. */
    gwExploration?: ExplorationController;
    /** Unpackaged-development controller used to exercise Guild Wars' real gamepad UI. */
    gwVirtualGamepad?: VirtualGamepadController;
    gwStats?(): Record<string, number | boolean>;
    gwCompanionRuntime?: CompanionDeveloperRuntime | CompanionObserverRuntime | null;
    gwPreGameControls?: PreGameControls | null;
    gwCharacterList?: CharacterListSource | null;
    gwCharacterSwitchHost?: CharacterSwitchHost | null;
    gwCharacterSwitch?: CharacterSwitchSource | null;
    /** Unpackaged, read-only account-character research projection. */
    gwCompanionState?: PublishedCompanionState;
    /** The cursor's bounded presentation state; present once the nativeCursor enhancement installs. */
    gwCursorState?(): Readonly<{
      generation: number;
      pixelHash: number;
      hidden: boolean;
      valid: boolean;
      cssLength: number;
    }> | null;
    gwAutomation: EnhancementAutomation;
    gwGlRecon?(): Readonly<{
      livePrograms: number;
      passThrough: Record<string, number>;
    }>;
    gwTemplateFilesystemTrace?(): ReadonlyArray<Readonly<{
      sequence: number;
      operation: string;
      kind?: "skills" | "equipment";
      fd?: number;
      errno?: number;
      requested?: number;
      written?: number;
    }>>;
  }
}

export {};
