/** The three answers every reader of player data relies on: missing, damaged, unreadable. */
import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { readJsonDocument, setAside } from "../../app/main/core/json-document.js";

const cases = [
  { name: "a missing file is the empty document", stored: null, mode: 0o600, expected: "empty", moved: false },
  { name: "text that is not JSON is set aside", stored: "{broken", mode: 0o600, expected: "fallback", moved: true },
  { name: "content the parser refuses is set aside", stored: "[]", mode: 0o600, expected: "fallback", moved: true },
  { name: "a read error is not damage", stored: "\"kept\"", mode: 0o000, expected: "EACCES", moved: false },
] as const;

for (const { name, stored, mode, expected, moved } of cases) {
  it(name, async (context) => {
    const folder = await mkdtemp(join(tmpdir(), "gw-json-document-"));
    context.after(() => rm(folder, { recursive: true, force: true }));
    const path = join(folder, "player.json");
    if (stored !== null) {
      await writeFile(path, stored);
      await chmod(path, mode);
    }

    const backups: string[] = [];
    const answer = await readJsonDocument(path, {
      parse: (value) => {
        if (typeof value !== "string") throw new Error("not a document");
        return value;
      },
      empty: "empty",
      damaged: setAside(path, "fallback", (backup) => { backups.push(backup); }),
    }).catch((error: NodeJS.ErrnoException) => error.code);

    assert.equal(answer, expected);
    assert.equal(backups.length, moved ? 1 : 0);
    if (moved) assert.equal(await readFile(backups[0]!, "utf8"), stored);
    else if (stored !== null) {
      assert.deepEqual(await readdir(folder), ["player.json"]);
      await chmod(path, 0o600);
      assert.equal(await readFile(path, "utf8"), stored);
    }
  });
}
