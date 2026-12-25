<script setup lang="ts">
/** The Accounts page: which accounts Play opens, each account's state and its own Play, and the archived ones. */
import { computed } from "vue";
import { Pencil, Play, Plus, RotateCcw } from "lucide-vue-next";
import type { LauncherProfileSummary, LauncherReadiness } from "@shared/launcher-contracts";
import type { ProfileId } from "@shared/multiple-accounts";
import { profileStatus } from "../launcher-view-model";
import { PROFILE_ICONS } from "../profile-icons";

const props = defineProps<{
  profiles: readonly LauncherProfileSummary[];
  selected: readonly ProfileId[];
  readiness: LauncherReadiness;
}>();
const activeProfiles = computed(() => props.profiles.filter(profile => !profile.archived));
const emit = defineEmits<{
  add: [];
  toggle: [id: ProfileId];
  customize: [profile: LauncherProfileSummary];
  show: [id: ProfileId];
  play: [id: ProfileId];
  cancel: [id: ProfileId];
  restore: [id: ProfileId];
  delete: [id: ProfileId];
}>();
</script>

<template>
  <section class="page accounts-page">
    <div class="page-head">
      <div><h1>Accounts</h1><p>Play opens the selected accounts. At least one stays selected.</p></div>
      <button class="secondary" @click="emit('add')"><Plus />Add account</button>
    </div>
    <div class="account-cards">
      <article v-for="profile in activeProfiles" :key="profile.id" class="account-card" :class="{ selected: selected.includes(profile.id) }">
        <label class="account-select"><input class="checkbox" type="checkbox" :disabled="selected.length === 1 && selected.includes(profile.id)" :checked="selected.includes(profile.id)" :aria-label="`Select ${profile.name}`" @change="emit('toggle', profile.id)" /></label>
        <div class="avatar" :style="{ background: profile.appearance.color }" aria-hidden="true"><component :is="PROFILE_ICONS[profile.appearance.icon]" /></div>
        <div class="account-details"><h2>{{ profile.name }}</h2></div>
        <p class="account-state" :class="{ failed: profile.state === 'failed' }" :role="profile.state === 'opening' || profile.state === 'checking' ? 'status' : undefined"><span class="status-dot" :class="profile.state" aria-hidden="true" />{{ profileStatus(profile) }}</p>
        <div class="account-actions">
          <button v-if="profile.state === 'running'" class="secondary small profile-action" :aria-label="`Show ${profile.name}`" @click="emit('show', profile.id)">Show</button>
          <button v-else-if="profile.state === 'ready' || profile.state === 'failed'" class="secondary small profile-action" :disabled="readiness.state === 'repair-required'" :aria-label="`${profile.state === 'failed' ? 'Retry' : 'Play'} ${profile.name}`" @click="emit('play', profile.id)"><RotateCcw v-if="profile.state === 'failed'" aria-hidden="true" /><Play v-else aria-hidden="true" />{{ profile.state === 'failed' ? 'Retry' : 'Play' }}</button>
          <button v-else-if="profile.state === 'queued'" class="secondary small profile-action" :aria-label="`Cancel waiting for ${profile.name}`" @click="emit('cancel', profile.id)">Cancel</button>
          <button v-else class="secondary small profile-action" disabled>Opening</button>
          <button class="quiet small account-appearance" :aria-label="`Edit ${profile.name}`" @click="emit('customize', profile)"><Pencil aria-hidden="true" /><span>Edit</span></button>
        </div>
      </article>
    </div>
    <details v-if="profiles.some(profile => profile.archived)" class="archived-accounts">
      <summary>Archived accounts</summary>
      <article v-for="profile in profiles.filter(candidate => candidate.archived)" :key="profile.id"><span>{{ profile.name }}</span><button class="secondary" @click="emit('restore', profile.id)">Restore</button><button class="danger-button" @click="emit('delete', profile.id)">Delete permanently…</button></article>
    </details>
  </section>
</template>
