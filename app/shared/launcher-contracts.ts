/**
 * The narrow, presentation-oriented contract between the unified launcher and
 * Electron main. Domain owners remain in main; this file only names validated
 * commands and the rebuildable projection the Vue application renders.
 */
import type { FeatureFacts, FeatureOffReason } from "./feature-resolve.js";
import { FEATURES, type GlobalTool } from "../features/index.js";
import type {
  AppSettingsPatch,
  AppUpdateState,
  DownloadActivity,
  FullDownloadState,
  NoticeCode,
  RendererSettingsPatch,
} from "./contracts.js";
import type { ErrorCode } from "./errors.js";
import type { Invoke, Subscribe } from "./ipc/channel-table.js";
import type { LauncherChannels as C } from "./ipc/launcher.js";
import type { MarkdownBlock, MarkdownInline } from "./launcher-markdown.js";
import { isShortcutBinding, parseShortcutAction, type ShortcutAction, type ShortcutBinding } from "./keyboard-shortcuts.js";
import { featureSwitchOf, type FeatureId } from "./feature-contracts.js";
import { LAUNCHER_SETTINGS, SETTING_TABLE, type AppSettings, type LauncherSetting } from "./settings/index.js";
import { launcherSettingError } from "./settings/define.js";
import type { ProfileId } from "./multiple-accounts.js";
import type { SettingsTarget } from "./settings-catalogue.js";
import type { TexturePackSnapshot } from "./texture-packs.js";

/** A launcher page another window can open: `settings` opens the last Settings section; a target opens that section or control. */
export type LauncherDestination = "home" | "accounts" | "settings" | SettingsTarget;

export type LauncherInstallationKind =
  | "fresh"
  | "migrated-single"
  | "migrated-multi"
  | "mixed";

export const LAUNCHER_CONTENT_KINDS = ["news", "dailies"] as const;
export type LauncherContentKind = (typeof LAUNCHER_CONTENT_KINDS)[number];

export type LauncherPlayPage = "home" | "accounts";

export function parseLauncherPlayPage(value: unknown): LauncherPlayPage {
  if (value !== "home" && value !== "accounts") throw new Error("launcher play page is invalid");
  return value;
}

export interface LauncherPreferences {
  readonly lastPlayPage?: LauncherPlayPage;
  readonly content: Readonly<{
    news: boolean;
    dailies: boolean;
    first: LauncherContentKind;
    officialNews: boolean;
    reforgedNews: boolean;
    eventNews: boolean;
    autoRotateNews: boolean;
    /** Simple launcher: open on Accounts and leave Home, News and Help out. Absent means off. */
    simple?: boolean;
  }>;
}

export type LauncherNewsSource = "game" | "event" | "launcher";
export type LauncherNewsInline = MarkdownInline;
export type LauncherNewsBlock = MarkdownBlock;
export interface LauncherNewsStory {
  readonly id: string;
  readonly source: LauncherNewsSource;
  readonly channel: "all" | "stable" | "beta";
  readonly title: string;
  readonly summary: string;
  readonly publishedAt: string;
  readonly featured: boolean;
  readonly action: "article" | "external";
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly body: readonly LauncherNewsBlock[];
}
export type LauncherNewsState =
  | Readonly<{ status: "loading"; stories: readonly LauncherNewsStory[] }>
  | Readonly<{ status: "ready"; stories: readonly LauncherNewsStory[]; refreshedAt: string }>
  | Readonly<{ status: "offline"; stories: readonly LauncherNewsStory[] }>;

export interface LauncherPreferencesPatch {
  readonly lastPlayPage?: LauncherPlayPage;
  readonly content?: Partial<LauncherPreferences["content"]>;
}

/** The account appearance vocabulary: the icons and preset colours both pickers offer, and a new account's look. */
export const LAUNCHER_PROFILE_ICONS = ["swords", "archive", "map", "scroll", "shield", "star", "crown", "flame"] as const;
export type LauncherProfileIcon = (typeof LAUNCHER_PROFILE_ICONS)[number];
export const LAUNCHER_PROFILE_COLORS = ["#9a6638", "#496b58", "#46658a", "#76558b", "#9a4f4f", "#76703c", "#4c777d", "#6f6258"] as const;
export const DEFAULT_PROFILE_ICON: LauncherProfileIcon = "swords";
export const DEFAULT_PROFILE_COLOR = LAUNCHER_PROFILE_COLORS[0];

export interface LauncherProfileAppearance {
  readonly icon: LauncherProfileIcon;
  /** Any #rrggbb colour; the presets are only suggestions. */
  readonly color: string;
}

export function isLauncherProfileIcon(value: unknown): value is LauncherProfileIcon {
  return LAUNCHER_PROFILE_ICONS.some((icon) => icon === value);
}

export function isLauncherProfileColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value);
}

export function parseLauncherProfileAppearance(value: unknown): LauncherProfileAppearance {
  const source = exactObject(value, ["icon", "color"], "profile appearance");
  if (!isLauncherProfileIcon(source.icon)) throw new Error("profile icon is invalid");
  if (!isLauncherProfileColor(source.color)) throw new Error("profile color is invalid");
  return { icon: source.icon, color: source.color };
}

const toolFeatures = FEATURES.flatMap((feature) => "tool" in feature ? [[feature.tool.id, feature.id] as const] : []);

/** Every feature's switch, in FEATURES order. */
export const GLOBAL_TOOLS: readonly GlobalTool[] = Object.freeze(toolFeatures.map(([tool]) => tool));
export type { GlobalTool };
export const GLOBAL_TOOL_FEATURES: Readonly<Record<GlobalTool, FeatureId>> = Object.freeze(Object.fromEntries(toolFeatures) as Record<GlobalTool, FeatureId>);
export const LAUNCHER_EXTERNAL_LINKS = ["github", "bugReport", "featureRequest", "discord", "arenaNetSupport", "donate", "releases"] as const;
export type LauncherExternalLink = (typeof LAUNCHER_EXTERNAL_LINKS)[number];

export interface GlobalToolSetting {
  readonly enabled: boolean;
}

export type GlobalToolSettings = Readonly<Record<GlobalTool, GlobalToolSetting>>;

/** The settings the launcher reads and changes, from the settings table. */
export type LauncherSettings = Readonly<Pick<AppSettings, LauncherSetting>>;

export type LauncherSettingsPatch = Partial<LauncherSettings>;
export interface LauncherProfileUpdate extends LauncherProfileAppearance {
  readonly name: string;
  readonly id: ProfileId;
}
export interface LauncherProfileCreateInput {
  readonly name: string;
  readonly appearance?: LauncherProfileAppearance;
}
export interface GlobalToolUpdate {
  readonly tool: GlobalTool;
  readonly enabled: boolean;
}
export interface ShortcutReplacement {
  readonly action: ShortcutAction;
  readonly binding: ShortcutBinding | null;
}
/** Why Paste settings changed nothing: the clipboard is not copied settings, or not readable by this app. */
export type LauncherSettingsPasteRefusal = "not-settings" | "other-version" | "damaged";

/** What Paste settings did; `skipped` names what the text held that this app does not use. */
export type LauncherSettingsPasteOutcome =
  | Readonly<{ status: "applied"; skipped: readonly string[] }>
  | Readonly<{ status: "cancelled" }>
  | Readonly<{ status: "refused"; reason: LauncherSettingsPasteRefusal }>;

/**
 * One settings write. The launcher's Settings and the Hub send `settings`,
 * `master`, `tool` and `shortcut`, each narrowed by its boundary's parser; a
 * game window sends `renderer`; menus and main's own bookkeeping send
 * `settings`. Main applies every one through the same dispatch.
 */
export type SettingsWrite =
  | Readonly<{ kind: "settings"; patch: AppSettingsPatch }>
  | Readonly<{ kind: "renderer"; patch: RendererSettingsPatch }>
  | Readonly<{ kind: "master"; enabled: boolean }>
  | Readonly<{ kind: "tool" }> & GlobalToolUpdate
  | Readonly<{ kind: "shortcut" }> & ShortcutReplacement;
/**
 * What the launcher's settings channels may write: launcher settings only, so
 * no launcher channel can reach a bookkeeping field such as `lastUpdateCheckAt`.
 */
export type LauncherSettingsWrite =
  | Exclude<SettingsWrite, { kind: "settings" | "renderer" }>
  | Readonly<{ kind: "settings"; patch: LauncherSettingsPatch }>;
export type LauncherShortcutCaptureResult =
  | Readonly<{ status: "captured"; binding: ShortcutBinding }>
  /** `owner: "hub"` is Command-R while the Hub uses it (HUB-095). */
  | Readonly<{ status: "reserved"; owner?: "hub" }>
  | Readonly<{ status: "conflict"; action: ShortcutAction; binding: ShortcutBinding }>
  | Readonly<{ status: "cleared" }>
  | Readonly<{ status: "cancelled" }>
  | Readonly<{ status: "invalid" }>;

export interface LauncherProfileSummary {
  readonly id: ProfileId;
  readonly name: string;
  readonly archived: boolean;
  readonly state: "ready" | "queued" | "opening" | "checking" | "running" | "failed";
  readonly appearance: LauncherProfileAppearance;
  readonly failure?: "profile-preparation" | "window-startup" | "client-validation" | "renderer-crash" | "unknown";
}

export type LauncherBackgroundDownload =
  | (Extract<FullDownloadState, { readonly status: "running" }> & Readonly<Pick<
      DownloadActivity,
      "received" | "total" | "bytesPerSecond" | "secondsRemaining"
    >>)
  | Exclude<FullDownloadState, { readonly status: "running" }>;

export type LauncherReadiness =
  | { readonly state: "preparing"; readonly progress: DownloadActivity }
  | {
      readonly state: "playable";
      readonly backgroundDownload: LauncherBackgroundDownload | null;
      /** Why this client is served instead of the newest one. */
      readonly notice: NoticeCode | null;
    }
  | { readonly state: "repair-required"; readonly reason: ErrorCode };

export interface LauncherSnapshot {
  readonly revision: number;
  readonly experience: Readonly<{
    installationKind: LauncherInstallationKind;
    setup: "pending" | "complete";
    showMigrationNotice: boolean;
    preferencesReset: boolean;
  }>;
  readonly readiness: LauncherReadiness;
  readonly appUpdate: AppUpdateState;
  readonly tools: Readonly<{
    configured: boolean;
    loaded: boolean;
    restartRequired: boolean;
    features: GlobalToolSettings;
  }>;
  /** Main's facts for the Feature decision (app/main/feature-decision.ts); the Features tab resolves from them. */
  readonly features: FeatureFacts;
  readonly settings: LauncherSettings;
  readonly shortcuts: Readonly<Record<ShortcutAction, ShortcutBinding | null>>;
  readonly texturePacks: TexturePackSnapshot;
  readonly profiles: readonly LauncherProfileSummary[];
  readonly selectedProfileIds: readonly ProfileId[];
  readonly preferences: LauncherPreferences;
  readonly news: LauncherNewsState;
}

/** `window.launcherNative`: each method is one LAUNCHER_CHANNELS entry. */
export interface LauncherNativeApi {
  readonly navigation: {
    onRequest: Subscribe<C["navigationEvent"]>;
  };
  readonly state: {
    get: Invoke<C["stateGet"]>;
    onChange: Subscribe<C["stateEvent"]>;
  };
  readonly profiles: {
    create: Invoke<C["profilesCreate"]>;
    update: Invoke<C["profilesUpdate"]>;
    setSelection: Invoke<C["profilesSetSelection"]>;
    play: Invoke<C["profilesPlay"]>;
    show: Invoke<C["profilesShow"]>;
    cancelQueued: Invoke<C["profilesCancelQueued"]>;
    archive: Invoke<C["profilesArchive"]>;
    restore: Invoke<C["profilesRestore"]>;
    delete: Invoke<C["profilesDelete"]>;
    /** Clears one account's saved game files after a confirmation; false when the player cancelled. */
    resetGameStorage: Invoke<C["profilesResetGameStorage"]>;
  };
  readonly experience: {
    completeSetup: Invoke<C["experienceCompleteSetup"]>;
    dismissMigrationNotice: Invoke<C["experienceDismissMigration"]>;
    dismissPreferencesReset: Invoke<C["experienceDismissPreferencesReset"]>;
    updatePreferences: Invoke<C["experienceUpdatePreferences"]>;
  };
  readonly news: {
    open: Invoke<C["newsOpen"]>;
  };
  readonly settings: {
    update: Invoke<C["settingsUpdate"]>;
    reset: Invoke<C["settingsReset"]>;
    /** Puts the settings on the clipboard as text, to carry to another Mac. */
    copy: Invoke<C["settingsCopy"]>;
    /** Replaces the settings with copied ones from the clipboard, after a confirmation. */
    paste: Invoke<C["settingsPaste"]>;
  };
  readonly tools: {
    setMasterEnabled: Invoke<C["toolsSetMasterEnabled"]>;
    setFeature: Invoke<C["toolsSetFeature"]>;
    captureShortcut: Invoke<C["toolsCaptureShortcut"]>;
    replaceShortcut: Invoke<C["toolsReplaceShortcut"]>;
    restartToApply: Invoke<C["toolsRestartToApply"]>;
  };
  readonly gameFiles: {
    info: Invoke<C["gameFilesInfo"]>;
    repair: Invoke<C["gameFilesRepair"]>;
    pauseDownload: Invoke<C["gameFilesPauseDownload"]>;
    resumeDownload: Invoke<C["gameFilesResumeDownload"]>;
    resetAndRestart: Invoke<C["gameFilesResetAndRestart"]>;
  };
  readonly texturePacks: {
    import: Invoke<C["texturePacksImport"]>;
    select: Invoke<C["texturePacksSelect"]>;
    remove: Invoke<C["texturePacksRemove"]>;
  };
  readonly updates: {
    check: Invoke<C["updatesCheck"]>;
    restartAndInstall: Invoke<C["updatesRestartAndInstall"]>;
  };
  readonly feedback: {
    send: Invoke<C["feedbackSend"]>;
  };
  readonly external: {
    open: Invoke<C["externalOpen"]>;
    /** A web page the bundled Guide links to; main opens only the origins in LAUNCHER_GUIDE_ORIGINS. */
    openUrl: Invoke<C["externalOpenUrl"]>;
    revealLogs: Invoke<C["externalRevealLogs"]>;
  };
}

export const LAUNCHER_FEEDBACK_KINDS = ["problem", "idea", "other"] as const;
export type LauncherFeedbackKind = (typeof LAUNCHER_FEEDBACK_KINDS)[number];
export const LAUNCHER_FEEDBACK_MESSAGE_LIMIT = 4000;

/** What a player chose to send. The main process adds only version facts. */
export interface LauncherFeedback {
  readonly kind: LauncherFeedbackKind;
  readonly message: string;
  /** Present only when the player asked for an answer. */
  readonly email?: string;
  /** Present when the player wrote it on a Feature's page: which Feature, and whether it ran. */
  readonly feature?: LauncherFeedbackFeature;
}

/** "on", or why the Feature was off when the player wrote (resolve's reason, app/shared/feature-resolve.ts). */
export const LAUNCHER_FEEDBACK_FEATURE_STATES = [
  "on", "not-in-release", "plain-game", "needs", "switched-off", "needs-restart", "needs-update", "not-proven", "checking", "wrong-area",
] as const satisfies readonly ("on" | FeatureOffReason)[];
export type LauncherFeedbackFeatureState = (typeof LAUNCHER_FEEDBACK_FEATURE_STATES)[number];
export interface LauncherFeedbackFeature {
  readonly id: FeatureId;
  readonly state: LauncherFeedbackFeatureState;
}

const FEATURE_IDS: ReadonlySet<string> = new Set(FEATURES.map((feature) => feature.id));
function parseFeedbackFeature(value: unknown): LauncherFeedbackFeature {
  const source = exactObject(value, ["id", "state"], "feedback feature");
  if (typeof source.id !== "string" || !FEATURE_IDS.has(source.id)) throw new Error("feedback feature is invalid");
  if (typeof source.state !== "string" || !LAUNCHER_FEEDBACK_FEATURE_STATES.includes(source.state as LauncherFeedbackFeatureState)) throw new Error("feedback feature state is invalid");
  return { id: source.id as FeatureId, state: source.state as LauncherFeedbackFeatureState };
}

export function parseLauncherFeedback(value: unknown): LauncherFeedback {
  const source = exactObject(value, ["kind", "message", "email", "feature"], "feedback");
  if (typeof source.kind !== "string" || !LAUNCHER_FEEDBACK_KINDS.includes(source.kind as LauncherFeedbackKind)) throw new Error("feedback kind is invalid");
  const kind = source.kind as LauncherFeedbackKind;
  if (typeof source.message !== "string") throw new Error("feedback message is invalid");
  const message = source.message.trim();
  if (!message || message.length > LAUNCHER_FEEDBACK_MESSAGE_LIMIT) throw new Error("feedback message is invalid");
  const feature = source.feature === undefined ? {} : { feature: parseFeedbackFeature(source.feature) };
  if (source.email === undefined) return { kind, message, ...feature };
  if (typeof source.email !== "string") throw new Error("feedback email is invalid");
  const email = source.email.trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) throw new Error("feedback email is invalid");
  return { kind, message, email, ...feature };
}

export function parseGlobalTool(value: unknown): GlobalTool {
  if (typeof value === "string" && GLOBAL_TOOLS.includes(value as GlobalTool)) return value as GlobalTool;
  throw new Error("Tool is invalid");
}

export function parseLauncherExternalLink(value: unknown): LauncherExternalLink {
  if (typeof value === "string" && LAUNCHER_EXTERNAL_LINKS.includes(value as LauncherExternalLink)) return value as LauncherExternalLink;
  throw new Error("external link is invalid");
}

/** The sites the bundled Guide may open in the browser. The Guide is built into the app, so this is the whole list. */
export const LAUNCHER_GUIDE_ORIGINS: ReadonlySet<string> = new Set([
  "https://www.gwonmac.com",
  "https://github.com",
  "https://discord.gg",
  "https://wiki.guildwars.com",
  "https://help.guildwars.com",
  "https://account.arena.net",
]);

export function parseLauncherGuideUrl(value: unknown): string {
  if (typeof value === "string" && value.length <= 512) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.username && !url.password && LAUNCHER_GUIDE_ORIGINS.has(url.origin)) return url.href;
    } catch { /* falls through */ }
  }
  throw new Error("guide link is invalid");
}

export function parseLauncherNewsId(value: unknown): string {
  if (typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/u.test(value)) return value;
  throw new Error("news id is invalid");
}

/** Each field reads as its setting does in the settings file; only the refusal is worded for the launcher. */
export function parseLauncherSettingsPatch(value: unknown): LauncherSettingsPatch {
  const source = exactObject(value, LAUNCHER_SETTINGS, "launcher settings patch");
  const result: Record<string, unknown> = {};
  for (const key of LAUNCHER_SETTINGS) {
    if (source[key] === undefined) continue;
    const spec = SETTING_TABLE.get(key)!;
    const parsed = spec.read(source[key]);
    if (parsed === undefined) throw new Error(launcherSettingError(key, spec));
    result[key] = parsed;
  }
  return result as LauncherSettingsPatch;
}

/** The launcher's view of `settings`. */
export function launcherSettings(settings: AppSettings): LauncherSettings {
  return Object.fromEntries(LAUNCHER_SETTINGS.map((key) => [key, settings[key]])) as LauncherSettings;
}

/** Each tool's switch: its feature's own switch setting. */
export function launcherToolSettings(settings: AppSettings): GlobalToolSettings {
  return Object.freeze(Object.fromEntries(GLOBAL_TOOLS.map((tool) => [tool, Object.freeze({
    enabled: settings[featureSwitchOf(GLOBAL_TOOL_FEATURES[tool])],
  })]))) as GlobalToolSettings;
}

export function globalToolPatch(tool: GlobalTool, enabled: boolean): AppSettingsPatch {
  return { [featureSwitchOf(GLOBAL_TOOL_FEATURES[tool])]: enabled };
}

export function parseGlobalToolUpdate(value: unknown): GlobalToolUpdate {
  const source = exactObject(value, ["tool", "enabled"], "Tool update");
  if (typeof source.enabled !== "boolean") throw new Error("Tool update is invalid");
  return { tool: parseGlobalTool(source.tool), enabled: source.enabled };
}

export function parseShortcutReplacement(value: unknown): ShortcutReplacement {
  const source = exactObject(value, ["action", "binding"], "shortcut replacement");
  if (source.binding !== null && !isShortcutBinding(source.binding)) throw new Error("shortcut replacement is invalid");
  return { action: parseShortcutAction(source.action), binding: source.binding };
}

function exactObject(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => !allowed.includes(key))) throw new Error(`${label} has an unknown field`);
  return source;
}

/** Every field of the launcher's Home choices, as stored and as patched. */
export const LAUNCHER_CONTENT_FIELDS = Object.freeze(
  ["news", "dailies", "first", "officialNews", "reforgedNews", "eventNews", "autoRotateNews", "simple"] as const,
) satisfies readonly (keyof LauncherPreferences["content"])[];

export function parseLauncherPreferencesPatch(value: unknown): LauncherPreferencesPatch {
  const source = exactObject(value, ["content", "lastPlayPage"], "launcher preferences patch");
  const page = source.lastPlayPage === undefined ? {} : { lastPlayPage: parseLauncherPlayPage(source.lastPlayPage) };
  if (source.content === undefined) return page;
  const content = exactObject(source.content, LAUNCHER_CONTENT_FIELDS, "launcher content patch");
  const patch: {
    news?: boolean;
    dailies?: boolean;
    first?: LauncherContentKind;
    officialNews?: boolean;
    reforgedNews?: boolean;
    eventNews?: boolean;
    autoRotateNews?: boolean;
    simple?: boolean;
  } = {};
  for (const field of ["news", "dailies", "officialNews", "reforgedNews", "eventNews", "autoRotateNews", "simple"] as const) {
    const candidate = content[field];
    if (candidate === undefined) continue;
    if (typeof candidate !== "boolean") throw new Error(`${field} must be a boolean`);
    patch[field] = candidate;
  }
  if (content.first !== undefined) {
    if (content.first !== "news" && content.first !== "dailies") throw new Error("first content must be news or dailies");
    patch.first = content.first;
  }
  return { ...page, content: patch };
}
