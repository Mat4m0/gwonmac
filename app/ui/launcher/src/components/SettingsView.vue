<script lang="ts">
import type { SettingsSection as Section } from "@shared/settings-catalogue";
/** The last section shown in this session; Settings reopens there. Null: the first section the host draws. */
let lastSection: Section | null = null;
/** Starts the next Settings page on its first section, as a new page load does (the Hub's test fixture mounts). */
export function resetSettingsNavigation() { lastSection = null; }
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { MODAL_HOST } from "../modal-host";
import { ArrowUpRight, ClipboardPaste, Contrast, Copy, FileText, FolderDown, Gamepad2, House, Image, RefreshCw, Search, WandSparkles, X } from "lucide-vue-next";
import type { FeatureId } from "@shared/feature-contracts";
import { HUB_SECTIONS, SETTINGS, SETTINGS_GROUP_LABELS, SETTINGS_SECTIONS, searchSettings, settingPlace, settingTarget, type SettingsSection, type SettingsTarget } from "@shared/settings-catalogue";
import type { LauncherNativeApi, LauncherPreferencesPatch, LauncherSettingsPasteOutcome, LauncherSettingsPasteRefusal, LauncherSettingsPatch, LauncherSnapshot } from "@shared/launcher-contracts";
import type { InGameNative, InGamePatch, InGameSnapshot } from "../settings-host";
import type { CacheInfo } from "@shared/contracts";
import { navTarget } from "@shared/ui/keyboard-nav";
import { revealSetting } from "../reveal-setting";
import { useSaveStatus } from "../save-status";
import AppearanceSettings from "./AppearanceSettings.vue";
import GameFilesSettings from "./GameFilesSettings.vue";
import GameSettings from "./GameSettings.vue";
import GeneralUpdateSettings from "./GeneralUpdateSettings.vue";
import FeaturesView, { type FeaturesSnapshot } from "./FeaturesView.vue";
import HomeScreenSettings from "./HomeScreenSettings.vue";
import SaveStatus from "./SaveStatus.vue";
import TexturePacksSettings from "./TexturePacksSettings.vue";

/**
 * The one Settings page (docs/settings.md), drawn in the launcher and in the Hub. The launcher
 * passes `launcher` and shows every section but Features, which is its own tab: a Features target
 * goes there (`features`). The Hub shows the in-game sections, Features first, and opens the
 * launcher for the rest. Without a native bridge (fixtures, tests) changes apply to the shown
 * snapshot only.
 */
const props = defineProps<{
  snapshot: InGameSnapshot;
  native: InGameNative | undefined;
  /** The launcher's own snapshot and bridge, for its sections; absent in the Hub. */
  launcher?: Readonly<{ snapshot: LauncherSnapshot; native: LauncherNativeApi | undefined }> | undefined;
  /** Hub only: shows a launcher section, at its control when named. */
  openInLauncher?: ((target: SettingsTarget) => void | Promise<unknown>) | undefined;
  /** Where to open; a new object opens it again, even at the same control. */
  target: SettingsTarget | null;
  /** Hub only: whether the first open may take the keyboard. The page loads late, and by then the player may have moved on. */
  mayTakeFocus?: (() => boolean) | undefined;
}>();
const emit = defineEmits<{
  /** Fixture mode only: the snapshot with a change applied. */
  fixture: [snapshot: LauncherSnapshot];
  section: [section: SettingsSection];
  /** Launcher only: open the Features tab at this Feature page or control. */
  features: [target: SettingsTarget];
}>();
const native = props.native;
const snapshot = computed(() => props.snapshot);
const icons: Record<SettingsSection, unknown> = {
  features: WandSparkles, appearance: Contrast, game: Gamepad2, "texture-packs": Image,
  "game-files": FolderDown, updates: RefreshCw, home: House, advanced: FileText,
};
/** The launcher draws Features as its own tab, so its Settings list leaves it out; the simple launcher has no tabs, so it keeps it. */
const featuresHere = computed(() => !props.launcher || props.launcher.snapshot.preferences.content.simple === true);
const listed = (id: SettingsSection) => id !== "features" || featuresHere.value;
const groups = computed(() => (["game", "app"] as const).map(group => ({ label: SETTINGS_GROUP_LABELS[group], items: SETTINGS_SECTIONS.filter(section => section.group === group && listed(section.id)) })));
/** In the Hub, the launcher's sections stay listed and open the launcher. */
const inLauncher = (id: SettingsSection) => !props.launcher && !HUB_SECTIONS.has(id);
const nav = ref<HTMLElement | null>(null);
// The game document has no launcher tokens: in the Hub, modals open inside the page.
const modalHost = ref<HTMLElement | null>(null);
if (!props.launcher) provide(MODAL_HOST, modalHost);

const section = ref<SettingsSection>(lastSection && listed(lastSection) ? lastSection : featuresHere.value ? "features" : "appearance");
/** The Hub's Features section: the Feature page shown, kept across a Revert that redraws the section. */
const featurePage = ref<FeatureId | null>(null);
const featuresTarget = ref<SettingsTarget | null>(null);
const featuresSnapshot = computed<FeaturesSnapshot>(() => ({
  tools: snapshot.value.tools, features: snapshot.value.features, shortcuts: snapshot.value.shortcuts,
  settings: snapshot.value.settings, appVersion: snapshot.value.appVersion,
  gamesOpen: props.launcher ? props.launcher.snapshot.profiles.some(profile => profile.state !== "ready" && profile.state !== "failed") : true,
}));
const query = ref("");
const results = computed(() => searchSettings(query.value, props.snapshot.features.stage));
const content = ref<HTMLElement | null>(null);
const page = ref<HTMLElement | null>(null);
const searchField = ref<HTMLInputElement | null>(null);
const searchToggle = ref<HTMLButtonElement | null>(null);
/** Narrow page only: the search field has replaced the section tabs. Wide, the field is always shown and this has no effect. */
const searchOpen = ref(false);
/** Which ends of the narrow tab row hide more tabs, so each can fade. */
const tabsClipped = ref({ start: false, end: false });

// One pending save prevents stale whole-preset edits. On failure, the page keeps the visible
// draft and the exact write until the player retries or reverts (../save-status.ts).
const status = useSaveStatus({ keepsChange: true, root: content });
const { locked, performSave } = status;

const launcherNative = props.launcher?.native;
async function saveSettings(patch: InGamePatch) {
  await saveLauncherSettings(patch);
}
async function saveLauncherSettings(patch: LauncherSettingsPatch) {
  await performSave(async () => {
    if (native) await native.settings.update(patch);
    else if (props.launcher) emit("fixture", { ...props.launcher.snapshot, settings: { ...props.launcher.snapshot.settings, ...patch } });
  });
}
/** For sections that report their own failure: the status line keeps the retry. */
async function quietSave(patch: LauncherSettingsPatch) {
  try { await saveLauncherSettings(patch); } catch { /* The status line owns this failure. */ }
}
async function saveContent(content: NonNullable<LauncherPreferencesPatch["content"]>) {
  try {
    await performSave(async () => {
      if (launcherNative) await launcherNative.experience.updatePreferences({ content });
      else if (props.launcher) emit("fixture", { ...props.launcher.snapshot, preferences: { ...props.launcher.snapshot.preferences, content: { ...props.launcher.snapshot.preferences.content, ...content } } });
    });
  } catch { /* The status line owns this failure. */ }
}

const actionError = ref("");
const transferNote = ref("");
const PASTE_REFUSALS: Readonly<Record<LauncherSettingsPasteRefusal, string>> = {
  "not-settings": "The clipboard does not hold copied settings. Choose Copy settings on the other Mac first.",
  "other-version": "These settings come from a version of GWonMac that this one cannot read. Update both Macs, then copy again.",
  damaged: "The copied settings are incomplete or damaged. Copy them again.",
};
/** Copy settings and Paste settings say what happened in their own line; a failure uses the page's alert. */
async function copySettings() {
  transferNote.value = "";
  if (await run("Settings could not be copied.", () => launcherNative?.settings.copy())) {
    transferNote.value = "Settings copied. Send the text to your other Mac, copy it there, then choose Paste settings.";
  }
}
async function pasteSettings() {
  transferNote.value = "";
  let outcome: LauncherSettingsPasteOutcome | undefined;
  if (!await run("Settings could not be pasted.", async () => { outcome = await launcherNative?.settings.paste(); })) return;
  if (outcome?.status === "refused") actionError.value = PASTE_REFUSALS[outcome.reason];
  else if (outcome?.status === "applied") {
    const skipped = outcome.skipped.length;
    transferNote.value = skipped === 0 ? "Settings replaced."
      : `Settings replaced. ${skipped} copied ${skipped === 1 ? "setting that this version does not use was" : "settings that this version does not use were"} left out.`;
  }
}

async function run(message: string, action: () => Promise<unknown> | undefined) {
  actionError.value = "";
  try { await action(); return true; }
  catch { actionError.value = message; return false; }
}
const gameFilesInfo = ref<CacheInfo | null>(null);
const gameFilesLoading = ref(false);
async function loadGameFilesInfo() {
  if (!launcherNative) {
    gameFilesInfo.value = { bytes: 8_400_000_000, chunks: 4200, totalBytes: 9_100_000_000, totalChunks: 4550, freeBytes: 80_000_000_000, fullDownloadShortfall: 0 };
    return;
  }
  gameFilesLoading.value = true;
  await run("Game file details could not be loaded.", async () => { gameFilesInfo.value = await launcherNative.gameFiles.info(); });
  gameFilesLoading.value = false;
}
async function gameFilesAction(message: string, action: () => Promise<void> | undefined) {
  if (await run(message, action)) await loadGameFilesInfo();
}

/** Asks the Hub to open the launcher; the page says so when that fails. */
async function launch(target: SettingsTarget) {
  actionError.value = "";
  try { await props.openInLauncher?.(target); }
  catch { actionError.value = "The launcher could not open. Use Window › Show Launcher."; }
}

/** `moveFocus` is for programmatic opens; a click or key on a section button keeps the keyboard on that button. */
async function select(next: SettingsSection, moveFocus = false) {
  if (inLauncher(next)) { void launch({ section: next }); return; }
  if (!listed(next)) { emit("features", { section: next }); return; }
  query.value = "";
  searchOpen.value = false;
  // Leaving a section with a refused change reverts it, so the next section is not locked.
  status.leave();
  section.value = lastSection = next;
  emit("section", next);
  actionError.value = "";
  if (next === "game-files") void loadGameFilesInfo();
  await nextTick();
  revealActiveTab();
  if (!content.value) return;
  // Wide, the content column scrolls; narrow, the whole page does.
  content.value.scrollTop = 0;
  if (page.value) page.value.scrollTop = 0;
  if (!moveFocus) return;
  // A screen reader hears where it landed; Tab continues from the section's top.
  const heading = content.value.querySelector<HTMLElement>("h1");
  heading?.setAttribute("tabindex", "-1");
  heading?.setAttribute("data-focus-target", "");
  heading?.focus({ preventScroll: true });
}

/**
 * Shows a section and, when named, focuses its control: opens the disclosure that holds it,
 * scrolls it into view and marks it briefly (../reveal-setting.ts). A control the page does not
 * draw leaves the keyboard on the section heading. In the Hub, a Features target opens its
 * Feature page, where the catalog puts the control in view.
 */
async function open(target: SettingsTarget, takeFocus = true) {
  if (inLauncher(target.section)) { void launch(target); return; }
  if (!listed(target.section)) { emit("features", target); return; }
  await select(target.section, takeFocus);
  if (target.section === "features") { featuresTarget.value = { ...target }; return; }
  const root = content.value;
  if (!root) return;
  await nextTick();
  if (!target.control || !revealSetting(root, target.control, takeFocus)) {
    if (takeFocus) root.querySelector<HTMLElement>("h1")?.focus();
  }
}

/** The sections are a list: ↑ ↓ (and Home, End) move through them without wrapping. A section shown here opens as it is reached. */
function onNavKey(event: KeyboardEvent) {
  const buttons = [...nav.value?.querySelectorAll<HTMLButtonElement>("button") ?? []];
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  const move = current < 0 || event.isComposing ? null : navTarget(event, { index: current, count: buttons.length }, { page: buttons.length });
  if (!move) return;
  event.preventDefault();
  const next = buttons[move.index];
  if (!next || next === buttons[current]) return;
  const id = next.dataset.section as SettingsSection;
  if (!inLauncher(id)) next.click();
  next.focus();
}

/**
 * Narrow page: the tab row's search button swaps the tabs for the field. Wide, the toggle is not
 * displayed and the field always is, so nothing opens and Escape stays the Hub's Back.
 */
async function openSearch() {
  if (searchToggle.value && getComputedStyle(searchToggle.value).display !== "none") searchOpen.value = true;
  await nextTick();
  searchField.value?.focus();
}
async function closeSearch() {
  query.value = "";
  searchOpen.value = false;
  await nextTick();
  // Wide, the toggle is not displayed, so it refuses focus and the field keeps it.
  searchToggle.value?.focus();
}

/**
 * Narrow page: keeps the shown section's tab in view and marks each end of the row that hides
 * more tabs. Wide, the list does not scroll sideways, so neither changes anything.
 */
function revealActiveTab() {
  const row = nav.value;
  const tab = row?.querySelector<HTMLElement>("button.active");
  if (row && tab) {
    const bounds = row.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    if (box.left < bounds.left) row.scrollLeft -= bounds.left - box.left + 24;
    else if (box.right > bounds.right) row.scrollLeft += box.right - bounds.right + 24;
  }
  updateTabFades();
}
function updateTabFades() {
  const row = nav.value;
  if (!row) return;
  tabsClipped.value = { start: row.scrollLeft > 1, end: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 };
}

function onSearchKey(event: KeyboardEvent) {
  if (event.key === "Escape" && (query.value || searchOpen.value)) { event.preventDefault(); void closeSearch(); }
  else if (event.key === "Enter" && results.value[0]) { event.preventDefault(); void openResult(results.value[0].id); }
}
async function openResult(id: string) {
  await open(settingTarget(SETTINGS.find(candidate => candidate.id === id)!));
}

/**
 * Command-F finds a setting, as in macOS Settings. The page hears it on itself, because the Hub
 * stops keys at its panel before they reach the window; the window listener covers the launcher
 * when focus is outside the page. The first to act prevents the default, so it runs once.
 */
function onKey(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  if (event.key === "f" && event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); void openSearch().then(() => searchField.value?.select()); }
}

watch(query, () => { if (status.state.value === "saved") status.state.value = "idle"; });
watch(() => props.target, target => { if (target) void open(target); });
// The tab row's fades follow the page's width.
const tabRowSize = new ResizeObserver(() => revealActiveTab());
onMounted(() => {
  window.addEventListener("keydown", onKey);
  if (nav.value) tabRowSize.observe(nav.value);
  void open(props.target ?? { section: section.value }, props.mayTakeFocus?.() ?? true);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  tabRowSize.disconnect();
});
</script>

<template>
  <div class="settings-view" @keydown="onKey">
    <div class="settings-layout">
    <section ref="page" class="settings-page">
      <aside :class="{ 'search-open': searchOpen }">
        <button ref="searchToggle" type="button" class="icon-button search-toggle" aria-label="Search settings" @click="openSearch"><Search aria-hidden="true" /></button>
        <label class="settings-search">
          <Search aria-hidden="true" />
          <input ref="searchField" v-model="query" type="search" placeholder="Search settings" aria-label="Search settings" aria-controls="settings-content" @keydown="onSearchKey" />
          <button v-if="query" type="button" class="icon-button" aria-label="Clear search" @click="query = ''; searchField?.focus()"><X /></button>
        </label>
        <button type="button" class="text-link search-cancel" @click="closeSearch">Cancel</button>
        <nav ref="nav" aria-label="Settings sections" :class="{ 'clipped-start': tabsClipped.start, 'clipped-end': tabsClipped.end }" @keydown="onNavKey" @scroll.passive="updateTabFades">
        <div v-for="group in groups" :key="group.label" class="settings-nav-group" role="group" :aria-label="group.label">
          <h3>{{ group.label }}</h3>
          <button v-for="item in group.items" :key="item.id" :data-section="item.id" :aria-current="!query && section === item.id ? 'page' : undefined" :class="{ active: !query && section === item.id }" @click="select(item.id)"><component :is="icons[item.id]" aria-hidden="true" />{{ item.label }}<ArrowUpRight v-if="inLauncher(item.id)" class="opens-launcher" aria-label="opens the launcher" /></button>
        </div>
        </nav>
      </aside>
      <div class="settings-main">
        <div id="settings-content" ref="content" class="settings-content">
          <template v-if="query">
            <h1>Results</h1>
            <p v-if="results.length" class="section-intro" role="status">{{ results.length === 1 ? "1 setting" : `${results.length} settings` }} for “{{ query }}”. Choose one to go to it.</p>
            <p v-else class="section-intro" role="status">No setting matches. Try a word like memory, keys, chat or compass.</p>
            <ul v-if="results.length" class="settings-results">
              <li v-for="entry in results" :key="entry.id"><button @click="openResult(entry.id)"><span><strong>{{ entry.label }}</strong><small v-if="entry.detail">{{ entry.detail }}</small></span><small>{{ inLauncher(entry.section) ? `${settingPlace(entry)} (in the launcher)` : settingPlace(entry) }}</small></button></li>
            </ul>
          </template>
          <fieldset v-else :key="`${section}:${status.version.value}`" class="settings-fields" :disabled="locked" :aria-busy="status.state.value === 'saving'" @change.capture="status.identify" @click.capture="status.identify">
            <legend class="visually-hidden">Settings for every account</legend>
            <FeaturesView v-if="section === 'features'" v-model:feature="featurePage" :snapshot="featuresSnapshot" :native="native" :target="featuresTarget" :save="saveSettings" :perform-save="performSave" embedded @settings="open" />
            <template v-else-if="section === 'appearance'"><h1>Appearance</h1><AppearanceSettings :settings="snapshot.settings" :save="saveSettings" :stage="snapshot.features.stage" :shortcuts="snapshot.shortcuts" :perform-save="performSave" /></template>
            <GameSettings v-else-if="section === 'game'" :snapshot="snapshot" :save="quietSave" />
            <TexturePacksSettings v-else-if="section === 'texture-packs' && launcher" :texture-packs="launcher.snapshot.texturePacks" :perform-save="performSave" />
            <GameFilesSettings
              v-else-if="section === 'game-files' && launcher"
              :readiness="launcher.snapshot.readiness"
              :info="gameFilesInfo"
              :loading="gameFilesLoading"
              :repair="() => gameFilesAction('Game files could not be repaired.', () => launcherNative?.gameFiles.repair())"
              :pause="() => gameFilesAction('The download could not be paused.', () => launcherNative?.gameFiles.pauseDownload())"
              :resume="() => gameFilesAction('The download could not be resumed.', () => launcherNative?.gameFiles.resumeDownload())"
              :reset="() => run('Game files could not be reset.', () => launcherNative?.gameFiles.resetAndRestart()).then(() => undefined)"
            />
            <GeneralUpdateSettings
              v-else-if="section === 'updates' && launcher"
              :settings="launcher.snapshot.settings"
              :update="launcher.snapshot.appUpdate"
              :save="quietSave"
              :check="() => run('Could not check for updates.', () => launcherNative?.updates.check()).then(() => undefined)"
              :restart="() => run('The update could not be installed.', () => launcherNative?.updates.restartAndInstall()).then(() => undefined)"
              :open-releases="() => run('The link could not be opened.', () => launcherNative?.external.open('releases')).then(() => undefined)"
            />
            <HomeScreenSettings v-else-if="section === 'home' && launcher" :content="launcher.snapshot.preferences.content" :save="saveContent" />
            <template v-else-if="launcher">
              <h1>Advanced</h1>
              <div class="setting-group">
                <div class="setting-row" data-setting="openLogs"><span><strong>Open logs</strong><small>Show the log folder in Finder, for a bug report.</small></span><button class="secondary small" @click="run('Logs could not be opened.', () => launcherNative?.external.revealLogs())"><FileText />Open logs</button></div>
              </div>
              <h2 class="settings-subheading">Move settings to another Mac</h2>
              <div class="setting-group">
                <div class="setting-row" data-setting="copySettings"><span><strong>Copy settings</strong><small>Put your settings on the clipboard as text. Accounts and saved logins are not included.</small></span><button class="secondary small" @click="copySettings"><Copy />Copy settings</button></div>
                <div class="setting-row" data-setting="pasteSettings"><span><strong>Paste settings</strong><small>Replace your settings with ones copied on another Mac. You confirm before anything changes.</small></span><button class="secondary small" @click="pasteSettings"><ClipboardPaste />Paste settings</button></div>
              </div>
              <p v-if="transferNote" class="inline-message" role="status">{{ transferNote }}</p>
              <details class="settings-reset" data-setting="resetAllSettings"><summary>Reset all app settings</summary><p>Restores launcher and game preferences, Features, shortcuts, custom map styles and panel colors. Original textures will be selected. Accounts and game files are kept.</p><button class="danger-button small" @click="run('Settings could not be reset.', () => launcherNative?.settings.reset())">Reset all app settings…</button></details>
            </template>
            <p v-if="actionError" role="alert" class="inline-message">{{ actionError }}</p>
          </fieldset>
        </div>
        <SaveStatus class="settings-status" :status="status" />
      </div>
    </section>
    </div>
    <div v-if="!launcher" ref="modalHost"></div>
  </div>
</template>
