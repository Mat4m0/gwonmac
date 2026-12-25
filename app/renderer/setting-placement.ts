/**
 * Owns where a movable in-game panel or icon keeps its saved place: one setting, which every
 * game window reads back, so all of them follow a move and Copy settings carries it.
 *
 * One-time move (docs/migrations.md): these places used to live in the game window's browser
 * storage. While the setting is unset, the old entry is read once as its first value and is
 * then removed.
 */
import type { AppSettings } from "../shared/settings/index.js";
import type { Block } from "./game-blocks.js";

type PlacementKey = "tradeChatWindowPosition" | "whispersWindowPosition" | "whispersIconPosition";

export function settingPlacement<Key extends PlacementKey>({ key, storedKey, parse, settings }: {
  key: Key;
  /** The browser storage entry the place used to live in. */
  storedKey: string;
  parse(stored: string | null): NonNullable<AppSettings[Key]> | null;
  settings: Pick<Block<Readonly<Pick<AppSettings, Key>>>, "subscribe">;
}) {
  type Place = NonNullable<AppSettings[Key]>;
  const save = (place: Place) => {
    void window.gwNative.settings.set({ [key]: place }).catch(() => undefined);
  };
  /** The place the player gave it before it moved into settings, or null; read once. */
  const takeStoredPlace = (STORED_KEY: string): Place | null => {
    let stored: string | null;
    try {
      stored = window.localStorage.getItem(STORED_KEY);
      window.localStorage.removeItem(STORED_KEY);
    } catch { return null; }
    return parse(stored);
  };
  let checked = false;
  /** The moved place, until the setting holds it (a settings change may arrive before the save). */
  let moved: Place | null = null;
  return Object.freeze({
    subscribe: (listener: (place: Place | null) => void) => settings.subscribe((current) => {
      const setting: Place | null = current[key] ?? null;
      if (!checked) {
        checked = true;
        const stored = takeStoredPlace(storedKey);
        if (setting === null && stored !== null) { moved = stored; save(stored); }
      }
      if (setting !== null) moved = null;
      listener(setting ?? moved);
    }),
    save,
  });
}
