import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadTravelPreferences,
  updateTravelPreferences,
} from "../../app/main/core/travel-preferences.js";
import {
  parseTravelPreferencesPatch,
} from "../../app/shared/travel-preferences.js";
import { parseTravelPreferencesV1 } from "../../app/main/core/travel-preferences-v1.js";

const preferencesPath = async () =>
  join(await mkdtemp(join(tmpdir(), "gw-travel-preferences-")), "travel-preferences.json");

describe("Travel preferences", () => {
  it("stores the Travel-only document without adding Stable-owned settings keys", async () => {
    const path = await preferencesPath();
    const saved = await updateTravelPreferences(path, {
      synonyms: [{ term: "home", mapId: 55 }],
    });
    assert.deepEqual(saved.synonyms, [{ term: "home", mapId: 55 }]);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
      formatVersion: 1,
      synonyms: [{ term: "home", mapId: 55 }],
    });
  });

  it("reads the released shape and drops withdrawn history on first load", async () => {
    const path = await preferencesPath();
    await writeFile(path, JSON.stringify({
      formatVersion: 1,
      synonyms: [{ term: "home", mapId: 55 }],
      recentLimit: 5,
      recentMapIds: [55, 81],
    }));

    assert.deepEqual(await loadTravelPreferences(path), {
      formatVersion: 1,
      synonyms: [{ term: "home", mapId: 55 }],
    });
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
      formatVersion: 1,
      synonyms: [{ term: "home", mapId: 55 }],
    });
    assert.deepEqual(await loadTravelPreferences(path), {
      formatVersion: 1,
      synonyms: [{ term: "home", mapId: 55 }],
    });
  });

  it("reads the released Piken map ID and writes the corrected one", async () => {
    const path = await preferencesPath();
    await writeFile(path, JSON.stringify({
      formatVersion: 1,
      synonyms: [{ term: "north", mapId: 778 }],
      recentLimit: 0,
      recentMapIds: [],
    }));

    assert.deepEqual(await loadTravelPreferences(path), {
      formatVersion: 1,
      synonyms: [{ term: "north", mapId: 779 }],
    });
    await updateTravelPreferences(path, {
      synonyms: [{ term: "north", mapId: 779 }],
    });
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).synonyms, [
      { term: "north", mapId: 779 },
    ]);
  });

  it("rejects ambiguous synonyms and unknown document fields", () => {
    const document = {
      formatVersion: 1,
      synonyms: [{ term: "kamadan", mapId: 55 }],
      recentLimit: 5,
      recentMapIds: [],
    };
    assert.throws(() => parseTravelPreferencesV1(document), /invalid/u);
    assert.throws(() => parseTravelPreferencesV1({
      ...document,
      synonyms: [],
      future: true,
    }), /invalid/u);
    assert.throws(() => parseTravelPreferencesPatch({ recentLimit: 3 }), /unknown field/u);
  });
});
