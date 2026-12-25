import assert from "node:assert/strict";
import test from "node:test";
import {
  projectMapUnitsToMissionMap,
  projectMissionMapContentBox,
  projectTerrain,
} from "../../app/features/cartography/renderer/map-projections.js";

test("projects the certified Mission Map drawable area", () => {
  const frame = Object.freeze({
    status: 1, generation: 1, frameId: 162, visible: true,
    viewportWidth: 846, viewportHeight: 596,
    left: 192, bottom: 258, right: 860, top: 626,
    projectionStatus: 1, projectionSequence: 1, projectionGeneration: 1,
    zoom: 1, panX: 4_666, panY: 4_317,
    drawableWidth: 640, drawableHeight: 322,
    playerMapX: 4_666, playerMapY: 4_317,
    nativeMapWidth: 640, nativeMapHeight: 322,
  });
  const content = projectMissionMapContentBox(
    frame,
    Object.freeze({ left: 100, top: 200, width: 668, height: 368 }),
  );
  assert.deepEqual(content, { left: 114, top: 230, width: 640, height: 322 });
});

const projectionTerrain = {
  canvas: {} as HTMLCanvasElement,
  mapLeft: 0,
  mapTop: 100,
  mapUnitsPerPixel: 0.5,
};

test("projects the same cached terrain raster through Mission Map pan and zoom", () => {
  const frame = {
    status: 1, generation: 1, frameId: 162, visible: true,
    viewportWidth: 846, viewportHeight: 596,
    left: 192, bottom: 258, right: 860, top: 626,
    projectionStatus: 1, projectionSequence: 1, projectionGeneration: 1,
    zoom: 2, panX: 4_666, panY: 4_317,
    drawableWidth: 640, drawableHeight: 320,
    playerMapX: 4_666, playerMapY: 4_317,
    nativeMapWidth: 640, nativeMapHeight: 320,
  };
  const mapProjection = projectMapUnitsToMissionMap(
    frame,
    { left: 50, top: 60, width: 640, height: 320 },
  );
  assert.ok(mapProjection);
  const projection = projectTerrain(mapProjection, projectionTerrain);
  assert.deepEqual(projection.transform, {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    e: -9012,
    f: -8274,
  });
});
