/**
 * Owns durable Travel preferences in travel-preferences.json, beside
 * settings.json.
 */
import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_TRAVEL_PREFERENCES,
  applyTravelPreferencesPatch,
  type TravelPreferencesDocument,
  type TravelPreferencesPatch,
} from "../../shared/travel-preferences.js";
import { writeAtomicJson } from "./atomic-file.js";
import { readJsonDocument, setAside } from "./json-document.js";
import {
  parseTravelPreferencesV1,
  serializeTravelPreferencesV1,
} from "./travel-preferences-v1.js";

type TravelPreferencesRead = Readonly<{
  preferences: TravelPreferencesDocument;
  stored?: unknown;
}>;

async function readTravelPreferences(
  path: string,
  onRecovered?: (backupPath: string) => void | Promise<void>,
): Promise<TravelPreferencesRead> {
  const fallback: TravelPreferencesRead = { preferences: DEFAULT_TRAVEL_PREFERENCES };
  return readJsonDocument<TravelPreferencesRead>(path, {
    parse: (stored) => ({ preferences: parseTravelPreferencesV1(stored), stored }),
    empty: fallback,
    damaged: setAside(path, fallback, onRecovered),
  });
}

export async function loadTravelPreferences(
  path: string,
  onRecovered?: (backupPath: string) => void | Promise<void>,
): Promise<TravelPreferencesDocument> {
  const { preferences, stored } = await readTravelPreferences(path, onRecovered);
  if (stored === undefined) return preferences;
  const sanitized = serializeTravelPreferencesV1(preferences);
  if (!isDeepStrictEqual(stored, sanitized)) {
    await writeAtomicJson(path, sanitized);
  }
  return preferences;
}

export async function updateTravelPreferences(
  path: string,
  patch: TravelPreferencesPatch,
  onRecovered?: (backupPath: string) => void | Promise<void>,
): Promise<TravelPreferencesDocument> {
  const next = applyTravelPreferencesPatch(
    (await readTravelPreferences(path, onRecovered)).preferences,
    patch,
  );
  await writeAtomicJson(path, serializeTravelPreferencesV1(next));
  return next;
}
