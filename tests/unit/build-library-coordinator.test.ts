/** Build-library concurrency belongs to its durable owner, not IPC. */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BuildLibraryCoordinator } from "../../app/features/build-library/main/build-library-coordinator.js";
import { EMPTY_LIBRARY } from "../../app/shared/builds/parse-library.js";

test("answers a stale write with the saved library, and takes the next one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gwonmac-build-coordinator-"));
  const path = join(directory, "build-library.json");
  const coordinator = new BuildLibraryCoordinator();
  const firstWindow = {};
  const secondWindow = {};

  await coordinator.get(firstWindow, path);
  await coordinator.get(secondWindow, path);
  await coordinator.set(firstWindow, path, { ...EMPTY_LIBRARY, tags: ["current"] });

  const refused = await coordinator.set(secondWindow, path, { ...EMPTY_LIBRARY, tags: ["stale"] });
  assert.equal(refused.status, "stale");
  assert.deepEqual(refused.library.tags, ["current"]);

  const retried = await coordinator.set(secondWindow, path, { ...refused.library, tags: ["current", "second"] });
  assert.equal(retried.status, "saved");
  assert.deepEqual((await coordinator.get(firstWindow, path)).library.tags, ["current", "second"]);
});

test("requires a baseline read before the first write", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gwonmac-build-coordinator-"));
  const coordinator = new BuildLibraryCoordinator();

  const saved = await coordinator.set({}, join(directory, "build-library.json"), { ...EMPTY_LIBRARY, tags: ["unread"] });
  assert.equal(saved.status, "stale");
});
