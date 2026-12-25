import type { ClientCompatibility } from "@shared/contracts";
import { capabilityRecord } from "@shared/enhancement-contracts";
import { LAUNCH_MODE_SWITCH, featureSwitchOf, type FeatureSwitchSettings } from "@shared/feature-contracts";
import type { FeatureFacts } from "@shared/feature-resolve";
import { GLOBAL_TOOLS, GLOBAL_TOOL_FEATURES, launcherSettings, launcherToolSettings, type LauncherSnapshot } from "@shared/launcher-contracts";
import { DEFAULT_SETTINGS } from "@shared/settings/index";
import { resolveShortcuts } from "@shared/keyboard-shortcuts";
import { LEGACY_PRIMARY_PROFILE_ID, parseProfileId } from "@shared/multiple-accounts";

const fixtureBase: Omit<LauncherSnapshot, "features"> = {
  revision: 1,
  experience: {
    installationKind: "migrated-single",
    setup: "complete",
    showMigrationNotice: true,
    preferencesReset: false,
  },
  readiness: {
    state: "playable",
    backgroundDownload: {
      status: "running",
      received: 8_400_000_000,
      total: 9_100_000_000,
      bytesPerSecond: 12_500_000,
      secondsRemaining: 56,
    },
    notice: null,
  },
  appUpdate: { phase: "idle", currentVersion: "2026.8.10" },
  tools: {
    configured: false,
    loaded: false,
    restartRequired: false,
    // Every tool at its default (a new Feature needs no line here), then the scenes these fixtures show.
    features: {
      ...launcherToolSettings(DEFAULT_SETTINGS),
      resign: { enabled: false },
      whispers: { enabled: false },
      "call-target": { enabled: false },
      "character-switch": { enabled: true },
      "build-management": { enabled: true },
      "quick-travel": { enabled: true },
      "xunlai-storage": { enabled: false },
      "quick-item-move": { enabled: false },
      "trade-chat": { enabled: false },
      maps: { enabled: true },
      "target-readout": { enabled: false },
      "skill-key-labels": { enabled: false },
      "skill-cooldowns": { enabled: true },
      "chat-filters": { enabled: false },
      "effect-timers": { enabled: false },
      "alcohol-timer": { enabled: false },
      reminders: { enabled: false },
    },
  },
  shortcuts: resolveShortcuts({}),
  // Every launcher and Hub option at its default: a new Feature option needs no line here.
  settings: launcherSettings(DEFAULT_SETTINGS),
  texturePacks: {
    selectedPackId: null,
    packs: [],
  },
  profiles: [
    { id: LEGACY_PRIMARY_PROFILE_ID, name: "Main account", archived: false, state: "ready", appearance: { icon: "swords", color: "#8a5a32" } },
    { id: parseProfileId("ba46cb0e-55c2-4c05-9808-5c35ce83b0b0"), name: "Storage account", archived: false, state: "running", appearance: { icon: "archive", color: "#496b58" } },
  ],
  selectedProfileIds: [LEGACY_PRIMARY_PROFILE_ID],
  preferences: {
    content: { news: true, dailies: true, first: "news", officialNews: true, reforgedNews: true, eventNews: true, autoRotateNews: true },
  },
  news: {
    status: "ready",
    refreshedAt: "2026-09-02T08:00:00Z",
    stories: [
      { id: "guild-wars-update-2026-09-01", source: "game", channel: "all", title: "Seven skill fixes in the latest update", summary: "Mirage Cloak, Focused Shot, Soul Twisting, and four more skills were corrected.", publishedAt: "2026-09-01T12:00:00Z", featured: true, action: "article", body: [{ type: "heading", text: "Skill updates", anchor: "skill-updates" }, { type: "list", items: [[{ text: "Mirage Cloak", actionId: "news-link-0000000a" }, { text: ": Adjust additional block chance to 4..10 and fixed a bug where damage from enchantment removal was improperly multiplied." }], [{ text: "Focused Shot", actionId: "news-link-0000000b" }, { text: ": Removed errant cast time." }], [{ text: "Symbols of Inspiration", actionId: "news-link-0000000c" }, { text: ": Reduce recharge from 15 to 10 and increase duration from 1..31 to 6..40." }]] }] },
      { id: "guild-wars-pirate-week-2026", source: "event", channel: "all", title: "Pirate Week begins September 13", summary: "Pirate NPCs and Bottle of Grog drops return for one week.", publishedAt: "2026-09-01T11:00:00Z", featured: true, action: "external", startsAt: "2026-09-13T19:00:00Z", endsAt: "2026-09-20T19:00:00Z", body: [] },
      { id: "gwonmac-2026-8-10", source: "launcher", channel: "stable", title: "GWonMac 2026.8.10", summary: "Adds Kamadan trade chat, Fast Reload, and smarter Quick Travel, plus skill key labels and cooldown timers. Tools features are now built to survive small Guild Wars updates.", publishedAt: "2026-08-27T12:00:00Z", featured: true, action: "article", body: [
        { type: "paragraph", content: [{ text: "This maintenance release keeps GWonMac compatible with the latest Guild Wars client. " }, { text: "Technical record", actionId: "news-link-deadbeef" }, { text: "." }] },
        { type: "heading", text: "What changed" },
        { type: "list", items: [[{ text: "Restored the GWonMac Tools overlays." }], [{ text: "Improved client compatibility diagnostics." }]] },
      ] },
    ],
  },
};

/**
 * The facts main would send for a fixture's switches and build checks: in a browser preview this
 * stands in for app/main/feature-decision.ts, which owns them in the app.
 */
export function fixtureFacts(tools: LauncherSnapshot["tools"], checks: ClientCompatibility["features"] | null): FeatureFacts {
  const settings: Partial<Record<keyof FeatureSwitchSettings, boolean>> = { [LAUNCH_MODE_SWITCH]: tools.configured };
  for (const tool of GLOBAL_TOOLS) settings[featureSwitchOf(GLOBAL_TOOL_FEATURES[tool])] = tools.features[tool].enabled;
  return { stage: "dev", toolsAtLaunch: tools.loaded, settings, program: "none", features: checks };
}

export const fixtureSnapshot: LauncherSnapshot = { ...fixtureBase, features: fixtureFacts(fixtureBase.tools, null) };

export type LauncherFixtureScenario = "accounts" | "default" | "fresh" | "preparing" | "repair" | "offline" | "update" | "failed" | "rolled-back" | "production" | "features" | "features-restart";

/**
 * Build checks for the Features tab in a browser preview (`?checks=proved` or `?checks=patch-day`);
 * the app reads them from main. On patch day this build changed what Quick Item Move uses and the
 * check of chat filtering failed; everything else proved.
 */
export function fixtureFeatureChecksFor(search: string): ClientCompatibility["features"] | null {
  const requested = new URLSearchParams(search).get("checks");
  if (requested !== "proved" && requested !== "patch-day") return null;
  const unavailable = (capability: string) => requested === "patch-day" && (capability === "quickItemMove" || capability === "chatFiltering");
  return {
    gameFileSaving: { status: "available" },
    nativeDoubleClick: { status: "available" },
    cartography: { status: "available" },
    ...capabilityRecord((capability) => unavailable(capability)
      ? { status: "unavailable" as const, reason: capability === "quickItemMove" ? "game-update" as const : "check-failed" as const }
      : { status: "available" as const }),
  };
}

export function fixtureSnapshotFor(search: string): LauncherSnapshot {
  const snapshot = fixtureScenario(search);
  return { ...snapshot, features: fixtureFacts(snapshot.tools, fixtureFeatureChecksFor(search)) };
}

function fixtureScenario(search: string): LauncherSnapshot {
  const requested = new URLSearchParams(search).get("fixture") as LauncherFixtureScenario | null;
  switch (requested) {
    case "accounts":
      return {
        ...fixtureSnapshot,
        experience: { ...fixtureSnapshot.experience, showMigrationNotice: false },
        readiness: { state: "playable", backgroundDownload: null, notice: null },
        selectedProfileIds: [fixtureSnapshot.profiles[1]!.id],
        profiles: [
          { ...fixtureSnapshot.profiles[0]!, name: "Main", state: "running" },
          { ...fixtureSnapshot.profiles[1]!, name: "Heroes", state: "ready" },
          ...["Reforged", "Storage A", "Storage B", "Storage C", "Trading"].map((name, index) => ({
            ...fixtureSnapshot.profiles[0]!,
            id: parseProfileId(`ba46cb0e-55c2-4c05-9808-5c35ce83b0b${index + 1}`),
            name,
            state: "ready" as const,
          })),
        ],
      };

    case "fresh":
      return {
        ...fixtureSnapshot,
        experience: { installationKind: "fresh", setup: "pending", showMigrationNotice: false, preferencesReset: false },
        profiles: [fixtureSnapshot.profiles[0]!],
        selectedProfileIds: [fixtureSnapshot.profiles[0]!.id],
        tools: {
          ...fixtureSnapshot.tools,
          configured: false,
          loaded: false,
          features: {
            ...fixtureSnapshot.tools.features,
            "build-management": { ...fixtureSnapshot.tools.features["build-management"], enabled: false },
            "quick-travel": { ...fixtureSnapshot.tools.features["quick-travel"], enabled: false },
            "xunlai-storage": { ...fixtureSnapshot.tools.features["xunlai-storage"], enabled: false },
          },
        },
      };
    case "preparing":
      return { ...fixtureSnapshot, readiness: { state: "preparing", progress: { phase: "client", label: "Downloading the playable client", received: 620_000_000, total: 1_100_000_000, bytesPerSecond: 12_500_000, secondsRemaining: 38 } } };
    case "repair":
      return { ...fixtureSnapshot, readiness: { state: "repair-required", reason: "artifact_unverified" } };
    case "offline":
      return { ...fixtureSnapshot, readiness: { state: "playable", backgroundDownload: null, notice: "offline-using-cached-client" } };
    case "update":
      return { ...fixtureSnapshot, readiness: { state: "playable", backgroundDownload: null, notice: null }, appUpdate: { phase: "ready", currentVersion: "2026.8.10", latestVersion: "2026.8.11", checkedAt: "2026-08-29T12:00:00.000Z" } };
    case "rolled-back":
      return { ...fixtureSnapshot, experience: { ...fixtureSnapshot.experience, showMigrationNotice: false }, readiness: { state: "playable", backgroundDownload: null, notice: "rejected-candidate-fallback" } };
    case "failed":
      return { ...fixtureSnapshot, profiles: fixtureSnapshot.profiles.map((profile, index) => index === 0 ? { ...profile, state: "failed", failure: "renderer-crash" } : profile) };
    case "features":
    case "features-restart":
      // Features loaded at launch, or turned on in this launcher session and waiting for a restart.
      return {
        ...fixtureSnapshot,
        experience: { ...fixtureSnapshot.experience, showMigrationNotice: false },
        readiness: { state: "playable", backgroundDownload: null, notice: null },
        tools: { ...fixtureSnapshot.tools, configured: true, loaded: requested === "features", restartRequired: requested !== "features" },
      };
    case "production":
      return {
        ...fixtureSnapshot,
        experience: { ...fixtureSnapshot.experience, showMigrationNotice: false },
        readiness: { state: "playable", backgroundDownload: null, notice: null },
        news: { status: "offline", stories: fixtureSnapshot.news.stories },
      };
    default:
      return fixtureSnapshot;
  }
}
