<script setup lang="ts">
/**
 * The bar under every page: one line with the most urgent thing to know and its one action, the
 * account picker, and Play. A failure comes first, then what keeps the game from starting, then
 * an account that stopped, then updates, an older client and the background download.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AlertTriangle, Check, ChevronDown, Clock3, Play, RotateCcw, Settings, Users, Wrench, X } from "lucide-vue-next";
import type { LauncherSnapshot } from "@shared/launcher-contracts";
import type { ProfileId } from "@shared/multiple-accounts";
import { launchLabel, profileStatus } from "../launcher-view-model";
import { backgroundDownloadPresentation, playableNoticePresentation, repairReason } from "../update-game-files-copy";

const props = defineProps<{
  snapshot: LauncherSnapshot;
  selected: readonly ProfileId[];
  busy: boolean;
  operationError?: string;
  updateDismissed?: boolean;
  viewingGameFiles?: boolean;
}>();
const emit = defineEmits<{
  toggle: [id: ProfileId];
  show: [id: ProfileId];
  play: [id: ProfileId];
  cancel: [id: ProfileId];
  action: [];
  manage: [];
  gameFiles: [];
  /** Checks the game files and starts the newest client again; main restarts the launcher for it. */
  repair: [];
  dismissError: [];
  dismissUpdate: [];
  installUpdate: [];
}>();
const pickerOpen = ref(false);
const pickerWrap = ref<HTMLElement | null>(null);
const pickerButton = ref<HTMLButtonElement | null>(null);

const visibleProfiles = computed(() => props.snapshot.profiles.filter((profile) => !profile.archived));
const selectedProfiles = computed(() => visibleProfiles.value.filter((profile) => props.selected.includes(profile.id)));
const selectionSummary = computed(() => selectedProfiles.value.length === 1
  ? selectedProfiles.value[0]!.name
  : `${selectedProfiles.value.length} selected`);
const closedSelected = computed(() => selectedProfiles.value.filter((profile) => profile.state !== "running"));
const repairNeeded = computed(() => props.snapshot.readiness.state === "repair-required");
const waiting = computed(() => selectedProfiles.value.some((profile) => profile.state === "queued"));
const starting = computed(() => selectedProfiles.value.some((profile) => profile.state === "opening" || profile.state === "checking"));
const label = computed(() => launchLabel(selectedProfiles.value, props.snapshot.readiness));
const disabled = computed(() => (
  props.busy
  || starting.value
  || props.selected.length === 0
  || (
    !repairNeeded.value
    && closedSelected.value.length === 0
    && selectedProfiles.value.length > 1
  )
));
type StatusAction = "game-files" | "install-update" | "retry-client" | "retry-account";
type StatusTone = "ready" | "working" | "warning" | "danger";
interface OperationalStatus {
  readonly title: string;
  readonly detail?: string;
  readonly tone: StatusTone;
  readonly icon: typeof Check;
  readonly action?: StatusAction;
  readonly actionLabel?: string;
  readonly dismiss?: "error" | "update";
  readonly progress?: number;
}

const operationalStatus = computed<OperationalStatus>(() => {
  if (props.operationError) {
    return {
      title: props.operationError,
      tone: "danger",
      icon: AlertTriangle,
      dismiss: "error",
    };
  }

  const readiness = props.snapshot.readiness;
  if (readiness.state === "repair-required") {
    return {
      title: "Game files need repair",
      detail: repairReason(readiness.reason),
      tone: "danger",
      icon: AlertTriangle,
    };
  }
  if (readiness.state === "preparing") {
    const progress = readiness.progress.total > 0
      ? Math.min(100, Math.round((readiness.progress.received / readiness.progress.total) * 100))
      : undefined;
    return {
      title: progress === undefined ? "Preparing Guild Wars" : `Preparing Guild Wars, ${progress}%`,
      detail: readiness.progress.label,
      tone: "working",
      icon: Clock3,
      action: "game-files",
      actionLabel: "View download",
      ...(progress === undefined ? {} : { progress }),
    };
  }

  const failed = visibleProfiles.value.find((profile) => profile.state === "failed");
  if (failed) {
    return {
      title: `${failed.name}: ${profileStatus(failed)}`,
      detail: "Your account and saved files are kept.",
      tone: "warning",
      icon: AlertTriangle,
      action: "retry-account",
      actionLabel: "Retry",
    };
  }

  if (props.snapshot.appUpdate.phase === "ready" && !props.updateDismissed) {
    return {
      title: "GWonMac update ready",
      detail: "Restart when you are finished playing.",
      tone: "working",
      icon: RotateCcw,
      action: "install-update",
      actionLabel: "Restart and update",
      dismiss: "update",
    };
  }

  const playableNotice = playableNoticePresentation(readiness);
  if (playableNotice) {
    return {
      title: playableNotice.title,
      detail: playableNotice.detail,
      tone: "warning",
      icon: AlertTriangle,
      ...(playableNotice.retry ? { action: "retry-client" as const, actionLabel: "Try the new version" } : {}),
    };
  }

  const download = readiness.state === "playable" ? readiness.backgroundDownload : null;
  const downloadCopy = download ? backgroundDownloadPresentation(download) : null;
  if (download && downloadCopy) {
    const progress = download.status === "running" && download.total > 0
      ? Math.min(100, Math.round((download.received / download.total) * 100))
      : undefined;
    return {
      ...downloadCopy,
      tone: download.status === "failed" ? "warning" : "working",
      icon: download.status === "failed" ? AlertTriangle : Clock3,
      action: "game-files",
      actionLabel: download.status === "failed" ? "Review download" : "View download",
      ...(progress === undefined ? {} : { progress }),
    };
  }

  return {
    title: "Ready to play",
    tone: "ready",
    icon: Check,
  };
});

function runStatusAction(action: StatusAction) {
  if (action === "game-files") emit("gameFiles");
  else if (action === "retry-client") emit("repair");
  else if (action === "retry-account") emit("play", visibleProfiles.value.find((profile) => profile.state === "failed")!.id);
  else emit("installUpdate");
}

function dismissStatus(kind: "error" | "update") {
  if (kind === "error") emit("dismissError");
  else emit("dismissUpdate");
}

function closePicker(restoreFocus = true) {
  if (!pickerOpen.value) return;
  pickerOpen.value = false;
  if (restoreFocus) requestAnimationFrame(() => pickerButton.value?.focus());
}

function onPointerDown(event: PointerEvent) {
  if (pickerOpen.value && !pickerWrap.value?.contains(event.target as Node)) closePicker(false);
}

function onFocusIn(event: FocusEvent) {
  if (pickerOpen.value && !pickerWrap.value?.contains(event.target as Node)) closePicker(false);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !pickerOpen.value) return;
  event.preventDefault();
  closePicker();
}

function manage() {
  closePicker(false);
  emit("manage");
}

watch(pickerOpen, async (open) => {
  if (!open) return;
  await nextTick();
  pickerWrap.value?.querySelector<HTMLElement>('[role="checkbox"]:not(:disabled), .profile-action:not(:disabled)')?.focus();
});

onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown);
  document.removeEventListener("focusin", onFocusIn);
  document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <footer class="launchbar">
    <div class="readiness" :class="`status-${operationalStatus.tone}`" :role="operationalStatus.tone === 'danger' ? 'alert' : 'status'" :aria-live="operationalStatus.tone === 'danger' ? 'assertive' : 'polite'">
      <span class="status-icon" aria-hidden="true"><component :is="operationalStatus.icon" /></span>
      <div class="status-copy">
        <strong>{{ operationalStatus.title }}</strong>
        <small v-if="operationalStatus.detail">{{ operationalStatus.detail }}</small>
        <progress v-if="operationalStatus.progress !== undefined" :value="operationalStatus.progress" max="100" :aria-label="`${operationalStatus.progress}% complete`" />
      </div>
      <div v-if="operationalStatus.action || operationalStatus.dismiss" class="status-actions">
        <button v-if="operationalStatus.dismiss === 'update'" class="quiet small" @click="dismissStatus('update')">Later</button>
        <button v-if="operationalStatus.action" class="secondary small" @click="runStatusAction(operationalStatus.action)">{{ operationalStatus.actionLabel }}</button>
        <button v-if="operationalStatus.dismiss === 'error'" class="icon-button" aria-label="Dismiss error" @click="dismissStatus('error')"><X /></button>
      </div>
    </div>
    <div ref="pickerWrap" class="picker-wrap">
      <button ref="pickerButton" class="account-picker" :class="{ expanded: pickerOpen }" :aria-label="`Choose accounts, ${selectionSummary}`" :aria-expanded="pickerOpen" aria-controls="profile-picker" @click="pickerOpen = !pickerOpen"><Users /><span aria-hidden="true"><small>Accounts</small><strong :title="selectionSummary">{{ selectionSummary }}</strong></span><ChevronDown aria-hidden="true" /></button>
      <div v-if="pickerOpen" id="profile-picker" class="profile-picker" role="group" aria-label="Choose accounts">
        <div class="picker-heading"><strong>Accounts</strong><span>Play opens the selected accounts. At least one stays selected.</span></div>
        <div class="profile-list">
          <div v-for="profile in visibleProfiles" :key="profile.id" class="profile-choice" :class="{ selected: selected.includes(profile.id) }">
            <button class="profile-toggle" role="checkbox" :disabled="selected.length === 1 && selected.includes(profile.id)" :aria-checked="selected.includes(profile.id)" :aria-label="`Select ${profile.name}`" @click="emit('toggle', profile.id)">
              <span aria-hidden="true" class="checkbox" :class="{ checked: selected.includes(profile.id) }" />
              <span class="profile-copy"><b>{{ profile.name }}</b><small><span v-if="profile.state === 'running'" class="profile-open-dot" aria-hidden="true" />{{ profileStatus(profile) }}</small></span>
            </button>
            <button v-if="profile.state === 'running'" class="secondary small profile-action" :aria-label="`Show ${profile.name}`" @click="emit('show', profile.id)">Show</button>
            <button v-else-if="profile.state === 'ready' || profile.state === 'failed'" class="secondary small profile-action" :disabled="busy || repairNeeded" :aria-label="`${profile.state === 'failed' ? 'Retry' : 'Play'} ${profile.name}`" @click="emit('play', profile.id)">
              <RotateCcw v-if="profile.state === 'failed'" aria-hidden="true" /><Play v-else aria-hidden="true" />{{ profile.state === 'failed' ? 'Retry' : 'Play' }}
            </button>
            <button v-else-if="profile.state === 'queued'" class="secondary small profile-action" :aria-label="`Cancel waiting for ${profile.name}`" @click="emit('cancel', profile.id)"><X aria-hidden="true" />Cancel</button>
            <button v-else class="secondary small profile-action profile-waiting" disabled :aria-label="`${profile.name}: ${profileStatus(profile)}`"><Clock3 aria-hidden="true" />Opening</button>
          </div>
        </div>
        <button class="manage" @click="manage"><Settings aria-hidden="true" />Manage accounts</button>
      </div>
    </div>
    <button v-if="!viewingGameFiles || !repairNeeded" class="primary launch" :disabled="disabled" @click="emit('action')"><Wrench v-if="repairNeeded" /><X v-else-if="waiting" /><Play v-else />{{ label }}</button>
  </footer>
</template>
