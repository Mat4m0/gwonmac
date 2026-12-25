/**
 * Converts the shared world-space mask into Mission Map and World Map transforms.
 * Keeps surface-specific pan, zoom, rotation, and content bounds in one place.
 */
import type {
  MissionMapFrameSnapshot,
  WorldMapFrameSnapshot,
} from "../../../shared/cartography-spike.js";
import type { ScreenBox } from "./frame-placement.js";
import type { WalkableTerrainSurface } from "./walkable-terrain-surface.js";

export const COMPASS_WORLD_RADIUS = 5_000;
export const COMPASS_MAP_RADIUS = 96;
export const COMPASS_FRAME_WIDTH = 245;
export const GAME_UNITS_PER_MAP_UNIT = 96;
const MISSION_MAP_BOTTOM_PADDING = 2;

export type MaskTransform = Readonly<{
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}>;

export type InverseMaskProjection = Readonly<{
  box: ScreenBox;
  transform: MaskTransform;
  clip: Readonly<{ kind: "rectangle" }>;
}>;

export type MapUnitProjection = InverseMaskProjection;

/** Derive the native drawable rectangle from its certified size and frame. */
export function projectMissionMapContentBox(
  frame: MissionMapFrameSnapshot,
  outerBox: ScreenBox,
): ScreenBox | null {
  const nativeWidth = frame.right - frame.left;
  const nativeHeight = frame.top - frame.bottom;
  if (
    ![nativeWidth, nativeHeight, frame.drawableWidth, frame.drawableHeight]
      .every(Number.isFinite)
    || nativeWidth <= 0 || nativeHeight <= 0
    || frame.drawableWidth <= 0 || frame.drawableWidth > nativeWidth
    || frame.drawableHeight <= 0 || frame.drawableHeight > nativeHeight
  ) return null;
  const scaleX = outerBox.width / nativeWidth;
  const scaleY = outerBox.height / nativeHeight;
  const sideInset = (nativeWidth - frame.drawableWidth) / 2;
  const verticalInset = nativeHeight - frame.drawableHeight;
  const bottomInset = sideInset + MISSION_MAP_BOTTOM_PADDING;
  if (sideInset < 0 || bottomInset > verticalInset) return null;
  const width = frame.drawableWidth * scaleX;
  const height = frame.drawableHeight * scaleY;
  return Object.freeze({
    left: outerBox.left + sideInset * scaleX,
    // The title bar makes the vertical margins asymmetric. The native map has
    // two additional lower-padding units beyond its shared side-border inset.
    top: outerBox.top + (verticalInset - bottomInset) * scaleY,
    width,
    height,
  });
}

/** The one absolute world-map-unit projection used by every Mission Map layer. */
export function projectMapUnitsToMissionMap(
  frame: MissionMapFrameSnapshot,
  box: ScreenBox,
): MapUnitProjection | null {
  if (
    !frame.visible
    || frame.status !== 1
    || frame.projectionStatus !== 1
    || frame.projectionGeneration !== frame.generation
    || frame.generation <= 0
    || ![
      frame.zoom, frame.panX, frame.panY,
      frame.drawableWidth, frame.drawableHeight,
      box.left, box.top, box.width, box.height,
    ].every(Number.isFinite)
    || frame.zoom <= 0
    || frame.drawableWidth <= 0
    || frame.drawableHeight <= 0
    || box.width <= 0
    || box.height <= 0
  ) return null;
  const scaleX = frame.zoom * box.width / frame.drawableWidth;
  const scaleY = frame.zoom * box.height / frame.drawableHeight;
  return Object.freeze({
    box,
    transform: Object.freeze({
      a: scaleX,
      b: 0,
      c: 0,
      d: scaleY,
      e: box.width / 2 - frame.panX * scaleX,
      f: box.height / 2 - frame.panY * scaleY,
    }),
    clip: Object.freeze({ kind: "rectangle" }),
  });
}

/** Toolbox-compatible projection from the dedicated World Map viewport. */
export function projectMapUnitsToWorldMap(
  frame: WorldMapFrameSnapshot,
  box: ScreenBox,
): MapUnitProjection | null {
  const spanX = frame.bottomRightX - frame.topLeftX;
  const spanY = frame.bottomRightY - frame.topLeftY;
  if (
    frame.status !== 1 || !frame.visible || frame.generation <= 0
    || ![
      spanX, spanY, frame.topLeftX, frame.topLeftY,
      box.left, box.top, box.width, box.height,
    ].every(Number.isFinite)
    || spanX <= 0 || spanY <= 0 || box.width <= 0 || box.height <= 0
  ) return null;
  const scaleX = box.width / spanX;
  const scaleY = box.height / spanY;
  return Object.freeze({
    box,
    transform: Object.freeze({
      a: scaleX,
      b: 0,
      c: 0,
      d: scaleY,
      e: -frame.topLeftX * scaleX,
      f: -frame.topLeftY * scaleY,
    }),
    clip: Object.freeze({ kind: "rectangle" }),
  });
}

/** Place a terrain raster in the screen space of a map-unit projection. */
export function projectTerrain(
  projection: MapUnitProjection,
  terrain: WalkableTerrainSurface,
): InverseMaskProjection {
  const { a, b, c, d, e, f } = projection.transform;
  const scale = terrain.mapUnitsPerPixel;
  return Object.freeze({
    box: projection.box,
    transform: Object.freeze({
      a: a * scale,
      b: b * scale,
      c: c * scale,
      d: d * scale,
      e: e + a * terrain.mapLeft + c * terrain.mapTop,
      f: f + b * terrain.mapLeft + d * terrain.mapTop,
    }),
    clip: projection.clip,
  });
}
