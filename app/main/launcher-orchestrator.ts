/**
 * Builds the launcher's revisioned read model and decides when the accounts
 * owner's launch queue may drain. The queue itself, its order, the Play rule
 * and every profile's launch state live in `core/profile-runtime.ts`, owned by
 * MultipleAccountsController; this module only projects them and never moves
 * launch decisions into the renderer. It also owns the launcher's multi-step
 * writes (create, update and reset), so the IPC handlers only confirm and call.
 */
import type { AppUpdateState, DownloadProgress, NoticeCode } from "../shared/contracts.js";
import type { AccountsState } from "../shared/accounts-contracts.js";
import type { AppSettings } from "../shared/settings/index.js";
import {
  launcherSettings,
  launcherToolSettings,
  type LauncherPreferencesPatch,
  type LauncherSnapshot,
} from "../shared/launcher-contracts.js";
import type { FeatureFacts } from "../shared/feature-resolve.js";
import type { LauncherProfileCreateInput, LauncherProfileUpdate } from "../shared/launcher-contracts.js";
import type { ProfileId } from "../shared/multiple-accounts.js";
import type { TexturePackSnapshot } from "../shared/texture-packs.js";
import type { LauncherStateStore } from "./core/launcher-state.js";
import { resolveShortcuts } from "../shared/keyboard-shortcuts.js";

interface LauncherAccountsOwner {
  state(): AccountsState;
  validateOpenable(ids: readonly ProfileId[]): void;
  /** Queues the profiles Play should open and returns them. */
  queue(ids: readonly ProfileId[]): readonly ProfileId[];
  releaseQueued(ids: readonly ProfileId[]): void;
  releaseAllQueued(): void;
  /** Resolves once none of `ids` waits; rejects only with a failure of one of them. */
  drain(ids: readonly ProfileId[]): Promise<void>;
  readonly draining: boolean;
  show(id: ProfileId): boolean;
  create(request: { readonly name: string }): Promise<ProfileId>;
  rename(id: ProfileId, name: string): Promise<unknown>;
}

export interface LauncherOrchestratorOptions {
  readonly accounts: LauncherAccountsOwner;
  readonly state: LauncherStateStore;
  /** The served client, or null before one is ready. */
  readonly activeClient: () => Readonly<{ servedBecause: NoticeCode | null }> | null;
  readonly getProgress: () => DownloadProgress;
  readonly getAppUpdate: () => AppUpdateState;
  readonly getSettings: () => AppSettings;
  readonly getNews: (preferences: LauncherSnapshot["preferences"]) => LauncherSnapshot["news"];
  readonly toolsLoaded: () => boolean;
  /** Main's facts for the Feature decision, for these settings (app/main/feature-decision.ts). */
  readonly featureFacts: (settings: AppSettings) => FeatureFacts;
  /** Resets the app settings (Tools and Core, or Core alone when Tools did not load). */
  readonly resetSettings: () => Promise<unknown>;
  readonly selectTexturePack: (id: string | null) => Promise<unknown>;
  readonly getTexturePacks?: () => TexturePackSnapshot;
  /** Unpackaged Electron tests only: lets renderer-focused suites bypass client preparation. */
  readonly allowUnreadyLaunch?: boolean;
  readonly publish: (snapshot: LauncherSnapshot) => void;
}

export class LauncherOrchestrator {
  private readonly options: LauncherOrchestratorOptions;
  private revision = 0;

  constructor(options: LauncherOrchestratorOptions) {
    this.options = options;
  }

  snapshot(): LauncherSnapshot {
    const document = this.options.state.get();
    const accounts = this.options.accounts.state();
    const knownIds = new Set(accounts.profiles.filter((profile) => !profile.archived).map((profile) => profile.id));
    const selected = document.selectedProfileIds.filter((id) => knownIds.has(id));
    const selectedProfileIds = selected.length > 0
      ? selected
      : accounts.profiles.filter((profile) => !profile.archived).slice(0, 1).map((profile) => profile.id);
    const progress = this.options.getProgress();
    const readiness = this.readiness(progress);
    const settings = this.options.getSettings();
    return {
      revision: this.revision,
      experience: {
        installationKind: document.installationKind,
        setup: document.setupVersion > 0 ? "complete" : "pending",
        showMigrationNotice:
          document.installationKind !== "fresh" && !document.migrationNoticeDismissed,
        preferencesReset: document.preferencesResetPending,
      },
      readiness,
      appUpdate: this.options.getAppUpdate(),
      tools: {
        configured: settings.gwonmacTools,
        loaded: this.options.toolsLoaded(),
        restartRequired: settings.gwonmacTools !== this.options.toolsLoaded(),
        features: launcherToolSettings(settings),
      },
      features: this.options.featureFacts(settings),
      settings: launcherSettings(settings),
      shortcuts: resolveShortcuts(settings.shortcutOverrides),
      texturePacks: this.options.getTexturePacks?.() ?? {
        selectedPackId: null,
        packs: [],
      },
      profiles: accounts.profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        archived: profile.archived,
        state: profile.state,
        appearance: this.options.state.appearance(profile.id),
        ...(profile.launchIssue ? { failure: profile.launchIssue } : {}),
      })),
      selectedProfileIds,
      preferences: document.preferences,
      news: this.options.getNews(document.preferences),
    };
  }

  publish(): LauncherSnapshot {
    this.revision += 1;
    const snapshot = this.snapshot();
    this.options.publish(snapshot);
    return snapshot;
  }

  async setSelection(ids: readonly ProfileId[]): Promise<void> {
    this.options.accounts.validateOpenable(ids);
    await this.options.state.setSelection(ids);
    this.publish();
  }

  async play(ids: readonly ProfileId[]): Promise<void> {
    this.options.accounts.validateOpenable(ids);
    const playable = this.options.activeClient() !== null || this.options.allowUnreadyLaunch === true;
    if (!playable && this.options.getProgress().phase === "error") {
      // Repair is one global launcher state, not a profile launch failure.
      // Keep the command idempotent so a stale renderer action cannot turn
      // that already-presented state into an unhandled IPC rejection.
      this.publish();
      return;
    }
    // Launch intent is independent of the remembered batch selection.
    const active = new Set(
      this.options.accounts.state().profiles
        .filter((profile) => !profile.archived)
        .map((profile) => profile.id),
    );
    const queued = this.options.accounts.queue(ids.filter((id) => active.has(id)));
    // Without a playable client the queue waits until clientChanged drains it.
    if (playable && queued.length > 0) await this.options.accounts.drain(queued);
    this.publish();
  }

  async show(id: ProfileId): Promise<void> {
    if (!this.options.accounts.show(id)) throw new Error("This account is not open");
    this.publish();
  }

  cancel(ids: readonly ProfileId[]): void {
    this.options.accounts.validateOpenable(ids);
    this.options.accounts.releaseQueued(ids);
    this.publish();
  }

  clientChanged(): void {
    const waiting = this.options.accounts.state().profiles
      .filter((profile) => profile.state === "queued")
      .map((profile) => profile.id);
    if (this.options.activeClient()) {
      // A running drain already takes every waiting profile.
      if (waiting.length > 0 && !this.options.accounts.draining) {
        // Per-profile failures are already on each row; the launcher shows them.
        void this.options.accounts.drain(waiting).catch(() => undefined).finally(() => this.publish());
      }
      this.publish();
      return;
    }
    if (this.options.getProgress().phase === "error" && waiting.length > 0) {
      this.options.accounts.releaseAllQueued();
      this.publish();
    }
  }

  async dismissMigrationNotice(): Promise<void> {
    await this.options.state.dismissMigrationNotice();
    this.publish();
  }

  async dismissPreferencesReset(): Promise<void> {
    await this.options.state.dismissPreferencesReset();
    this.publish();
  }

  async completeSetup(): Promise<void> {
    await this.options.state.completeSetup();
    this.publish();
  }

  async updateAppearance(profileId: ProfileId, appearance: LauncherSnapshot["profiles"][number]["appearance"]): Promise<void> {
    this.options.accounts.validateOpenable([profileId]);
    await this.options.state.updateAppearance(profileId, appearance);
    this.publish();
  }

  /** Creates the profile and gives it its look; returns the new id. */
  async createProfile({ name, appearance }: LauncherProfileCreateInput): Promise<ProfileId> {
    const id = await this.options.accounts.create({ name });
    if (appearance) await this.updateAppearance(id, appearance);
    return id;
  }

  /**
   * Renames and restyles one profile as a unit: if the look cannot be saved,
   * the name goes back, so the player never sees half of what they asked for.
   */
  async updateProfile({ id, name, icon, color }: LauncherProfileUpdate): Promise<void> {
    const previousName = this.options.accounts.state().profiles.find((profile) => profile.id === id)?.name;
    await this.options.accounts.rename(id, name);
    try {
      await this.updateAppearance(id, { icon, color });
    } catch (error) {
      if (previousName !== undefined) await this.options.accounts.rename(id, previousName).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Resets settings, the launcher's presentation and the texture pack choice.
   * They live in three stores that cannot share one transaction, so every step
   * runs even when an earlier one fails, the snapshot is always republished,
   * and the first failure is rethrown. The reset is idempotent: running it
   * again finishes whatever a failure left.
   */
  async resetSettings(): Promise<void> {
    const steps = [
      () => this.options.resetSettings(),
      () => this.options.state.resetPresentation(),
      () => this.options.selectTexturePack(null),
    ];
    const failures: unknown[] = [];
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    this.publish();
    if (failures.length > 0) throw failures[0];
  }

  async updatePreferences(patch: LauncherPreferencesPatch): Promise<void> {
    await this.options.state.updatePreferences(patch);
    this.publish();
  }

  private readiness(progress: DownloadProgress): LauncherSnapshot["readiness"] {
    const active = this.options.activeClient();
    if (active) {
      return {
        state: "playable",
        backgroundDownload: progress.phase === "error"
          ? null
          : progress.fullDownload?.status === "running"
            ? {
                ...progress.fullDownload,
                received: progress.received,
                total: progress.total,
                bytesPerSecond: progress.bytesPerSecond,
                secondsRemaining: progress.secondsRemaining,
              }
            : progress.fullDownload ?? null,
        notice: active.servedBecause,
      };
    }
    if (progress.phase === "error") return { state: "repair-required", reason: progress.errorCode };
    return { state: "preparing", progress };
  }
}
