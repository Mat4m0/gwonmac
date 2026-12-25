/**
 * The client generation state machine: look for an update, download it, decide
 * what the resulting build may be transformed into, and publish exactly one
 * active client.
 *
 * `publishReadyProgress` is the only thing in the application permitted to
 * publish progress `phase: "ready"`. That phase means the main process has the
 * exact active client generation, which nothing outside this runtime can know;
 * published early, the renderer reads snapshot metadata before a client exists,
 * sees size 0, and streams the whole game over the network.
 *
 * Every operation that moves a generation directory holds one lock for the
 * whole of its work. Update, candidate confirmation and crash rollback all
 * rename the same trees, and two of them interleaving at an await lets one
 * rename away a tree the other is still reading.
 *
 * Certification is consumed, not re-derived: every launch starts without
 * transform authority, then the isolated verifier supplies one structural
 * answer carried through preparation, either from a fresh pass or from this
 * install's signed record of the pass it already made for this exact build
 * (`client-verdict.ts`). A build it cannot prove is served untouched,
 * including builds present in historic regression tables.
 */
import { net } from "electron";
import {
  type CacheInfo,
  type ClientCompatibility,
  type ClientHealthToken,
  type ClientSession,
  type DownloadActivity,
  type DownloadFailure,
  type DownloadProgress,
  type DiagnosticProfile,
  type FullDownloadOutcome,
  type FullDownloadState,
  type NoticeCode,
  type RuntimeDiagnosticState,
  type SnapshotMetadata,
} from "../shared/contracts.js";
import {
  enhancementCapabilityProfile,
  enhancementCapabilitiesRequested,
  ENHANCEMENT_TRANSFORM_ABI,
  ENHANCEMENT_CAPABILITY_FIELDS,
  NO_ENHANCEMENT_CAPABILITIES,
  RELEASE_ENHANCEMENT_CAPABILITIES,
  capabilityRecord,
  type EnhancementCapabilities,
  type EnhancementProgram,
} from "../shared/enhancement-contracts.js";
import { AppError, NotReadyError, errorCode } from "../shared/errors.js";
import { asDigest, clientBuildId } from "../shared/digest.js";
import { INITIAL_PROGRESS } from "../shared/progress.js";
import { certificationFromLocalVerification } from "./certification/client-certification.js";
import {
  PATCH_REQUEST_HEADERS,
  PATCH_REQUEST_TIMEOUT_MS,
  PATCH_ROOT,
  SNAPSHOT,
} from "../main/core/access-key.js";
import { ActiveClientSlot, type ActiveClient } from "./active-client.js";
import { pruneUnreferencedChunks } from "../main/core/chunk-cache.js";
import { readClientCacheInfo } from "../main/core/client-cache-info.js";
import { encodedChunkLimit } from "../main/core/chunk-format.js";
import { ChunkStore } from "./chunk-store.js";
import { prepareClientModule } from "./certification/client-module.js";
import {
  clearRejectedClient,
  confirmClientCandidate,
  pendingCandidateFingerprint,
  readClientCandidate,
  readRejectedClient,
  rejectClientCandidate,
  restoreInvalidClientCandidate,
} from "./client-compatibility.js";
import { sha256File } from "./derived-wasm.js";
import type { Manifest } from "../main/core/manifest.js";
import { Mutex } from "../main/core/mutex.js";
import { PatchClient } from "./patch-client.js";
import {
  createBoundedPatchFetch,
  fetchPatchBytes,
  type PatchFetch,
} from "../main/core/patch-transport.js";
import {
  clientArtifactPath,
  clientManifestPath,
  launchCacheRoots,
} from "../main/core/paths.js";
import {
  migrateLegacyPublishedClientManifest,
  verifyPublishedClientArtifacts,
} from "./published-client.js";
import {
  count,
  gauge,
  logEvent,
  observe,
  peakGauge,
  startClientUpdateSpan,
} from "../main/diagnostics.js";
import type { GamePaths } from "../main/paths.js";
import { runVerifierPass } from "./certification/local-client-verifier-host.js";
import {
  createVerifierPassSlot,
  obtainClientVerdict,
  type ClientVerdict,
  type ClientVerdictOutcome,
} from "./client-verdict.js";
import {
  enhancementCandidateProfile,
  failedStagesField,
} from "./certification/client-verification-pass.js";
import { discardClientVerdictRecord } from "./client-verdict-record.js";
import type {
  AnyLocalFeatureInvariant,
  LocalFeatureVerdicts,
} from "./certification/local-client-verification-contract.js";
import { supportedEnhancementCapabilities } from "./certification/enhancement-builds.js";
import { readClientRuntimeDiagnosticState } from "./client-runtime-diagnostics.js";
import { selectOfficialDiagnosticClient } from "../main/client-diagnostic-selection.js";
import {
  diagnosticDigest,
  optionalFeatureStatus,
  runtimeFeatureVerdicts,
  servedReasons,
} from "./client-runtime-values.js";

export type { ActiveClient } from "./active-client.js";

/**
 * The module chains a release launch can select: Core, and Tools with
 * Cartography. One pass proves both, so switching Tools needs no new proof.
 */
const RELEASE_LAUNCHES = Object.freeze([
  Object.freeze({
    requestedProfile: enhancementCapabilityProfile(RELEASE_ENHANCEMENT_CAPABILITIES.core) ?? "none",
    cartography: false,
  }),
  Object.freeze({
    requestedProfile: enhancementCapabilityProfile(RELEASE_ENHANCEMENT_CAPABILITIES.tools) ?? "none",
    cartography: true,
  }),
]);

interface ClientRuntimeOptions {
  paths: GamePaths;
  hostVersion: string;
  cachedOnly: boolean;
  enhancementCapabilities: EnhancementCapabilities;
  enhancementProgram?: EnhancementProgram;
  cartographySpike?: boolean;
  diagnosticProfile: DiagnosticProfile;
  /** This install's key for the signed verifier record; null when unusable. */
  clientVerdictKey: () => Promise<Uint8Array | null>;
  onProgress: (progress: DownloadProgress) => void;
}

export class ClientRuntime {
  private readonly activeSlot = new ActiveClientSlot();
  /** The one verifier pass this install runs at a time; see `obtainClientVerdict`. */
  private readonly verifierPasses = createVerifierPassSlot();
  /**
   * Held by every operation that moves a generation directory. `update`,
   * candidate confirmation and crash rollback all rename `artifacts`,
   * `artifacts.previous` and `artifacts.failed`, and two of them interleaving
   * at an `await` lets one observe — or rename away — a tree the other had
   * half moved. The full download stays outside it.
   */
  private readonly generationLock = new Mutex();
  private progressValue: DownloadProgress = { ...INITIAL_PROGRESS };
  private initialResidencyRecorded = false;
  /**
   * The store the download is actually driving, kept beside its promise. After
   * a generation swap it is no longer `activeSlot.current.store`, and stopping
   * the current one would stop the new client's prefetch instead. The newest
   * download owns this field; an older one still draining does not clear it.
   */
  private fullDownload: {
    store: ChunkStore;
    promise: Promise<FullDownloadOutcome>;
  } | null = null;
  private gameUpdate: Promise<void> | null = null;
  private gameUpdateAbort: AbortController | null = null;
  /** Exact candidate identity captured by a renderer before it loads glue. */
  private candidateHealthToken: ClientHealthToken | null = null;
  private readonly patchFetch: PatchFetch;

  private readonly options: ClientRuntimeOptions;

  constructor(options: ClientRuntimeOptions) {
    this.options = options;
    this.patchFetch = createBoundedPatchFetch(
      (url, init) => net.fetch(url, init),
      PATCH_REQUEST_TIMEOUT_MS,
    );
  }

  get active(): ActiveClient | null {
    return this.activeSlot.current;
  }

  get compatibility(): ClientCompatibility | null {
    return this.activeSlot.current?.compatibility ?? null;
  }

  get healthToken(): ClientHealthToken | null {
    return this.candidateHealthToken;
  }

  session(appVersion: string): ClientSession {
    return this.activeSlot.current
      ? { appVersion, compatibility: this.compatibility, healthToken: this.candidateHealthToken }
      : { appVersion, compatibility: null, healthToken: null };
  }

  get progress(): DownloadProgress {
    return this.progressValue;
  }

  get isDownloading(): boolean {
    return this.fullDownload !== null;
  }

  diagnosticState(): Promise<RuntimeDiagnosticState> {
    return readClientRuntimeDiagnosticState({
      active: this.activeSlot.current,
      paths: this.options.paths,
      diagnosticProfile: this.options.diagnosticProfile,
      enhancementCapabilities: this.options.enhancementCapabilities,
      enhancementProgram: this.options.enhancementProgram ?? "none",
    });
  }

  async snapshotMetadata(): Promise<SnapshotMetadata> {
    const store = this.activeSlot.current?.store;
    if (!store) {
      throw new NotReadyError("no active client snapshot is available");
    }
    return {
      size: store.size,
      chunkSize: store.chunkSize,
      chunkHashes: store.hashes,
      residentBits: await store.residentBits(),
    };
  }

  async cacheInfo(): Promise<CacheInfo> {
    return readClientCacheInfo(
      this.activeSlot.current?.store ?? null,
      this.options.paths.userData,
    );
  }

  private commitProgress(next: DownloadProgress): void {
    if (next.phase === "ready" && !this.activeSlot.current) {
      throw new NotReadyError("ready progress requires an active client");
    }
    this.progressValue = next;
    this.options.onProgress(next);
  }

  private publishProgress(
    next: DownloadFailure | (DownloadActivity & {
      phase: Exclude<DownloadActivity["phase"], "ready">;
    }),
  ): void {
    this.commitProgress(next);
  }

  private cdnChunkFetcher(compression: "none" | "gzip") {
    return async (hash: string, expectedLength: number) =>
      fetchPatchBytes({
        fetch: this.patchFetch,
        url: `${PATCH_ROOT}/${hash}.bin`,
        headers: PATCH_REQUEST_HEADERS,
        maxBytes: encodedChunkLimit(expectedLength, compression),
        onAttempt: (durationMs) =>
          observe("cache.networkWire", durationMs * 1_000),
      });
  }

  private createStore(
    size: number,
    chunkSize: number,
    chunkHashes: string[],
    compression: "none" | "gzip",
  ): ChunkStore {
    return new ChunkStore({
      chunksDir: this.options.paths.chunks,
      size,
      chunkSize,
      chunkHashes,
      compression,
      fetch: this.options.cachedOnly
        ? async () => {
            throw new Error("cached live probe cannot download missing chunks");
          }
        : this.cdnChunkFetcher(compression),
      metrics: { count, observe, gauge, peak: peakGauge },
    });
  }

  private async selectClientWasm(): Promise<{
    wasmPath: string;
    jsPath: string;
    compatibility: ClientCompatibility | null;
    transforms: ActiveClient["transforms"];
    enhancementVerification: ActiveClient["enhancementVerification"];
  }> {
    const officialWasm = clientArtifactPath(
      this.options.paths.artifacts,
      "Gw.jspi.wasm",
    );
    // The official glue is always served; no stage derives JavaScript.
    const officialJs = clientArtifactPath(this.options.paths.artifacts, "Gw.jspi.js");
    let officialSha256: string;
    try {
      officialSha256 = await sha256File(officialWasm);
    } catch (error) {
      // Nothing can be certified without the hash, so nothing is transformed.
      gauge("wasm.templateSaveCompatible", false);
      gauge("enhancement.supportedBuild", false);
      logEvent({ k: "wasm.clientHashUnavailable",
        code: errorCode(error),
      });
      return {
        wasmPath: officialWasm,
        jsPath: officialJs,
        compatibility: null,
        transforms: { templateSave: false, cartography: false, nativeDoubleClick: false, soundDecodeRepair: false },
        enhancementVerification: {
          requestedProfile: enhancementCapabilityProfile(this.options.enhancementCapabilities),
          effectiveProfile: null,
          preparationFailureStage: null,
          featureVerdicts: null,
        },
      };
    }

    const officialDiagnosticClient = selectOfficialDiagnosticClient({
      paths: this.options.paths,
      profile: this.options.diagnosticProfile,
    });
    if (officialDiagnosticClient) {
      return {
        ...officialDiagnosticClient,
        enhancementVerification: {
          requestedProfile: enhancementCapabilityProfile(this.options.enhancementCapabilities),
          effectiveProfile: null,
          preparationFailureStage: null,
          featureVerdicts: null,
        },
      };
    }

    const requestedLaunch = {
      requestedProfile: enhancementCapabilityProfile(this.options.enhancementCapabilities) ?? "none",
      cartography: this.options.cartographySpike === true,
    };
    // Nothing in obtaining a verdict may fail activation: any error is a
    // failed check, and the launch plays the official module.
    let obtained: ClientVerdictOutcome | null;
    try {
      const jsSha256 = await sha256File(officialJs);
      obtained = await obtainClientVerdict({
        recordPath: this.options.paths.clientVerdict,
        appVersion: this.options.hostVersion,
        installKey: this.options.clientVerdictKey,
        wasmPath: officialWasm,
        wasmSha256: officialSha256,
        jsSha256,
        launch: requestedLaunch,
        releaseLaunches: RELEASE_LAUNCHES,
        runPass: runVerifierPass,
        slot: this.verifierPasses,
      });
    } catch {
      obtained = null;
    }
    if (obtained?.source === "pass") {
      void obtained.stored.then((stored) => {
        logEvent({ k: "wasm.clientVerdictStored", stored: stored === "stored" });
      });
    }
    const { paths } = this.options;
    const roots = launchCacheRoots(paths, requestedLaunch.cartography ? "tools" : "core");
    // Whether the verifier proved the Cartography stage for the module it was asked about: a
    // stage it proved but Main could not prepare is a preparation failure, not a game update.
    let cartographyProved = false;
    const prepareWith = (verdict: ClientVerdict | null) => {
      const lookup = <Build>(find: ((inputSha256: string) => Build | null) | undefined) =>
        async ({ inputSha256 }: { inputSha256: string }): Promise<Build | null> =>
          find?.(inputSha256) ?? null;
      const proveCartography = lookup(verdict?.cartography);
      cartographyProved = false;
      const local = verdict?.verification ?? null;
      return prepareClientModule({
        officialWasmPath: officialWasm,
        officialSha256,
        certification: local
          ? certificationFromLocalVerification(local)
          : { templateSaveBuild: null, enhancementBuild: null },
        enhancementCapabilities: this.options.enhancementCapabilities,
        compatibilityCacheRoot: paths.compatibility,
        enhancementCacheRoot: roots.enhancements,
        friendObserver: {
          cacheRoot: roots.friendObserver,
          verifyLocally: lookup(verdict?.friendObserver),
        },
        ...(this.options.cartographySpike
          ? {
              cartographySpike: {
                cacheRoot: paths.cartographySpike,
                verifyLocally: async (input) => {
                  const build = await proveCartography(input);
                  cartographyProved = build !== null;
                  return build;
                },
              },
            }
          : {}),
        nativeDoubleClickCacheRoot: roots.nativeDoubleClick,
        soundDecodeRepair: {
          cacheRoot: roots.soundDecodeRepair,
          verifyLocally: lookup(verdict?.soundDecodeRepair),
        },
      }, lookup(verdict?.nativeDoubleClick));
    };
    let verdict: ClientVerdict | null = obtained?.verdict ?? null;
    let prepared = await prepareWith(verdict);
    if (verdict?.guardFailed()) {
      // A guard threw on malformed verifier output: serve the official module.
      // A record that produced it is dropped, so the next start proves again.
      if (obtained?.source === "record") {
        await discardClientVerdictRecord(paths.clientVerdict).catch(() => undefined);
      }
      verdict = null;
      prepared = await prepareWith(null);
    }
    const local = verdict?.verification ?? null;
    logEvent({
      k: "wasm.clientVerdict",
      build: clientBuildId(asDigest(officialSha256)),
      source: obtained?.source ?? "error",
      outcome: verdict ? "accepted" : "check-failed",
      passMs: obtained?.passMs ?? null,
      failedStages: verdict ? failedStagesField(verdict.failedStages) : null,
    });
    if (local) recordFeatureVerdicts(local.featureVerdicts);
    const preparationFailed = prepared.failure?.stage === "enhancement";
    const supported = prepared.enhancementBuild
      ? supportedEnhancementCapabilities(prepared.enhancementBuild)
      : NO_ENHANCEMENT_CAPABILITIES;
    const requested = prepared.requestedCapabilities;
    const effective = prepared.effectiveCapabilities;
    const servedCompatibility: ClientCompatibility = {
      clientSha256: officialSha256,
      features: {
        gameFileSaving: prepared.gameFileSaving,
        nativeDoubleClick: prepared.nativeDoubleClick
          ? { status: "available" }
          : {
              status: "unavailable",
              reason: prepared.failure?.stage === "native-double-click"
                ? "preparation-failed"
                : "game-update",
            },
        cartography: prepared.cartography.status === "active"
          ? { status: "available" }
          : prepared.cartography.status === "disabled"
            ? { status: "off" }
            : { status: "unavailable", reason: cartographyProved ? "preparation-failed" : "game-update" },
        ...capabilityRecord((capability) => optionalFeatureStatus(
          requested[capability],
          effective[capability],
          supported[capability],
          preparationFailed,
        )),
      },
    };
    gauge("wasm.templateSaveCompatible", prepared.gameFileSaving.status === "available");
    const cartographyPrepared = prepared.cartography.status === "active";
    gauge("wasm.cartographyPrepared", cartographyPrepared);
    for (const capability of ENHANCEMENT_CAPABILITY_FIELDS) {
      gauge(
        `enhancement.effective${capability[0]!.toUpperCase()}${capability.slice(1)}`,
        effective[capability],
      );
    }

    if (prepared.failure?.stage === "template-save") {
      logEvent({ k: "wasm.templateSavePrepareFailed",
        code: errorCode(prepared.failure.error),
      });
    } else {
      logEvent({
        k: prepared.gameFileSaving.status === "unavailable"
          ? "wasm.templateSaveUnsupported"
          : "wasm.templateSavePrepared",
      });
    }

    if (prepared.failure?.stage === "enhancement") {
      logEvent({ k: "enhancement.prepareFailed",
        code: errorCode(prepared.failure.error),
      });
    }
    if (prepared.failure?.stage === "native-double-click") {
      logEvent({ k: "wasm.nativeDoubleClickPrepareFailed",
        code: errorCode(prepared.failure.error),
      });
    }
    gauge("wasm.soundDecodeRepair", prepared.soundDecodeRepair);
    if (prepared.failure?.stage === "sound-decode-repair") {
      logEvent({ k: "wasm.soundDecodeRepairPrepareFailed",
        code: errorCode(prepared.failure.error),
      });
    }
    if (prepared.cartography.status === "unavailable") {
      logEvent({
        k: "wasm.cartographyPrepareFailed",
        code: errorCode(prepared.cartography.error),
      });
    } else if (prepared.cartography.status === "active") {
      logEvent({ k: "wasm.cartographyPrepared" });
    }
    if (prepared.enhancementBuild) {
      logEvent({ k: "enhancement.clientPrepared",
        buildId: prepared.enhancementBuild.buildId,
        transformAbi: ENHANCEMENT_TRANSFORM_ABI,
      });
    } else if (
      enhancementCapabilitiesRequested(this.options.enhancementCapabilities)
      && !enhancementCapabilitiesRequested(prepared.effectiveCapabilities)
    ) {
      logEvent({ k: "enhancement.uncertifiedClientBlocked" });
    }
    gauge("enhancement.supportedBuild", prepared.enhancementBuild !== null);
    const compatibility = servedReasons(
      servedCompatibility,
      verdict ? verdict.failedStages : null,
      // Main served another Enhancement candidate than the pass proved its
      // later stages on: their misses are Main's, not the build's. When both
      // fell back the same way, a refusal stays a refusal.
      verdict !== null
        && enhancementCandidateProfile(prepared.effectiveCapabilities) !== verdict.enhancementCandidate,
    );
    return {
      wasmPath: prepared.wasmPath,
      jsPath: officialJs,
      compatibility,
      transforms: {
        templateSave: prepared.gameFileSaving.status === "available",
        cartography: cartographyPrepared,
        nativeDoubleClick: prepared.nativeDoubleClick,
        soundDecodeRepair: prepared.soundDecodeRepair,
      },
      enhancementVerification: {
        requestedProfile: enhancementCapabilityProfile(requested),
        effectiveProfile: enhancementCapabilityProfile(effective),
        preparationFailureStage: prepared.failure?.stage
          ?? (local?.status === "template-refused" ? "template-save"
            : local?.status === "enhancement-refused" ? "enhancement" : null),
        featureVerdicts: runtimeFeatureVerdicts(local?.featureVerdicts ?? null),
      },
    };
  }

  private async recordResidency(store: ChunkStore): Promise<void> {
    const residentIndices = await store.residentIndices();
    const residentBytes = residentIndices.reduce(
      (total, index) => total + store.chunkByteLength(index),
      0,
    );
    gauge("cache.residentChunks", residentIndices.length);
    gauge("cache.residentBytes", residentBytes);
    gauge("cache.totalChunks", store.hashes.length);
    gauge("cache.totalBytes", store.size);
    if (!this.initialResidencyRecorded) {
      gauge("cache.initialResidentChunks", residentIndices.length);
      gauge("cache.initialResidentBytes", residentBytes);
      this.initialResidencyRecorded = true;
    }
  }

  private async activateStore(
    store: ChunkStore,
    clientFingerprint: string,
    servedBecause: NoticeCode | null,
  ): Promise<ActiveClient> {
    this.initialResidencyRecorded = false;
    const [enhancement, candidateFingerprint] = await Promise.all([
      this.selectClientWasm(),
      pendingCandidateFingerprint(this.options.paths.artifacts, clientFingerprint),
      this.recordResidency(store),
    ]);
    const previous = this.activeSlot.current;
    // Renderer installation failures belong to one served generation. A retry
    // or game update prepares a fresh session and must get a fresh attempt.
    const active: ActiveClient = this.activeSlot.publish({
      artifactsDir: this.options.paths.artifacts,
      clientFingerprint,
      servedBecause,
      store,
      wasmPath: enhancement.wasmPath,
      jsPath: enhancement.jsPath,
      compatibility: enhancement.compatibility,
      transforms: enhancement.transforms,
      enhancementVerification: enhancement.enhancementVerification,
    });
    this.candidateHealthToken = candidateFingerprint
      ? Object.freeze({
          generation: active.generation,
          fingerprint: candidateFingerprint,
        })
      : null;
    if (previous && previous.store !== store) {
      previous.store.stop();
    }
    return active;
  }

  private async activateManifest(
    manifest: Manifest,
    clientFingerprint: string,
  ): Promise<ActiveClient> {
    const entry = manifest.entry(SNAPSHOT);
    if (!entry) throw new Error("client manifest has no snapshot");
    return this.activateStore(
      this.createStore(
        entry.size,
        manifest.chunkSize,
        entry.chunkHashes,
        manifest.compression,
      ),
      clientFingerprint,
      null,
    );
  }

  private async activatePublishedClient(servedBecause: NoticeCode): Promise<ActiveClient> {
    const value = await migrateLegacyPublishedClientManifest(
      this.options.paths.artifacts,
    );
    // Both failures are shown to a user, so both carry a code: the renderer
    // has a sentence for each, and "unknown" would have collapsed them into
    // the generic one.
    if (!value) throw new NotReadyError("no published client is available");
    if (!value.clientFingerprint) {
      throw new AppError("bad_manifest", "published client has no generation fingerprint");
    }
    if (
      (await verifyPublishedClientArtifacts(
        this.options.paths.artifacts,
        value,
      )) !== true
    ) {
      throw new AppError(
        "artifact_unverified",
        "last published client failed integrity verification",
      );
    }
    return this.activateStore(
      this.createStore(
        value.size,
        value.chunkSize,
        value.chunkHashes,
        value.compressionMode,
      ),
      value.clientFingerprint,
      servedBecause,
    );
  }

  private async pruneChunkCache(): Promise<void> {
    try {
      const removed = await pruneUnreferencedChunks({
        chunksDir: this.options.paths.chunks,
        currentManifest: clientManifestPath(this.options.paths.artifacts),
        previousManifest: clientManifestPath(
          this.options.paths.previousArtifacts,
        ),
      });
      if (removed.files > 0) {
        logEvent({ k: "cache.staleChunksRemoved",
          files: removed.files,
          bytes: removed.bytes,
        });
      }
    } catch (error) {
      logEvent({
        k: "cache.staleChunkCleanupSkipped",
        code: errorCode(error),
      });
    }
  }

  private publishReadyProgress(
    active: ActiveClient,
    label: string,
    fullDownload?: FullDownloadState,
  ): void {
    if (this.activeSlot.current?.generation !== active.generation) {
      throw new NotReadyError("ready progress requires the active client generation");
    }
    this.commitProgress({
      ...INITIAL_PROGRESS,
      phase: "ready",
      label,
      ...(fullDownload ? { fullDownload } : {}),
    });
  }

  private clientReady(active: ActiveClient): void {
    this.publishReadyProgress(active, "Starting Guild Wars");
    void this.downloadAll();
  }

  private async activatePublishedAndReady(servedBecause: NoticeCode): Promise<void> {
    const active = await this.activatePublishedClient(servedBecause);
    await this.pruneChunkCache();
    this.clientReady(active);
  }

  private async runUpdate(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    // The lock may have queued this operation behind recovery that activated a
    // client after requestUpdate's first check. Never rename the artifact alias
    // once any published generation can be serving from it.
    if (this.activeSlot.current) return;
    if (this.options.cachedOnly) {
      try {
        await this.activatePublishedAndReady("cached-live-probe");
        gauge("update.usingCachedClient", true);
      } catch (error) {
        this.publishProgress({ phase: "error", errorCode: errorCode(error) });
      }
      return;
    }

    const patchClient = new PatchClient({
      artifactsDir: this.options.paths.artifacts,
      chunksDir: this.options.paths.chunks,
      fetch: this.patchFetch,
      onProgress: (progress) => this.publishProgress(progress),
    });
    const updateSpan = startClientUpdateSpan();
    try {
      const installedCandidate = await readClientCandidate(
        this.options.paths.artifacts,
      );
      // A malformed marker cannot identify the candidate it protects. Prefer
      // the complete verified rollback generation. A valid pending marker is
      // deliberately preserved: closing the app is not evidence of failure.
      if (installedCandidate.status === "invalid") {
        const rollback = await restoreInvalidClientCandidate({
          artifacts: this.options.paths.artifacts,
          rejectedPath: this.options.paths.rejectedClient,
          hostVersion: this.options.hostVersion,
        });
        if (rollback) {
          logEvent({
            k: "client.candidateRolledBack",
            fingerprint: diagnosticDigest(rollback.fingerprint),
          });
        }
      }
      try {
        const migrated = await migrateLegacyPublishedClientManifest(
          this.options.paths.artifacts,
        );
        if (migrated) {
          logEvent({
            k: "client.integrityMetadataReady",
            fingerprint: diagnosticDigest(migrated.clientFingerprint),
          });
        }
      } catch (error) {
        logEvent({
          k: "client.integrityMigrationSkipped",
          code: errorCode(error),
        });
      }
      const blockedFingerprint = await readRejectedClient(
        this.options.paths.rejectedClient,
        this.options.hostVersion,
      );
      const result = await patchClient.update({ blockedFingerprint, signal });
      signal.throwIfAborted();
      if (result.blocked) {
        await this.activatePublishedAndReady("rejected-candidate-fallback");
        gauge("update.usingCachedClient", true);
        updateSpan.end({
          status: "rejectedCandidateSkipped",
          code: null,
          fingerprint: diagnosticDigest(result.fingerprint),
        });
        return;
      }
      const active = await this.activateManifest(
        result.manifest,
        result.fingerprint,
      );
      await this.pruneChunkCache();
      this.clientReady(active);
      updateSpan.end({
        status: this.candidateHealthToken ? "candidate" : "ready",
        code: null,
        fingerprint: diagnosticDigest(result.fingerprint),
      });
    } catch (error) {
      // Identify the failure by code, so comparing sessions does not depend on
      // matching English prose — and so no prose reaches the export.
      if (signal.aborted) {
        updateSpan.end({
          status: "cancelled",
          code: null,
          fingerprint: null,
        });
        return;
      }
      const code = errorCode(error);
      try {
        // An offline machine is not a failed update: the fallback is the app
        // working as designed, and the notice should say so.
        await this.activatePublishedAndReady(
          code === "net_offline"
            ? "offline-using-cached-client"
            : "update-failed-previous-restored",
        );
        logEvent({ k: "patch.updateFallback", code });
        gauge("update.usingCachedClient", true);
        updateSpan.end({
          status: "cachedFallback",
          code,
          fingerprint: null,
        });
        return;
      } catch (fallbackError) {
        logEvent({
          k: "patch.updateFailed",
          code,
          fallbackCode: errorCode(fallbackError),
        });
      }
      updateSpan.end({ status: "error", code, fingerprint: null });
      this.publishProgress({ phase: "error", errorCode: code });
    }
  }

  requestUpdate(): Promise<void> {
    // Once a generation is active its artifact paths may be in use by the
    // protocol handler. A patch publication renames those paths, so only the
    // initial no-client boot is allowed to run PatchClient.
    if (this.activeSlot.current) return Promise.resolve();
    if (this.gameUpdate) return this.gameUpdate;
    this.publishProgress({
      ...INITIAL_PROGRESS,
      phase: "starting",
      label: "Checking the game client",
    });
    const controller = new AbortController();
    this.gameUpdateAbort = controller;
    const operation = this.generationLock
      .run(() => this.runUpdate(controller.signal))
      .finally(() => {
        if (this.gameUpdate === operation) {
          this.gameUpdate = null;
          this.gameUpdateAbort = null;
        }
      });
    this.gameUpdate = operation;
    return operation;
  }

  async retryClient(relaunch: () => void): Promise<void> {
    // Retry is an explicit player decision. Clear only the small rejection
    // record; verified chunks, the rollback generation and user data remain.
    await clearRejectedClient(this.options.paths.rejectedClient);
    if (!this.activeSlot.current) return this.requestUpdate();
    this.publishProgress({
      ...INITIAL_PROGRESS,
      phase: "starting",
      label: "Restarting the game client",
    });
    try {
      relaunch();
    } catch (error) {
      this.publishProgress({ phase: "error", errorCode: errorCode(error) });
    }
  }

  /**
   * Resolves with the outcome; it does not reject. A rejection crosses IPC as
   * Electron's flattened message, so a rejected promise could only have
   * carried prose — which is how the sentence for a failed download came to be
   * written in the main process at all.
   */
  downloadAll(): Promise<FullDownloadOutcome> {
    const active = this.activeSlot.current;
    // A download still draining a store that a generation swap stopped is not
    // this generation's download: the new store gets its own.
    if (this.fullDownload && this.fullDownload.store === active?.store) {
      return this.fullDownload.promise;
    }
    if (!active) {
      return Promise.resolve({ status: "failed", errorCode: "not_ready" });
    }
    active.store.resume();
    logEvent({ k: "fullDownload.started" });
    this.publishProgress({
      ...INITIAL_PROGRESS,
      phase: "image",
      label: "Checking game files",
      fullDownload: { status: "running" },
    });
    let lastProgressLogAt = 0;
    let downloadStarted = false;
    const promise = active.store
      .downloadAll({
        onDownloadStart: ({ received, total }) => {
          downloadStarted = true;
          if (this.activeSlot.current?.generation !== active.generation) return;
          this.publishProgress({
            phase: "image",
            label: "Downloading full game",
            received,
            total,
            bytesPerSecond: 0,
            secondsRemaining: null,
            fullDownload: { status: "running" },
          });
        },
        onProgress: (value) => {
          if (this.activeSlot.current?.generation !== active.generation) return;
          this.publishProgress({
            phase: "image",
            label: downloadStarted ? "Downloading full game" : "Checking game files",
            received: value.received,
            total: value.total,
            bytesPerSecond: value.bytesPerSecond,
            secondsRemaining: value.secondsRemaining,
            fullDownload: { status: "running" },
          });
          const now = Date.now();
          if (now - lastProgressLogAt >= 5_000) {
            lastProgressLogAt = now;
            logEvent({ k: "fullDownload.progress",
              received: value.received,
              total: value.total,
              bytesPerSecond: value.bytesPerSecond,
              secondsRemaining: value.secondsRemaining,
            });
          }
        },
      })
      .then(async (complete): Promise<FullDownloadOutcome> => {
        if (this.activeSlot.current?.generation === active.generation) {
          await this.recordResidency(active.store);
        }
        logEvent({
          k: complete ? "fullDownload.completed" : "fullDownload.stopped",
        });
        if (this.activeSlot.current?.generation === active.generation) {
          const label = !complete
            ? "Download stopped"
            : downloadStarted
              ? "Full game downloaded"
              : "Game files verified";
          this.publishReadyProgress(
            active,
            label,
            { status: complete ? "complete" : "paused" },
          );
        }
        return { status: complete ? "complete" : "stopped" };
      })
      .catch((error): FullDownloadOutcome => {
        const code = errorCode(error);
        logEvent({ k: "fullDownload.failed", code });
        if (this.activeSlot.current?.generation === active.generation) {
          this.publishReadyProgress(
            active,
            "Download paused",
            { status: "failed", errorCode: code },
          );
        }
        return { status: "failed", errorCode: code };
      })
      .finally(() => {
        if (this.fullDownload?.promise === promise) this.fullDownload = null;
      });
    this.fullDownload = { store: active.store, promise };
    return promise;
  }

  async stopDownload(): Promise<void> {
    const download = this.fullDownload;
    if (!download) return;
    logEvent({ k: "fullDownload.stopRequested" });
    if (this.progressValue.phase === "image") {
      this.commitProgress({
        ...this.progressValue,
        fullDownload: { status: "stopping" },
      });
    }
    download.store.stop();
    await download.promise;
  }

  confirmCandidateHealthy(token: ClientHealthToken): Promise<void> {
    return this.generationLock.run(async () => {
      const expected = this.candidateHealthToken;
      if (
        !expected ||
        token.generation !== expected.generation ||
        token.fingerprint !== expected.fingerprint ||
        this.activeSlot.current?.generation !== expected.generation
      ) {
        return;
      }
      const fingerprint = await confirmClientCandidate({
        artifacts: this.options.paths.artifacts,
        rejectedPath: this.options.paths.rejectedClient,
        expectedFingerprint: expected.fingerprint,
      });
      if (this.candidateHealthToken === expected) {
        this.candidateHealthToken = null;
      }
      if (fingerprint) {
        await this.pruneChunkCache();
        logEvent({
          k: "client.candidatePromoted",
          fingerprint: diagnosticDigest(fingerprint),
        });
      }
    });
  }

  /**
   * A crashed game window while a candidate client is served is evidence against that client:
   * reject it and serve the verified previous one. Without a candidate there is nothing to undo.
   * A window exists only after a client is active, so no update can be running here.
   */
  recoverRendererCrash(): Promise<void> {
    return this.generationLock.run(async () => {
      const rollback = await rejectClientCandidate({
        artifacts: this.options.paths.artifacts,
        rejectedPath: this.options.paths.rejectedClient,
        hostVersion: this.options.hostVersion,
      });
      if (!rollback) return;
      await this.activatePublishedAndReady("rejected-candidate-fallback");
      logEvent({
        k: "client.candidateRolledBackAfterRendererCrash",
        fingerprint: diagnosticDigest(rollback.fingerprint),
      });
    });
  }

  async shutdown(): Promise<void> {
    const update = this.gameUpdate;
    this.gameUpdateAbort?.abort(
      new Error("game client update interrupted for application shutdown"),
    );
    await update?.catch(() => undefined);
    const active = this.activeSlot.current;
    active?.store.stop();
  }
}

function recordFeatureVerdicts(verdicts: LocalFeatureVerdicts | null): void {
  if (!verdicts) return;
  for (const feature of ENHANCEMENT_CAPABILITY_FIELDS) {
    const verdict = verdicts[feature];
    logEvent({
      k: "enhancement.featureVerdict",
      feature,
      status: verdict.status === "not-requested" ? "off" : verdict.status,
      invariant: "invariant" in verdict
        ? verdict.invariant as AnyLocalFeatureInvariant
        : null,
      candidates: verdict.status === "ambiguous" ? verdict.candidates : null,
    });
  }
}
