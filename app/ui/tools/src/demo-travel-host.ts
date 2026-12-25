/** The offline Quick Travel host for the workbench, previews and tests. No player loads it. */
import { ref } from "vue";
import type { TravelFriends } from "../../../shared/friends";
import type { TravelGameState } from "../../../shared/travel-command";
import { DEFAULT_TRAVEL_SHORTCUTS, isPvpTravelDestination } from "../../../shared/travel";
import { recordVisitedTravel, travelCharacterKey, type TravelHistory } from "../../../shared/travel-history";
import type {
  TravelAttempt, TravelHost, TravelNotice, TravelPreferences, TravelPreferencePatch,
} from "../../../features/travel/ui/travel-host";

export function createDemoTravelHost(): TravelHost {
  const unlockedMapWords = Object.freeze(Array.from({ length: 28 }, () => 0xffff_ffff));
  const characterKey = travelCharacterKey("0123456789abcdef");
  const state = ref<TravelGameState>({
    status: "ready", mapId: 55, travelContext: "world", characterKey, unlockedMapWords,
    guildHall: false, hasGuildHall: true, explorable: false,
  });
  const friends = ref<TravelFriends>({ status: "waiting", reason: "unavailable" });
  const attempt = ref<TravelAttempt>({ status: "idle" });
  const notice = ref<TravelNotice | null>(null);
  const history = ref<TravelHistory>(Object.freeze([449, 194, 642, 857, 81, 248]));
  let current: TravelPreferences = Object.freeze({
    shortcuts: DEFAULT_TRAVEL_SHORTCUTS,
    synonyms: Object.freeze([]),
  });
  const save = (patch: TravelPreferencePatch): TravelPreferences => {
    current = Object.freeze({
      shortcuts: patch.shortcuts ?? current.shortcuts,
      synonyms: patch.synonyms ?? current.synonyms,
    });
    return current;
  };
  return {
    state,
    friends,
    attempt,
    notice,
    history,
    // The production command's answers for the synthetic game state, so a map load or a PvP
    // outpost reads here as it does in game (HUB-135).
    get unavailable() {
      const current = state.value;
      if (current.status !== "ready") {
        return current.reason === "loading" ? "Travel is unavailable while a map is loading" : "Travel is waiting for Guild Wars";
      }
      return isPvpTravelDestination(current.mapId) ? "Travel is unavailable during PvP play" : null;
    },
    guildHallUnavailable: null,
    async loadPreferences() {
      return current;
    },
    async savePreferences(patch) {
      return save(patch);
    },
    async loadHistory() { return history.value; },
    async travel(request) {
      attempt.value = { status: "queued", kind: "map", mapId: request.mapId };
      state.value = { status: "waiting", reason: "loading" };
      attempt.value = { status: "loading", kind: "map", mapId: request.mapId };
      window.setTimeout(() => {
        history.value = recordVisitedTravel(history.value, request.mapId);
        state.value = {
          status: "ready", mapId: request.mapId, travelContext: "world",
          characterKey, unlockedMapWords, guildHall: false, hasGuildHall: true, explorable: false,
        };
        attempt.value = { status: "idle" };
      }, 600);
    },
    async guildHall() {
      const ready = state.value.status === "ready" ? state.value : null;
      if (ready === null) return;
      const target = ready.guildHall ? "outside" : "inside";
      attempt.value = { status: "loading", kind: "guild-hall", target };
      state.value = { status: "waiting", reason: "loading" };
      window.setTimeout(() => {
        state.value = { ...ready, guildHall: target === "inside", hasGuildHall: true };
        attempt.value = { status: "idle" };
      }, 600);
    },
    updateFriends(next) { friends.value = next; },
    updateGameState(next) {
      state.value = next;
    },
    dispose() {},
    traceSearch() {},
  };
}
