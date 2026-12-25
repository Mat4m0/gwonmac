<script setup lang="ts">
/**
 * A list of news stories with source filters: Home shows the latest few under its own heading,
 * the News tab shows all of them. It says when the stories are saved ones (offline) and why the
 * list is empty: still loading, no stories yet, or none that match the filter.
 */
import { computed, ref } from "vue";
import { ChevronRight, ExternalLink, SlidersHorizontal } from "lucide-vue-next";
import type { LauncherNewsState, LauncherNewsStory, LauncherNewsSource } from "@shared/launcher-contracts";
import NewsSourceMark from "./NewsSourceMark.vue";

const props = withDefaults(defineProps<{ news: LauncherNewsState; heading?: boolean; limit?: number }>(), { heading: true });
const emit = defineEmits<{ select: [story: LauncherNewsStory]; settings: []; all: [] }>();
const filter = ref<"all" | LauncherNewsSource>("all");
const filters = [
  { id: "all", label: "All" },
  { id: "game", label: "Game" },
  { id: "event", label: "Events" },
  { id: "launcher", label: "GWonMac" },
] as const;
const matching = computed(() => filter.value === "all" ? props.news.stories : props.news.stories.filter((story) => story.source === filter.value));
const visible = computed(() => props.limit ? matching.value.slice(0, props.limit) : matching.value);
const sourceLabel: Record<LauncherNewsSource, string> = { game: "Guild Wars", event: "Event", launcher: "GWonMac" };
function shortDate(value: string): string { return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" }); }
</script>

<template>
  <div v-if="heading" class="news-panel-head">
    <div><h2>Latest news</h2><span v-if="news.status === 'offline'" class="offline-note">Offline, showing saved news</span></div>
    <button class="quiet small" @click="emit('settings')"><SlidersHorizontal />Customize</button>
  </div>
  <p v-if="!heading && news.status === 'offline'" class="offline-note page-offline-note">Offline, showing saved news</p>
  <div class="news-filters" role="group" aria-label="Filter news">
    <button v-for="item in filters" :key="item.id" class="pill" :aria-pressed="filter === item.id" @click="filter = item.id">{{ item.label }}</button>
  </div>
  <div v-if="news.status === 'loading' && news.stories.length === 0" class="news-status" role="status"><span class="news-spinner" />Checking for news…</div>
  <div v-else-if="news.stories.length === 0" class="news-status">{{ news.status === "offline" ? "No news yet. Connect to the internet to refresh your news." : "No news yet." }}</div>
  <div v-else-if="visible.length === 0" class="news-status">No news matches this filter.</div>
  <div v-else class="news-feed-list">
    <button v-for="story in visible" :key="story.id" class="news-row" @click="emit('select', story)">
      <span class="story-source" :class="`source-${story.source}`"><NewsSourceMark :source="story.source" /><span class="source-name">{{ sourceLabel[story.source] }}<small v-if="story.channel === 'beta'" class="chip accent">Beta</small></span></span>
      <span class="story-copy"><strong>{{ story.title }}</strong><span>{{ story.summary }}</span></span>
      <time :datetime="story.publishedAt">{{ shortDate(story.publishedAt) }}</time>
      <ExternalLink v-if="story.action === 'external'" class="row-action" aria-hidden="true" />
      <ChevronRight v-else class="row-action" aria-hidden="true" />
    </button>
  </div>
  <button v-if="limit && matching.length > limit" class="secondary load-more" @click="emit('all')">All news</button>
</template>

<style scoped>
.news-panel-head { display: flex; align-items: center; justify-content: space-between; margin-right: -12px; padding-bottom: 10px; }
.news-panel-head h2 { margin: 0; font-size: 20px; }
.news-panel-head > div { display: flex; align-items: baseline; gap: 10px; }
.offline-note { color: var(--muted); font-size: var(--fs-xs); }
.page-offline-note { margin: 0 0 10px; }
.news-filters { display: flex; gap: 5px; padding-bottom: 13px; border-bottom: 1px solid var(--line); }
.news-feed-list { display: grid; }
.news-row { position: relative; display: grid; grid-template-columns: 118px minmax(0, 1fr) auto; gap: 14px; width: 100%; padding: 18px 3px; color: inherit; text-align: left; background: transparent; border-bottom: 1px solid var(--line); }
.news-row:hover, .news-row:focus-visible { background: var(--surface-hover); }
.story-source { align-self: start; display: flex; align-items: flex-start; gap: 8px; color: var(--text-soft); font-size: var(--fs-xs); font-weight: 600; line-height: 20px; }
.story-source small { display: flex; margin-top: 2px; padding: 0 7px; font-size: var(--fs-xs); line-height: 18px; }
.story-copy { display: grid; gap: 5px; min-width: 0; }
.story-copy strong { color: var(--text); font-size: var(--fs-md); line-height: 1.25; }
.story-copy > span { display: -webkit-box; overflow: hidden; color: var(--muted); font-size: var(--fs-xs); line-height: 1.45; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.news-row time { padding-right: 30px; color: var(--muted); font-size: var(--fs-xs); white-space: nowrap; }
.row-action { position: absolute; right: 4px; top: 18px; width: 15px; height: 15px; color: var(--muted); }
.news-row:hover .row-action { color: var(--gold-text); }
.news-status { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 180px; color: var(--muted); }
.news-spinner { width: 14px; height: 14px; border: 2px solid var(--line); border-top-color: var(--gold); border-radius: 50%; animation: news-spin .8s linear infinite; }
@keyframes news-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .news-spinner { animation: none; } }
@media (max-width: 720px) { .news-row { grid-template-columns: 22px minmax(0, 1fr); }.source-name { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }.news-row time { display: none; } }
</style>
