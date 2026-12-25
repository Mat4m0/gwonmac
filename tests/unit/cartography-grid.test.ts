import assert from "node:assert/strict";
import test from "node:test";
import type {
  MissionMapFrameSnapshot,
  WorldMapFrameSnapshot,
} from "../../app/shared/cartography-spike.js";
import {
  CARTOGRAPHY_CELL_MAP_UNITS,
  cartographyCellAt,
  cartographyCellAtScreenPoint,
  projectCartographyGridToMissionMap,
  projectCartographyGridToWorldMap,
} from "../../app/features/cartography/renderer/cartography-grid-projection.js";
import {
  cartographyClusterPresentation,
  cartographyProgressClusterOrigin,
  cartographyProgressClusterSize,
  cartographyRevealCounts,
} from "../../app/features/cartography/renderer/cartography-grid-layer.js";

test("lets proven map knowledge replace a larger continent estimate", () => {
  assert.deepEqual(cartographyClusterPresentation({
    estimatedRemaining: 12,
    currentKnown: 8,
    currentRemaining: 2,
    rememberedKnown: 0,
    rememberedRemaining: 0,
  }), { count: 2, source: "current" });
  assert.equal(cartographyClusterPresentation({
    estimatedRemaining: 10,
    currentKnown: 8,
    currentRemaining: 0,
    rememberedKnown: 0,
    rememberedRemaining: 0,
  }), null);
  assert.deepEqual(cartographyClusterPresentation({
    estimatedRemaining: 12,
    currentKnown: 0,
    currentRemaining: 0,
    rememberedKnown: 8,
    rememberedRemaining: 2,
  }), { count: 2, source: "remembered" });
  assert.equal(cartographyClusterPresentation({
    estimatedRemaining: 10,
    currentKnown: 0,
    currentRemaining: 0,
    rememberedKnown: 8,
    rememberedRemaining: 0,
  }), null);
  assert.deepEqual(cartographyClusterPresentation({
    estimatedRemaining: 12,
    currentKnown: 0,
    currentRemaining: 0,
    rememberedKnown: 0,
    rememberedRemaining: 0,
  }), { count: 12, source: "estimate" });
});

const missionFrame: MissionMapFrameSnapshot = Object.freeze({
  status: 1,
  generation: 7,
  frameId: 162,
  visible: true,
  viewportWidth: 1_200,
  viewportHeight: 800,
  left: 100,
  bottom: 100,
  right: 740,
  top: 500,
  projectionStatus: 1,
  projectionSequence: 4,
  projectionGeneration: 7,
  zoom: 1,
  panX: 4_666,
  panY: 4_317,
  drawableWidth: 640,
  drawableHeight: 320,
  playerMapX: 4_666,
  playerMapY: 4_317,
  nativeMapWidth: 640,
  nativeMapHeight: 320,
});

const worldFrame: WorldMapFrameSnapshot = Object.freeze({
  status: 1,
  sequence: 11,
  generation: 7,
  frameId: 200,
  visible: true,
  viewportWidth: 1_200,
  viewportHeight: 800,
  left: 0,
  bottom: 0,
  right: 1_200,
  top: 800,
  continent: 0,
  zoom: 0,
  topLeftX: 0,
  topLeftY: 0,
  bottomRightX: 8_192,
  bottomRightY: 16_384,
});

test("matches the client's half-open cartography cell ownership", () => {
  const epsilon = 1 / 64;
  assert.deepEqual(cartographyCellAt(0, 0), { x: 0, y: -1 });
  assert.deepEqual(cartographyCellAt(32 - epsilon - 0.001, 0), { x: 0, y: -1 });
  assert.deepEqual(cartographyCellAt(32 - epsilon, 0), { x: 1, y: -1 });
  assert.deepEqual(cartographyCellAt(0, epsilon), { x: 0, y: -1 });
  assert.deepEqual(cartographyCellAt(0, epsilon + 0.001), { x: 0, y: 0 });
  assert.equal(cartographyCellAt(Number.NaN, 0), null);
});

test("keeps progress cluster boundaries fixed through pan and zoom", () => {
  assert.equal(cartographyProgressClusterSize(18), 1);
  assert.equal(cartographyProgressClusterSize(17.99), 4);
  assert.equal(cartographyProgressClusterSize(8), 4);
  assert.equal(cartographyProgressClusterSize(7.99), 16);
  assert.deepEqual(cartographyProgressClusterOrigin({ x: 17, y: -1 }, 16), {
    x: 16,
    y: -16,
  });
  assert.deepEqual(cartographyProgressClusterOrigin({ x: 31, y: -15 }, 16), {
    x: 16,
    y: -16,
  });
});

test("projects a fixed Mission Map grid through pan and zoom", () => {
  const box = Object.freeze({ left: 100, top: 200, width: 640, height: 320 });
  const projection = projectCartographyGridToMissionMap({ frame: missionFrame, box });
  assert.ok(projection);
  assert.equal(projection.surface, "mission-map");
  assert.deepEqual(projection.currentCell, cartographyCellAt(4_666, 4_317));
  assert.equal(projection.transform.a, 1);
  assert.equal(projection.transform.d, 1);
  assert.equal(
    Math.hypot(projection.transform.a, projection.transform.b)
      * CARTOGRAPHY_CELL_MAP_UNITS,
    32,
  );

  const zoomed = projectCartographyGridToMissionMap({
    frame: { ...missionFrame, zoom: 2, panX: 4_700 },
    box,
  });
  assert.ok(zoomed);
  assert.equal(zoomed.transform.a, 2);
  assert.equal(zoomed.transform.d, 2);
  assert.notEqual(zoomed.transform.e, projection.transform.e);
  assert.equal(
    Math.hypot(zoomed.transform.a, zoomed.transform.b)
      * CARTOGRAPHY_CELL_MAP_UNITS,
    64,
  );
});

test("projects the dedicated World Map context across the full continent", () => {
  const box = Object.freeze({ left: 0, top: 0, width: 800, height: 800 });
  const projection = projectCartographyGridToWorldMap({ frame: worldFrame, box });
  assert.ok(projection);
  assert.equal(projection.surface, "world-map");
  assert.equal(projection.firstCellX, -1);
  assert.equal(projection.lastCellX, 257);
  assert.equal(projection.firstCellY, -1);
  assert.equal(projection.lastCellY, 513);
  assert.deepEqual(
    cartographyCellAtScreenPoint(projection, 400, 400),
    cartographyCellAt(4_096, 8_192),
  );
  const panned = projectCartographyGridToWorldMap({
    frame: { ...worldFrame, zoom: 1, topLeftX: 2_048, bottomRightX: 6_144 },
    box,
  });
  assert.ok(panned);
  assert.equal(panned.transform.a, projection.transform.a * 2);
  assert.notEqual(panned.transform.e, projection.transform.e);
});

test("rescales Mission Map cells from the current drawable rectangle", () => {
  const regular = projectCartographyGridToMissionMap({
    frame: missionFrame,
    box: { left: 0, top: 0, width: 640, height: 320 },
  });
  const resized = projectCartographyGridToMissionMap({
    frame: missionFrame,
    box: { left: 0, top: 0, width: 960, height: 480 },
  });
  assert.ok(regular);
  assert.ok(resized);
  assert.equal(resized.transform.a, regular.transform.a * 1.5);
  assert.equal(resized.transform.d, regular.transform.d * 1.5);
});

test("resolves passive Mission Map hovers through pan and zoom", () => {
  const box = Object.freeze({ left: 100, top: 200, width: 640, height: 320 });
  const projection = projectCartographyGridToMissionMap({ frame: missionFrame, box });
  assert.ok(projection);
  assert.deepEqual(
    cartographyCellAtScreenPoint(projection, box.left + 320, box.top + 160),
    cartographyCellAt(missionFrame.panX, missionFrame.panY),
  );
  assert.equal(cartographyCellAtScreenPoint(projection, box.left - 1, box.top + 160), null);
  assert.equal(cartographyCellAtScreenPoint(projection, box.left + 640, box.top + 160), null);
});

test("refuses stale, hidden, malformed, and excessive projections", () => {
  const missionBox = { left: 0, top: 0, width: 640, height: 320 };
  assert.equal(projectCartographyGridToMissionMap({
    frame: { ...missionFrame, projectionGeneration: 6 },
    box: missionBox,
  }), null);
  assert.equal(projectCartographyGridToMissionMap({
    frame: { ...missionFrame, status: 0 },
    box: missionBox,
  }), null);
  assert.equal(projectCartographyGridToMissionMap({
    frame: { ...missionFrame, visible: false },
    box: missionBox,
  }), null);
  assert.equal(projectCartographyGridToMissionMap({
    frame: { ...missionFrame, zoom: 0.01 },
    box: missionBox,
  }), null, "more than 128 visible cells per axis must fail closed");
});

test("reveal counts match every remaining cell inside the reveal square", () => {
  const bounds = { firstX: 0, lastX: 19, firstY: 0, lastY: 14 };
  for (let trial = 0; trial < 200; trial += 1) {
    const radius = trial % 2 === 0 ? 1 : 3;
    const marked = new Set<string>();
    for (let index = 0; index < 25; index += 1) {
      marked.add(`${(trial * 7 + index * 13) % 30 - 5},${(trial * 11 + index * 17) % 26 - 5}`);
    }
    const counts = cartographyRevealCounts(bounds, radius, (x, y) => marked.has(`${x},${y}`));
    for (let y = bounds.firstY; y <= bounds.lastY; y += 1) {
      for (let x = bounds.firstX; x <= bounds.lastX; x += 1) {
        let expected = 0;
        for (const cell of marked) {
          const [markedX, markedY] = cell.split(",").map(Number);
          if (Math.abs(markedX! - x) <= radius && Math.abs(markedY! - y) <= radius) expected += 1;
        }
        assert.equal(counts.count(x, y), expected, `radius ${radius} at ${x},${y}`);
      }
    }
  }
  const edge = cartographyRevealCounts(bounds, 3, (x, y) => x === -3 && y === 0);
  assert.equal(edge.count(0, 0), 1, "remaining cells beyond the field border still count");
  assert.equal(edge.count(1, 0), 0);
  assert.equal(edge.count(-1, 0), 0, "cells outside the field are out of reach");
});
