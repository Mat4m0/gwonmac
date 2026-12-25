/**
 * The Electron owner for the unified profile workspace. It keeps profile
 * resources, launch sequencing, persistence, and destructive cleanup out of
 * the application composition root.
 */
import { dialog, session, type BrowserWindow } from "electron";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type {
  AccountProfileCreateRequest,
  AccountTemplateLibrary,
  AccountsState,
} from "../shared/accounts-contracts.js";
import type { TemplateExportEntry } from "../shared/template-contracts.js";
import {
  LEGACY_PRIMARY_PROFILE_ID,
  profileNameKey,
  parseProfileName,
  parseMultiWorkspace,
  type AccountWorkspace,
  type MultiWorkspace,
  type ProfileId,
} from "../shared/multiple-accounts.js";
import type { ClientRuntime } from "../client/client-runtime.js";
import { errorCode } from "../shared/errors.js";
import {
  AccountTemplateSessions,
  loadAccountTemplateLibrary,
  saveAccountTemplateLibrary,
} from "./core/account-template-library.js";
import {
  AmbiguousAccountCreationError,
  createAccountProfile,
} from "./core/account-profile-creation.js";
import { CredentialsStore } from "./core/credentials.js";
import {
  archiveMultiProfile,
  beginArchivedProfileDeletion,
  removeArchivedMultiProfile,
  restoreMultiProfile,
  saveMultiWorkspace,
} from "./core/multiple-accounts.js";
import { Mutex } from "./core/mutex.js";
import type { NativeKeychain } from "./core/native-keychain.js";
import { resolveProfileStorage } from "./core/profile-storage.js";
import {
  drainLaunchQueue,
  LaunchDrain,
  launchIssueForStage,
  ProfileRuntimeStore,
  type ProfileRuntime,
  type QueuedLaunch,
} from "./core/profile-runtime.js";
import { SteamSessionStore } from "./core/steam-session.js";
import { forgetRendererDiagnosticsOwner } from "./diagnostics.js";
import type { GamePaths } from "./paths.js";
import {
  installGwProtocolHandlerForSession,
  type ProtocolDeps,
} from "./protocol.js";
import { applyPendingSessionStorageReset } from "./settings-actions.js";
import {
  createMainWindow,
  prepareWindowState,
  resetRendererRecovery,
  setOwnedWindowTitle,
  waitForGamePresentation,
  type WindowHost,
} from "./window.js";
import { windowRegistry } from "./window-registry.js";
import type { WindowCoordinator } from "./window-coordinator.js";

export interface MultipleAccountsControllerOptions {
  readonly workspace: AccountWorkspace;
  readonly paths: GamePaths;
  readonly keychain: NativeKeychain;
  readonly clientRuntime: ClientRuntime;
  readonly protocol: ProtocolDeps;
  readonly windowHost: WindowHost;
  readonly windows: WindowCoordinator<BrowserWindow>;
  readonly publishState: (state: AccountsState) => void;
  readonly texturePackGeneration: () => Promise<string | null>;
  readonly releaseTexturePackGeneration: (generation: string) => Promise<void>;
  /** Developer-only seam for synthetic clients in unsigned package tests. */
  readonly allowUnreadyLaunch?: boolean;
}

export class MultipleAccountsController {
  private readonly accountsLock = new Mutex();
  private readonly templatesLock = new Mutex();
  private readonly templateSessions = new AccountTemplateSessions<BrowserWindow>();
  private readonly unreadTemplates = new WeakSet<BrowserWindow>();
  private readonly credentialsStores = new Map<string, CredentialsStore>();
  private readonly steamSessionStores = new Map<string, SteamSessionStore>();
  private readonly profileProtocolSessions = new Set<ProfileId>();
  private readonly diagnosticOwnerIds = new Map<ProfileId, number>();
  private readonly profileRuntime = new ProfileRuntimeStore();
  private readonly launchDrain = new LaunchDrain(
    this.profileRuntime,
    () => this.drainQueue(),
  );
  private nextDiagnosticOwnerId = 2;
  private workspace: AccountWorkspace;

  private readonly options: MultipleAccountsControllerOptions;

  constructor(options: MultipleAccountsControllerOptions) {
    this.options = options;
    this.workspace = options.workspace;
  }

  private legacyName(): string {
    if (this.workspace.legacyPrimaryProfileName) return this.workspace.legacyPrimaryProfileName;
    const used = new Set(this.workspace.profiles.map((profile) => profileNameKey(profile.name)));
    for (const candidate of ["Main account", "Main account (legacy)"]) {
      if (!used.has(profileNameKey(candidate))) return candidate;
    }
    let suffix = 2;
    while (used.has(profileNameKey(`Main account (legacy ${suffix})`))) suffix += 1;
    return `Main account (legacy ${suffix})`;
  }

  private profileName(profileId: ProfileId): string {
    if (this.workspace.legacyPrimaryProfileId === profileId) return this.legacyName();
    const profile = this.workspace.profiles.find((candidate) => candidate.id === profileId);
    if (!profile || profile.archived) throw new Error("Unknown account profile");
    return profile.name;
  }

  private publish(): void {
    this.options.publishState(this.state());
  }

  private diagnosticOwnerFor(profileId: ProfileId): number {
    if (profileId === LEGACY_PRIMARY_PROFILE_ID) return 1;
    const existing = this.diagnosticOwnerIds.get(profileId);
    if (existing !== undefined) return existing;
    const created = this.nextDiagnosticOwnerId++;
    this.diagnosticOwnerIds.set(profileId, created);
    return created;
  }

  private forgetDiagnosticOwner(profileId: ProfileId): void {
    const ownerId = this.diagnosticOwnerIds.get(profileId);
    if (ownerId !== undefined) forgetRendererDiagnosticsOwner(ownerId);
    this.diagnosticOwnerIds.delete(profileId);
    this.profileProtocolSessions.delete(profileId);
  }

  credentialsStoreFor(win: BrowserWindow): CredentialsStore {
    return this.credentialsForProfile(windowRegistry.profileForGameWindow(win));
  }

  steamSessionStoreFor(win: BrowserWindow): SteamSessionStore {
    return this.steamForProfile(windowRegistry.profileForGameWindow(win));
  }

  buildLibraryPathFor(win: BrowserWindow): string {
    return resolveProfileStorage(
      this.workspace,
      windowRegistry.profileForGameWindow(win),
      this.options.paths,
    ).buildLibrary;
  }

  private runtimeForProfile(profileId: ProfileId): ProfileRuntime {
    const runtime = this.profileRuntime.get(profileId);
    if (runtime.state !== "running") return runtime;
    const win = windowRegistry.profileWindow(profileId);
    if (!win) return { state: "ready" };
    if (win.webContents.isDestroyed() || win.webContents.isCrashed()) {
      return { state: "failed", launchIssue: "renderer-crash" };
    }
    return runtime;
  }

  state(): AccountsState {
    const legacy = this.workspace.legacyPrimaryProfileId;
    return {
      profiles: [
        ...(legacy
          ? [{
              id: legacy,
              name: this.legacyName(),
              templates: "private" as const,
              builds: "private" as const,
              archived: false,
              ...this.runtimeForProfile(legacy),
            }]
          : []),
        ...this.workspace.profiles
        .filter((profile) => !this.workspace.deletingProfileIds.includes(profile.id))
        .map((profile) => {
        const runtime = this.runtimeForProfile(profile.id);
        return {
          id: profile.id,
          name: profile.name,
          templates: profile.templates,
          builds: profile.builds,
          archived: profile.archived,
          state: runtime.state,
          ...(runtime.launchIssue ? { launchIssue: runtime.launchIssue } : {}),
        };
      }),
      ],
    };
  }

  /** Finish deletion journals left by a quit, crash, or temporary I/O failure. */
  async resumePendingDeletions(): Promise<void> {
    for (const profileId of this.workspace.deletingProfileIds) {
      await this.cleanupProfile(profileId);
      const next = removeArchivedMultiProfile(this.workspace, profileId) as AccountWorkspace;
      await saveMultiWorkspace(this.options.paths.multiWorkspace, next);
      this.workspace = next;
      this.forgetDiagnosticOwner(profileId);
    }
    this.publish();
  }

  validateOpenable(profileIds: readonly ProfileId[]): void {
    if (profileIds.length === 0) throw new Error("Choose at least one account");
    const seen = new Set<ProfileId>();
    for (const profileId of profileIds) {
      if (seen.has(profileId)) throw new Error("An account can be selected only once");
      seen.add(profileId);
      resolveProfileStorage(this.workspace, profileId, this.options.paths);
      this.profileName(profileId);
    }
  }

  private refuseProfileRemovalWhileActive(
    profileId: ProfileId,
    action: "archiving" | "deleting" | "resetting",
  ): void {
    const state = this.profileRuntime.get(profileId).state;
    if (state === "queued") {
      throw new Error(`Cancel waiting before ${action} this account`);
    }
    if (state === "opening" || state === "checking") {
      throw new Error(`Wait for this account to finish opening before ${action} it`);
    }
    if (state === "running" || windowRegistry.profileWindow(profileId)) {
      throw new Error(`Close this account before ${action} it`);
    }
  }

  /**
   * Appends the profiles of one Play to the one ordered launch queue and
   * returns the ones it queued; `drain` opens them. A failed profile queues
   * even while its failed window is still registered, so Retry replaces
   * that window.
   */
  queue(profileIds: readonly ProfileId[]): readonly ProfileId[] {
    const queued = this.profileRuntime.queue(
      profileIds,
      (profileId) => this.runtimeForProfile(profileId),
      (profileId) => windowRegistry.profileWindow(profileId) !== null,
    );
    this.publish();
    return queued;
  }

  /** Cancel waiting: the drain never takes a released profile. */
  releaseQueued(profileIds: readonly ProfileId[]): void {
    this.profileRuntime.releaseQueued(profileIds);
    this.publish();
  }

  /** Returns every waiting profile to Ready, for a global client failure. */
  releaseAllQueued(): void {
    this.releaseQueued(this.profileRuntime.waiting());
  }

  /**
   * Opens the queue in order and resolves once none of `profileIds` waits.
   * One drain runs at a time: a call during a drain joins it, and the running
   * drain also opens profiles queued after it started. Rejects only with the
   * failure of one of `profileIds`.
   */
  drain(profileIds: readonly ProfileId[]): Promise<void> {
    return this.launchDrain.drain(profileIds);
  }

  /** Whether a drain is running; it takes every profile queued meanwhile. */
  get draining(): boolean {
    return this.launchDrain.running;
  }

  show(profileId: ProfileId): boolean {
    this.validateOpenable([profileId]);
    const win = windowRegistry.profileWindow(profileId);
    if (!win || this.runtimeForProfile(profileId).state !== "running") return false;
    this.options.windows.revealGame(win, { activateApp: true });
    this.options.windows.hideLauncher();
    return true;
  }

  private async drainQueue(): Promise<ReadonlyMap<ProfileId, unknown>> {
    if (
      !this.options.clientRuntime.active
      && !this.options.allowUnreadyLaunch
    ) {
      throw new Error("Guild Wars must be repaired before opening an account");
    }
    let canaryChecked = false;
    const { started, failures } = await drainLaunchQueue(
      this.profileRuntime,
      this.accountsLock,
      {
        open: (launch) => this.openProfile(launch),
        settle: async (profileId, result, releaseWaiting) => {
          if (!result.opened || canaryChecked) return;
          if (this.options.clientRuntime.healthToken) {
            this.profileRuntime.set(profileId, "checking");
            this.publish();
            try {
              await this.waitForCandidateCanary();
            } catch (error) {
              if (windowRegistry.profileWindow(profileId) === result.win
                && this.profileRuntime.get(profileId).state === "checking") {
                this.profileRuntime.set(
                  profileId,
                  "failed",
                  launchIssueForStage("validating"),
                );
              }
              // Nothing else opens on a client generation that did not confirm.
              releaseWaiting(error);
              throw error;
            }
          }
          if (windowRegistry.profileWindow(profileId) !== result.win
            || result.win.webContents.isDestroyed() || result.win.webContents.isCrashed()
            || ["failed", "opening"].includes(this.profileRuntime.get(profileId).state)) {
            throw new Error("The account window closed or stopped during startup");
          }
          this.profileRuntime.set(profileId, "running");
          canaryChecked = true;
        },
      },
    );
    if (failures.size > 0) {
      this.publish();
      this.options.windows.revealLauncher({ activateApp: true });
      return failures;
    }
    const firstWindow = started[0]?.win;
    if (firstWindow && !firstWindow.isDestroyed()) {
      this.options.windows.completeAsyncGameLaunch(firstWindow);
    }
    this.publish();
    return failures;
  }

  /** Creates the profile and returns its id; the new state is published to every listener. */
  create(request: AccountProfileCreateRequest): Promise<ProfileId> {
    return this.accountsLock.run(async () => {
      const workspace = this.activeWorkspace();
      const { paths } = this.options;
      let next: MultiWorkspace;
      try {
        next = await createAccountProfile(workspace, {
          name: request.name,
          templates: "private",
          builds: "private",
          copySingleBuilds: false,
          copySingleTemplates: false,
        }, paths);
      } catch (error) {
        // Ambiguous publication refuses all follow-up mutation until restart;
        // the caller receives the failure and this controller keeps its last
        // known snapshot instead of inventing a second durable truth.
        if (error instanceof AmbiguousAccountCreationError) this.publish();
        throw error;
      }
      this.workspace = next as AccountWorkspace;
      this.publish();
      return next.profiles.at(-1)!.id;
    });
  }

  rename(profileId: ProfileId, input: string): Promise<AccountsState> {
    return this.accountsLock.run(async () => {
      const workspace = this.activeWorkspace();
      const name = parseProfileName(input);
      if (this.profileName(profileId) === name) return this.state();
      if (this.state().profiles.some(profile => profile.id !== profileId && profileNameKey(profile.name) === profileNameKey(name))) {
        throw new Error("Another account already uses this name");
      }
      const next = parseMultiWorkspace(profileId === workspace.legacyPrimaryProfileId
        ? { ...workspace, legacyPrimaryProfileName: name }
        : { ...workspace, profiles: workspace.profiles.map(profile => profile.id === profileId ? { ...profile, name } : profile) });
      await saveMultiWorkspace(this.options.paths.multiWorkspace, next);
      this.workspace = { ...next, legacyPrimaryProfileId: this.workspace.legacyPrimaryProfileId };
      const win = windowRegistry.profileWindow(profileId);
      if (win) setOwnedWindowTitle(win, `Guild Wars Reforged — ${name}`);
      this.publish();
      return this.state();
    });
  }

  archive(profileId: ProfileId): Promise<AccountsState> {
    return this.accountsLock.run(async () => {
      const workspace = this.activeWorkspace();
      this.refuseProfileRemovalWhileActive(profileId, "archiving");
      const next = archiveMultiProfile(workspace, profileId);
      await saveMultiWorkspace(this.options.paths.multiWorkspace, next);
      this.workspace = next as AccountWorkspace;
      this.publish();
      return this.state();
    });
  }

  restore(profileId: ProfileId): Promise<AccountsState> {
    return this.accountsLock.run(async () => {
      const next = restoreMultiProfile(this.activeWorkspace(), profileId);
      await saveMultiWorkspace(this.options.paths.multiWorkspace, next);
      this.workspace = next as AccountWorkspace;
      this.publish();
      return this.state();
    });
  }

  delete(parent: BrowserWindow, profileId: ProfileId): Promise<AccountsState> {
    return this.accountsLock.run(async () => {
      const workspace = this.activeWorkspace();
      const profile = workspace.profiles.find(
        (candidate) => candidate.id === profileId && candidate.archived,
      );
      if (!profile) throw new Error("Only an archived profile can be deleted");
      this.refuseProfileRemovalWhileActive(profileId, "deleting");
      const { response } = await dialog.showMessageBox(parent, {
        type: "warning",
        buttons: ["Permanently Delete", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: `Permanently delete “${profile.name}”?`,
        detail:
          "Its saved login, Guild Wars files, private templates, builds, and window state cannot be recovered. Shared libraries and Single Account data stay untouched.",
      });
      if (response !== 0) return this.state();

      const pending = beginArchivedProfileDeletion(workspace, profileId);
      await saveMultiWorkspace(this.options.paths.multiWorkspace, pending);
      this.workspace = pending as AccountWorkspace;
      await this.cleanupProfile(profileId);
      const next = removeArchivedMultiProfile(pending, profileId);
      await saveMultiWorkspace(this.options.paths.multiWorkspace, next);
      this.workspace = next as AccountWorkspace;
      this.forgetDiagnosticOwner(profileId);
      this.publish();
      return this.state();
    });
  }

  /**
   * Marks one account's saved game files for removal. The next launch clears them before the
   * game can mount them (applyPendingSessionStorageReset).
   */
  resetGameStorage(parent: BrowserWindow, profileId: ProfileId): Promise<boolean> {
    return this.accountsLock.run(async () => {
      const storage = resolveProfileStorage(this.workspace, profileId, this.options.paths);
      this.refuseProfileRemovalWhileActive(profileId, "resetting");
      const { response } = await dialog.showMessageBox(parent, {
        type: "warning",
        buttons: ["Reset Saved Game Files", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: "Reset this account’s saved game files?",
        detail:
          "This removes the settings, templates, screenshots, and chat logs that Guild Wars saved for this account. Your saved login, the Build Library, shared templates, and downloaded game files are kept.",
      });
      if (response !== 0) return false;
      if (storage.root !== null) await mkdir(storage.root, { recursive: true });
      await writeFile(storage.gameStorageClearRequest, "", { mode: 0o600 });
      return true;
    });
  }

  loadTemplates(win: BrowserWindow): Promise<AccountTemplateLibrary | null> {
    return this.templatesLock.run(async () => {
      const context = windowRegistry.contextForWebContents(win.webContents.id);
      if (context?.role !== "game") return null;
      const storage = resolveProfileStorage(
        this.workspace,
        context.profileId,
        this.options.paths,
      );
      if (storage.templates === null) return null;
      const profile = this.profileFor(context.profileId);
      this.templateSessions.forget(win);
      this.unreadTemplates.delete(win);
      let library: AccountTemplateLibrary | null;
      try {
        library = await loadAccountTemplateLibrary(storage.templates);
      } catch (error) {
        // Not damage, so the file stays as it is. The account starts with the game's own
        // templates, and this window saves nothing over a library it never received.
        console.error("Account templates could not be read", errorCode(error));
        this.unreadTemplates.add(win);
        return null;
      }
      if (profile.templates === "shared") {
        this.templateSessions.begin(win, library ?? { revision: 0, entries: [] });
      }
      return library;
    });
  }

  saveTemplates(win: BrowserWindow, entries: readonly TemplateExportEntry[]): Promise<void> {
    return this.templatesLock.run(async () => {
      const context = windowRegistry.contextForWebContents(win.webContents.id);
      if (context?.role !== "game") return;
      const storage = resolveProfileStorage(
        this.workspace,
        context.profileId,
        this.options.paths,
      );
      if (storage.templates === null) return;
      const profile = this.profileFor(context.profileId);
      if (this.unreadTemplates.has(win)) {
        throw new Error("Templates could not be read; reload before saving them");
      }
      if (profile.templates === "private") {
        const current = await loadAccountTemplateLibrary(storage.templates);
        await saveAccountTemplateLibrary(storage.templates, {
          revision: (current?.revision ?? 0) + 1,
          entries,
        });
        return;
      }
      await this.templateSessions.save(win, entries, {
        loadLatest: () =>
          loadAccountTemplateLibrary(this.options.paths.multiSharedTemplates),
        publish: (library) =>
          saveAccountTemplateLibrary(this.options.paths.multiSharedTemplates, library),
      });
    });
  }

  private activeWorkspace(): MultiWorkspace {
    return this.workspace;
  }

  private profileFor(profileId: ProfileId) {
    const profile = this.workspace.profiles.find(
      (candidate) => candidate.id === profileId && !candidate.archived,
    );
    if (!profile) throw new Error("Unknown account profile");
    return profile;
  }

  private credentialsForProfile(profileId: ProfileId): CredentialsStore {
    const key = profileId;
    let store = this.credentialsStores.get(key);
    if (!store) {
      const storage = resolveProfileStorage(this.workspace, profileId, this.options.paths);
      store = new CredentialsStore(
        this.options.keychain,
        storage.credentialsSlot,
      );
      this.credentialsStores.set(key, store);
    }
    return store;
  }

  private steamForProfile(profileId: ProfileId): SteamSessionStore {
    const key = profileId;
    let store = this.steamSessionStores.get(key);
    if (!store) {
      const storage = resolveProfileStorage(this.workspace, profileId, this.options.paths);
      store = new SteamSessionStore(
        this.options.keychain,
        storage.steamSessionSlot,
      );
      this.steamSessionStores.set(key, store);
    }
    return store;
  }

  private async openProfile(
    { profileId, ordinal: newWindowOrdinal, retry }: QueuedLaunch,
  ): Promise<{ readonly win: BrowserWindow; readonly opened: boolean }> {
    const storage = resolveProfileStorage(
      this.workspace,
      profileId,
      this.options.paths,
    );
    const profile = storage.kind === "isolated" ? this.profileFor(profileId) : null;
    let existing = windowRegistry.profileWindow(profileId);
    if (retry) {
      // Retry replaces a failed window and starts with fresh recovery,
      // also when the player already closed that window.
      resetRendererRecovery(storage.windowState);
      if (existing && !existing.isDestroyed()) existing.destroy();
      existing = null;
    }
    if (existing) {
      this.options.windows.revealGame(existing, { activateApp: true });
      return { win: existing, opened: false };
    }
    this.profileRuntime.set(profileId, "opening");
    this.publish();
    let failureStage: Parameters<typeof launchIssueForStage>[0] = "preparing";
    let releaseTexturePackGeneration = () => undefined;
    try {
      const owner = storage.session.kind === "default"
        ? session.defaultSession
        : session.fromPartition(storage.session.partition, { cache: false });
      if (!this.profileProtocolSessions.has(profileId)) {
        const diagnosticOwnerId = this.diagnosticOwnerFor(profileId);
        installGwProtocolHandlerForSession(owner, {
          ...this.options.protocol,
          diagnosticOwnerId: () => diagnosticOwnerId,
        });
        this.profileProtocolSessions.add(profileId);
      }
      await Promise.all([
        owner.clearStorageData({ storages: ["cookies"] }),
        owner.clearCache(),
      ]);
      const reset = await applyPendingSessionStorageReset(
        owner,
        storage.gameStorageClearRequest,
        this.diagnosticOwnerFor(profileId),
      );
      if (reset && storage.templates !== null && profile?.templates === "private") {
        await rm(storage.templates, { force: true });
      }
      if (storage.root !== null) await mkdir(storage.root, { recursive: true });
      await prepareWindowState(
        this.diagnosticOwnerFor(profileId),
        storage.windowState,
        newWindowOrdinal,
      );
      failureStage = "starting";
      const texturePackGeneration = await this.options.texturePackGeneration();
      let generationReleased = false;
      releaseTexturePackGeneration = () => {
        if (!texturePackGeneration || generationReleased) return;
        generationReleased = true;
        void this.options.releaseTexturePackGeneration(texturePackGeneration);
      };
      let hubWasVisibleBeforeRecovery = false;
      const win = createMainWindow(this.options.windowHost, {
        context: { role: "game", profileId },
        diagnosticOwnerId: this.diagnosticOwnerFor(profileId),
        session: owner,
        title: `Guild Wars Reforged — ${this.profileName(profileId)}`,
        windowStatePath: storage.windowState,
        showInactive: true,
        awaitFirstFrame: !this.options.allowUnreadyLaunch,
        texturePackGeneration,
        onRendererRecoveryStart: () => {
          hubWasVisibleBeforeRecovery = windowRegistry.launcherWindow()?.isVisible() ?? false;
          this.profileRuntime.set(profileId, "opening");
          this.publish();
        },
        onRendererRecovered: () => {
          this.profileRuntime.set(profileId, "running");
          this.publish();
          if (!hubWasVisibleBeforeRecovery) windowRegistry.launcherWindow()?.hide();
        },
        onRendererFailure: () => {
          this.profileRuntime.set(profileId, "failed", launchIssueForStage("crashed"));
          this.publish();
          this.options.windows.revealLauncher({ activateApp: true });
        },
        onProfileClosed: () => {
          releaseTexturePackGeneration();
          if (this.profileRuntime.get(profileId).state !== "failed") {
            this.profileRuntime.set(profileId, "ready");
            this.publish();
          }
        },
      });
      win.once("closed", releaseTexturePackGeneration);
      win.on("focus", () => this.options.windows.recordFocused(win));
      await Promise.all([
        this.waitForWindow(win),
        waitForGamePresentation(win),
      ]);
      if (windowRegistry.profileWindow(profileId) !== win || win.webContents.isDestroyed() || win.webContents.isCrashed()) {
        throw new Error("The account window stopped before startup completed");
      }
      this.profileRuntime.set(profileId, "running");
      this.publish();
      return { win, opened: true };
    } catch (error) {
      releaseTexturePackGeneration();
      this.profileRuntime.set(profileId, "failed", launchIssueForStage(failureStage));
      this.publish();
      const failedWindow = windowRegistry.profileWindow(profileId);
      if (failedWindow && !failedWindow.isDestroyed()) failedWindow.destroy();
      throw error;
    }
  }

  private async waitForCandidateCanary(): Promise<void> {
    const candidate = this.options.clientRuntime.healthToken;
    if (!candidate) return;
    const deadline = Date.now() + 60_000;
    while (
      this.options.clientRuntime.healthToken === candidate
      && Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.options.clientRuntime.healthToken === candidate) {
      throw new Error("first profile did not confirm the new client generation");
    }
  }

  private async cleanupProfile(profileId: ProfileId): Promise<void> {
    const storage = resolveProfileStorage(this.workspace, profileId, this.options.paths);
    if (storage.kind === "legacy-primary") {
      throw new Error("The adopted Main account cannot be deleted");
    }
    const owner = session.fromPartition(storage.session.partition, { cache: false });
    await Promise.all([
      this.credentialsForProfile(profileId).clear(),
      this.steamForProfile(profileId).clear(),
      owner.clearStorageData(),
      owner.clearCache(),
    ]);
    await rm(storage.root, {
      recursive: true,
      force: true,
    });
    this.credentialsStores.delete(profileId);
    this.steamSessionStores.delete(profileId);
  }

  private waitForWindow(win: BrowserWindow): Promise<void> {
    return new Promise((resolve, reject) => {
      // `createMainWindow` starts navigation before it returns. A cached local
      // document can therefore finish before this listener is installed.
      if (!win.webContents.isLoadingMainFrame()) {
        resolve();
        return;
      }
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("profile window did not finish loading"));
      }, 30_000);
      const cleanup = () => {
        clearTimeout(timeout);
        win.webContents.removeListener("did-finish-load", loaded);
        win.removeListener("closed", closed);
      };
      const loaded = () => {
        cleanup();
        resolve();
      };
      const closed = () => {
        cleanup();
        reject(new Error("profile window closed while loading"));
      };
      win.webContents.once("did-finish-load", loaded);
      win.once("closed", closed);
    });
  }
}
