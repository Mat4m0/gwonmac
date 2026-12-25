<script setup lang="ts">
/**
 * The Features catalog: the switch for all Features, one row per Feature grouped by what the player
 * is doing, and each Feature's page. The launcher draws it as its Features tab; the Hub draws it
 * as the Features section of its Settings page (`embedded`). Statuses come from resolve through
 * ../features.ts; switches and options write through the host's bridge, or, in a browser preview,
 * change the shown fixture. Every write goes through one save status (../save-status.ts): the
 * host's when it passes `performSave`, else the tab's own, drawn at the bottom of the page.
 */
import { computed, nextTick, ref, watch } from "vue";
import { Search } from "lucide-vue-next";
import { featureSettingText, type FeatureId } from "@shared/feature-contracts";
import type { LauncherExternalLink, LauncherFeedback, LauncherSnapshot } from "@shared/launcher-contracts";
import type { SettingsTarget } from "@shared/settings-catalogue";
import type { InGameNative, InGamePatch, InGameSettings } from "../settings-host";
import {
  CARD_FEATURES,
  cardsAt,
  badgeOf,
  changelogOf,
  featureStatus,
  groupCards,
  FEATURE_GROUPS,
  featureStageLabel,
  pageOf,
  partsOf,
  launcherFeatureState,
  type CardFeature,
  type FeatureFilter,
  type SwitchChange,
} from "../features";
import { showsReason, switchOf, SWITCH_FEATURES } from "@shared/feature-status";
import { fixtureFacts } from "../fixtures";
import { revealSetting } from "../reveal-setting";
import { useSaveStatus, type PerformSave } from "../save-status";
import FeatureArt from "./FeatureArt.vue";
import FeaturePage from "./FeaturePage.vue";
import FeatureSwitch from "./FeatureSwitch.vue";
import SaveStatus from "./SaveStatus.vue";

/** What the catalog reads: the launcher's snapshot, or the Hub's bounded copy (app/shared/hub-settings.ts). */
export type FeaturesSnapshot = Pick<LauncherSnapshot, "tools" | "features" | "shortcuts"> & Readonly<{
  settings: InGameSettings;
  appVersion: string;
  /** A game window is open, so the launcher cannot restart. Always true in the Hub. */
  gamesOpen: boolean;
}>;
/** Browser preview only: what a change would have saved. */
export type FeaturesFixtureChange = Partial<Pick<LauncherSnapshot, "tools" | "features">> & Readonly<{ settings?: InGamePatch }>;

const props = withDefaults(defineProps<{
  snapshot: FeaturesSnapshot;
  native: InGameNative | undefined;
  /** Where to open; a new object opens it again, even at the same control. */
  target?: SettingsTarget | null;
  /** Saves an option; absent: through `native`, or the fixture. */
  save?: ((patch: InGamePatch) => Promise<void>) | undefined;
  /** Wraps every bridge write, so the host's status line can report it; absent: the tab reports its own. */
  performSave?: PerformSave | undefined;
  /** Drawn inside the Hub's Settings page. */
  embedded?: boolean;
  /** Sends a Feature page's feedback; absent (the Hub): the page has no Feedback tab. */
  sendFeedback?: ((feedback: LauncherFeedback) => Promise<void>) | undefined;
}>(), { target: null, save: undefined, performSave: undefined, embedded: false, sendFeedback: undefined });
const feature = defineModel<FeatureId | null>("feature", { default: null });
const emit = defineEmits<{
  /** Browser preview only: the change, for the host to show. */
  fixture: [change: FeaturesFixtureChange];
  settings: [target: SettingsTarget];
  external: [kind: LauncherExternalLink];
  url: [url: string];
  link: [actionId: string];
}>();

const query = ref("");
const filter = ref<FeatureFilter>("all");
/** Restart launcher is not a save: its failure has a line of its own. */
const restartError = ref("");
const page = ref<HTMLElement | null>(null);
const pageView = ref<InstanceType<typeof FeaturePage> | null>(null);
const searchField = ref<HTMLInputElement | null>(null);
/** The tab's own save status, when the host has none. Its controls show the saved value, so it has no Revert. */
const ownStatus = props.performSave ? null : useSaveStatus({ keepsChange: false, root: page });
const performSave: PerformSave = props.performSave ?? ownStatus!.performSave;
function identify(event: Event) { ownStatus?.identify(event); }

const tools = computed(() => props.snapshot.tools);
const state = computed(() => launcherFeatureState(props.snapshot.features));
/** The stage this build shows (app/shared/release.ts): a Feature or option with a later one is not in this release. */
const stage = computed(() => props.snapshot.features.stage);
const cards = computed(() => cardsAt(stage.value));
const statuses = computed(() => new Map(SWITCH_FEATURES.map((each) => [each.id, featureStatus(each, state.value, tools.value)])));
const statusOf = (each: CardFeature) => statuses.value.get(each.id)!;
const badges = computed(() => new Map(CARD_FEATURES.map((each) => [each.id, badgeOf(changelogOf(each), props.snapshot.appVersion)])));
const groups = computed(() => groupCards(filter.value, query.value, (each) => statusOf(each).checked, stage.value));
const onCount = computed(() => cards.value.filter((each) => statusOf(each).checked).length);
const filters = computed(() => [
  { id: "all", name: "All" },
  { id: "on", name: `On (${onCount.value})` },
  ...FEATURE_GROUPS,
]);
/** A part's page is the page of the Feature it runs with (Progress → Travel). */
const shown = computed(() => feature.value === null ? null : cards.value.find((each) => each.id === pageOf(feature.value!)) ?? null);
const shownParts = computed(() => shown.value ? partsOf(shown.value, stage.value).map((part) => ({ feature: part, status: statusOf(part) })) : []);

/** The launch mode, `gwonmacTools`: off is the plain game, which keeps every Feature's own choice. */
const USE_FEATURES = featureSettingText("gwonmacTools");
const plain = computed(() => !tools.value.configured);
/** Turned on in this launcher session: Features load after a launcher restart. */
const waitingForRestart = computed(() => tools.value.configured && !tools.value.loaded);
const gamesOpen = computed(() => props.snapshot.gamesOpen);
/** Only the launcher can restart itself; a browser preview pretends it can. */
const canRestart = computed(() => !props.native || props.native.tools.restartToApply !== undefined);
/** Said only when the player has something to know or do. */
const modeStatus = computed(() => plain.value
  ? "Every Feature is off. Your choice for each one is kept."
  : waitingForRestart.value
    ? gamesOpen.value && canRestart.value
      ? "Close every game window, then restart the launcher to load Features."
      : "Restart the launcher to load Features."
    : "");

/** One bridge write, reported by the save status. */
async function write(action: () => Promise<unknown>) {
  await performSave(action);
}
/** Moves saved switches through the bridge, or changes the preview's fixture. */
async function apply(changes: readonly SwitchChange[]) {
  const native = props.native;
  if (native) {
    for (const change of changes) await write(() => native.tools.setFeature(change));
    return;
  }
  const features = { ...props.snapshot.tools.features };
  for (const { tool, enabled } of changes) features[tool] = { enabled };
  showFixture({ ...props.snapshot.tools, features });
}
/** Browser preview only: the fixture with these switches, and the facts main would send for them. */
function showFixture(tools: LauncherSnapshot["tools"]) {
  emit("fixture", { tools, features: fixtureFacts(tools, props.snapshot.features.features) });
}
async function attempt(action: () => Promise<unknown>) {
  try { await action(); } catch { /* The save status reports it and offers Retry. */ }
}

async function toggle(each: CardFeature, on: boolean) {
  // A Feature that needs another reads "Needs X" and offers "Turn on X" (resolve's reason).
  if (statusOf(each).locked) return;
  await attempt(() => apply([{ tool: switchOf(each), enabled: on }]));
}

async function useFeatures(on: boolean) {
  await attempt(async () => {
    const native = props.native;
    if (native) { await write(() => native.tools.setMasterEnabled(on)); return; }
    showFixture({ ...props.snapshot.tools, configured: on, restartRequired: on !== props.snapshot.tools.loaded });
  });
}
async function restart() {
  restartError.value = "";
  try { await props.native?.tools.restartToApply?.(); }
  catch { restartError.value = "The launcher could not restart. Try again."; }
}
async function saveSettings(patch: InGamePatch) {
  if (props.save) await props.save(patch);
  else if (props.native) { const native = props.native; await write(() => native.settings.update(patch)); }
  else emit("fixture", { settings: patch });
}

/** Opens a Feature page and puts the keyboard on its title; back returns it to the card. */
let returnTo: FeatureId | null = null;
async function open(id: FeatureId) {
  returnTo = feature.value ?? id;
  feature.value = id;
}
watch(feature, async (next, previous) => {
  ownStatus?.leave();
  await nextTick();
  if (page.value) page.value.scrollTop = 0;
  if (next) page.value?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  else if (previous) page.value?.querySelector<HTMLElement>(`[data-feature="${returnTo ?? previous}"] .card-link`)?.focus();
});

/** Opens the target's Feature page (or the catalog) and puts its control in view. */
async function reveal(target: SettingsTarget) {
  if ((target.feature ?? null) !== feature.value) {
    returnTo = target.feature ?? feature.value;
    feature.value = target.feature ?? null;
  }
  await nextTick();
  // An option lives on the page's Settings tab; the header switch is on every tab.
  if (target.control && !target.control.startsWith("tool:")) pageView.value?.show("settings");
  await nextTick();
  await nextTick();
  if (page.value && target.control) revealSetting(page.value, target.control, true);
}
watch(() => props.target, (target) => { if (target) void reveal(target); }, { immediate: true });

function clearSearch() {
  query.value = "";
  filter.value = "all";
  searchField.value?.focus();
}
function onSearchKey(event: KeyboardEvent) {
  if (event.key === "Escape" && query.value) { event.preventDefault(); query.value = ""; }
}
</script>

<template>
  <section ref="page" class="features-page" :class="{ page: !embedded }" @change.capture="identify" @click.capture="identify">
    <FeaturePage
      v-if="shown"
      :feature="shown"
      :status="statusOf(shown)"
      :parts="shownParts"
      :settings="snapshot.settings"
      :shortcuts="snapshot.shortcuts"
      :api="native?.tools"
      :save="saveSettings"
      :perform-save="performSave"
      :app-version="snapshot.appVersion"
      :stage="stage"
      :embedded="embedded"
      :send-feedback="sendFeedback"
      ref="pageView"
      @back="feature = null"
      @toggle="toggle(shown, $event)"
      @turn-on="toggle($event, true)"
      @open="open"
      @settings="emit('settings', $event)"
      @external="emit('external', $event)"
      @url="emit('url', $event)"
      @link="emit('link', $event)"
    />
    <div v-else class="catalog">
      <div class="page-head">
        <div>
          <h1>Features</h1>
          <p>Optional additions to the official game. Each one runs only on Guild Wars builds that GWonMac has checked.</p>
        </div>
        <label class="catalog-search">
          <Search aria-hidden="true" />
          <span class="visually-hidden">Search Features</span>
          <input ref="searchField" v-model="query" class="search-field" type="search" placeholder="Search Features" @keydown="onSearchKey" />
        </label>
      </div>

      <div class="mode-row" data-setting="gwonmacTools">
        <span class="mode-copy">
          <strong>{{ USE_FEATURES.label }}</strong>
          <small id="mode-help">{{ USE_FEATURES.help }}</small>
          <small class="mode-status" role="status">{{ modeStatus }}</small>
        </span>
        <button v-if="waitingForRestart && canRestart" class="primary small" :disabled="gamesOpen" @click="restart">Restart launcher</button>
        <FeatureSwitch :checked="!plain" :label="USE_FEATURES.label" describedby="mode-help" @change="useFeatures" />
      </div>

      <div class="catalog-tools">
        <div class="filters" role="group" aria-label="Show Features">
          <template v-for="(each, index) in filters" :key="each.id">
            <span v-if="index === 2" class="filter-divider" aria-hidden="true"></span>
            <button class="pill" :aria-pressed="filter === each.id" @click="filter = each.id">{{ each.name }}</button>
          </template>
        </div>
      </div>

      <section v-for="group in groups" :key="group.id" class="feature-group" :aria-labelledby="`group-${group.id}`">
        <h2 :id="`group-${group.id}`">{{ group.name }} <span>{{ group.features.length }}</span></h2>
        <div class="feature-grid">
          <article v-for="each in group.features" :key="each.id" :data-feature="each.id" class="feature-row">
            <FeatureArt :feature="each" variant="tile" />
            <div class="row-copy">
              <h3><button class="card-link" @click="open(each.id)">{{ each.name }}</button><span v-if="badges.get(each.id)" class="chip accent">{{ badges.get(each.id) }}</span><span v-if="featureStageLabel(each)" class="chip">{{ featureStageLabel(each) }}</span></h3>
              <p class="summary">{{ each.summary }}</p>
              <p v-if="showsReason(statusOf(each)) && !plain" :id="`reason-${each.id}`" class="reason" :class="statusOf(each).tone">{{ statusOf(each).text }}</p>
            </div>
            <FeatureSwitch :checked="statusOf(each).checked" :label="each.name" :locked="statusOf(each).locked" :describedby="plain ? 'mode-help' : showsReason(statusOf(each)) ? `reason-${each.id}` : undefined" @change="toggle(each, $event)" />
          </article>
        </div>
      </section>

      <div v-if="groups.length === 0" class="no-results">
        <h2>{{ query.trim() ? `No Feature matches “${query.trim()}”` : "No Feature is on yet" }}</h2>
        <p>{{ query.trim() ? "Try another word, or look through all Features." : "Turn on a Feature from All to see it here." }}</p>
        <button class="secondary" @click="clearSearch">Show all Features</button>
      </div>

      <p v-if="!embedded" class="suggest">Missing something you used on Windows? <button class="text-link" @click="emit('external', 'featureRequest')">Suggest a Feature</button></p>
    </div>

    <p v-if="restartError" class="inline-message features-alert" role="alert">{{ restartError }}</p>
    <SaveStatus v-if="ownStatus" class="features-status" :status="ownStatus" :idle-note="false" />
  </section>
</template>

<style scoped>
.features-page { display: flex; flex-direction: column; }
.catalog { width: 100%; display: flex; flex-direction: column; gap: 20px; }
/* The Hub's Settings page has no launcher page styles, so the head carries its own. */
.catalog .page-head { min-width: 0; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: end; gap: 24px; margin-bottom: 0; }
.catalog .page-head h1 { margin: 0 0 6px; }
.catalog .page-head p { margin: 0; max-width: 620px; font-size: var(--fs-md); text-wrap: pretty; }
.catalog-search { position: relative; flex: 0 1 280px; display: block; }
.catalog-search svg { position: absolute; left: 11px; top: 50%; width: 16px; height: 16px; color: var(--muted); transform: translateY(-50%); pointer-events: none; }
/* Must outweigh style.css's field rule (four :not() tests), whose padding would cover the icon. */
.catalog .catalog-search input.search-field[type="search"] { height: 36px; padding: 0 12px 0 34px; font-size: var(--fs-sm); }

.mode-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; padding: 12px 16px; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--surface-row); }
.mode-copy { flex: 1 1 320px; display: grid; gap: 2px; }
.mode-copy strong { font-size: var(--fs-md); font-weight: 600; }
.mode-copy small { color: var(--muted); font-size: var(--fs-sm); }
.mode-copy .mode-status { color: var(--warning); }
.mode-copy .mode-status:empty { display: none; }

.catalog-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; padding-bottom: 13px; border-bottom: 1px solid var(--line); }
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-right: auto; }
.filter-divider { width: 1px; height: 16px; margin: 0 6px; background: var(--line); }
.feature-group { display: flex; flex-direction: column; gap: 12px; }
.feature-group h2 { margin: 4px 0 0; font-size: var(--fs-body); font-weight: 600; }
.feature-group h2 span { margin-left: 6px; color: var(--muted); font-size: var(--fs-sm); font-weight: 400; }
.feature-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 8px; }

/* The Feature's name is its link; its hit area covers the row, under the switch. */
.feature-row { position: relative; min-width: 0; display: flex; align-items: flex-start; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--surface-row); transition: border-color .15s ease, background-color .15s ease; }
.feature-row:hover { border-color: var(--line-strong); background: var(--surface-raised); }
.feature-row:has(.card-link:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }
.card-link { padding: 0; color: inherit; font: inherit; text-align: left; }
.card-link::after { content: ""; position: absolute; inset: 0; }
/* A pressed button scales, and a transform or filter would shrink the cover to the name, so the release misses it. */
.card-link:active { transform: none; filter: none; }
.card-link:focus-visible { outline: none; }
.row-copy { flex: 1 1 auto; min-width: 0; display: grid; gap: 3px; }
.row-copy h3 { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; font-size: var(--fs-md); font-weight: 600; line-height: 1.4; }
.row-copy .chip { padding: 1px 8px; font-weight: 500; }
.summary { margin: 0; color: var(--muted); font-size: var(--fs-sm); line-height: 1.45; }
.reason { margin: 2px 0 0; font-size: var(--fs-xs); line-height: 1.4; }
.reason.muted { color: var(--muted); }
.reason.warning { color: var(--warning); }
.dot { display: inline-block; width: 6px; height: 6px; margin-left: 7px; border-radius: var(--radius-pill); background: var(--gold); vertical-align: middle; }

.no-results { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 32px 0; }
.no-results h2 { margin: 0; font-size: var(--fs-lg); font-weight: 600; }
.no-results p { margin: 0; font-size: var(--fs-md); }
.suggest { margin: 8px 0 0; padding-top: 16px; border-top: 1px solid var(--line); font-size: var(--fs-sm); }
.suggest .text-link { padding: 0; font-size: inherit; }
.features-alert { position: sticky; bottom: 0; margin: 16px 0 0; }
/* The tab's save status: a bar at the end of the page. Only a failure, which needs Retry, is pinned
   to the bottom; a pinned "Saved" note would cover the last controls on the page. */
.features-page .features-status { margin: 16px 0 0; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--surface-solid); font-size: var(--fs-sm); }
.features-page .features-status.save-failed { position: sticky; bottom: 0; background: linear-gradient(var(--danger-tint), var(--danger-tint)), var(--surface-solid); }
.features-page .features-status.save-idle { margin: 0; padding: 0; border: 0; }
@media (prefers-reduced-motion: reduce) {
  .feature-row { transition: none; }
}
@media (max-width: 760px) {
  .count { display: none; }
}
</style>
