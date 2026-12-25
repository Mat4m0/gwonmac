/**
 * Owns the quiet alcohol readout while Alcohol Timer runs. It can be dragged
 * whenever it shows; the unlocked mode only keeps it on screen while sober, so it
 * can be placed then. Its saved position keeps a fixed distance from the nearest
 * game-window corner.
 */
import { DEFAULT_ALCOHOL_TIMER_POSITION, formatAlcoholTimer, type AlcoholTimerPosition } from "../../../shared/alcohol-timer.js";
import { captureCornerPosition, restoreCornerPosition } from "../../../shared/corner-position.js";
import { installOverlayDrag } from "../../../shared/ui/overlay-drag.js";
import type { GameAlcohol } from "../../../renderer/game-blocks.js";
import { createNonActivatingSurface, isolateFromGame } from "../../../renderer/non-activating-surface.js";

export function createAlcoholTimerOverlay(parent: HTMLElement, canvas: HTMLCanvasElement,
  savePosition: (value: AlcoholTimerPosition) => Promise<unknown>) {
  const document = parent.ownerDocument;
  const view = document.defaultView!;
  const root = document.createElement("div");
  root.id = "alcohol-timer-overlay";
  root.style.cssText = "position:fixed;width:max-content;display:none;align-items:center;gap:5px;z-index:4;pointer-events:none;color:#eadcc2;font:500 14px/1 system-ui,sans-serif;font-variant-numeric:tabular-nums;text-shadow:0 1px 2px #000,0 0 3px #000;user-select:none";
  const handle = document.createElement("button");
  handle.type = "button";
  handle.setAttribute("aria-label", "Move alcohol timer. Drag or use arrow keys. Shift moves farther. Enter locks. Escape cancels.");
  handle.style.cssText = "display:flex;align-items:center;gap:6px;color:inherit;font:inherit;text-shadow:inherit;padding:5px 4px;border:0;border-radius:3px;background:transparent;touch-action:none";
  const mug = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  mug.setAttribute("viewBox", "0 0 512 512"); mug.setAttribute("width", "16"); mug.setAttribute("height", "16"); mug.setAttribute("aria-hidden", "true");
  const mugPath = document.createElementNS(mug.namespaceURI, "path");
  // Ionicons beer icon, MIT license; see THIRD-PARTY-NOTICES.md.
  mugPath.setAttribute("d", "M392 208h-24v-5.74A63.93 63.93 0 0 0 321.65 96a111 111 0 0 0-27.59-47.29A108.62 108.62 0 0 0 216 16c-29.91 0-57.78 12.28-79 34.68a56 56 0 0 0-67.51 77.54A63.91 63.91 0 0 0 80 231.39V440a56.06 56.06 0 0 0 56 56h176a56.06 56.06 0 0 0 56-56v-8h24a72.08 72.08 0 0 0 72-72v-80a72.08 72.08 0 0 0-72-72M176 416a16 16 0 0 1-32 0V256a16 16 0 0 1 32 0Zm64 0a16 16 0 0 1-32 0V256a16 16 0 0 1 32 0Zm64 0a16 16 0 0 1-32 0V256a16 16 0 0 1 32 0Zm16-224c-8.33 0-20.55-5.18-26.69-11.31A16 16 0 0 0 282 176H160a16 16 0 0 0-15 10.53c-6.83 18.68-23.6 21.47-33 21.47a32 32 0 0 1 0-64c.09 0 9.12.34 16.4 5.8a16 16 0 1 0 19.2-25.6A63.7 63.7 0 0 0 112 112a63.6 63.6 0 0 0-14 1.57A24 24 0 0 1 120 80a23.78 23.78 0 0 1 19.38 9.84a51.4 51.4 0 0 1 4.71 7.9A16 16 0 0 0 176 96c0-6.77-3.61-15.17-10.76-25c-.46-.63-1-1.25-1.45-1.86C178.39 55.44 196.64 48 216 48a76.86 76.86 0 0 1 55.23 23.18A80.2 80.2 0 0 1 292.61 142a16 16 0 0 0 12.73 18.71a16.3 16.3 0 0 0 3 .28a16 16 0 0 0 15.7-13a112 112 0 0 0 1.96-19.42a32 32 0 0 1-6 63.43m112 168a40 40 0 0 1-40 40h-24V240h24a40 40 0 0 1 40 40Z");
  mugPath.setAttribute("fill", "currentColor");
  mug.append(mugPath);
  const time = document.createElement("span");
  time.style.cssText = "display:inline-block;width:4ch;text-align:right";
  handle.append(mug, time);
  const lock = document.createElement("button"); lock.type = "button";
  lock.setAttribute("aria-label", "Lock alcohol timer position");
  lock.title = "Lock position";
  lock.style.cssText = "position:absolute;top:0;left:calc(100% + 5px);width:28px;height:28px;padding:5px;border:1px solid #eadcc255;border-radius:3px;background:#18231dbb;color:inherit;cursor:pointer;pointer-events:auto";
  const lockIcon = document.createElementNS(mug.namespaceURI, "svg");
  lockIcon.setAttribute("viewBox", "0 0 16 16"); lockIcon.setAttribute("aria-hidden", "true");
  const lockPath = document.createElementNS(mug.namespaceURI, "path");
  lockPath.setAttribute("d", "M3 7h10v7H3z M5 7V4a3 3 0 0 1 6 0v3");
  lockPath.setAttribute("fill", "none"); lockPath.setAttribute("stroke", "currentColor"); lockPath.setAttribute("stroke-width", "1.3"); lockIcon.append(lockPath); lock.append(lockIcon);
  const error = document.createElement("span"); error.setAttribute("role", "status");
  error.style.cssText = "position:absolute;top:100%;left:0;white-space:nowrap;font-size:12px";
  root.append(handle, lock, error); parent.append(root);
  const surface = createNonActivatingSurface(root, () => canvas);
  let position: AlcoholTimerPosition = DEFAULT_ALCOHOL_TIMER_POSITION;
  let receivedPosition = position;
  const queuedPositions = new Set<AlcoholTimerPosition>();
  const samePosition = (a: AlcoholTimerPosition, b: AlcoholTimerPosition) => a.x === b.x && a.y === b.y && a.locked === b.locked
    && a.corner === b.corner;
  let savedPosition = position;
  let disposed = false;
  let pendingSave = Promise.resolve();
  let alcohol: GameAlcohol | null = null;
  let inPve = false;
  /** Where the running drag started; null when no drag runs or something else has ended it. */
  let beforeDrag: AlcoholTimerPosition | null = null;
  const viewport = () => {
    const bounds = canvas.getBoundingClientRect();
    return { width: bounds.width, height: bounds.height, margin: 0 };
  };
  const size = () => root.getBoundingClientRect();
  const capture = (x: number, y: number) => {
    const bounds = canvas.getBoundingClientRect();
    return captureCornerPosition({ left: x - bounds.left, top: y - bounds.top }, viewport(), size());
  };
  const render = () => {
    const bounds = canvas.getBoundingClientRect();
    const visible = inPve && bounds.width > 0 && bounds.height > 0
      && (!position.locked || (alcohol !== null && alcohol.remainingMs > 0));
    root.style.display = visible ? "flex" : "none";
    if (!visible) return;
    const remaining = alcohol?.remainingMs ?? 0;
    time.textContent = remaining > 0 ? formatAlcoholTimer(remaining) : "—:—";
    root.style.color = remaining > 0 && remaining <= 15_000 ? "#e5bd75" : "#eadcc2";
    handle.style.pointerEvents = "auto";
    handle.style.cursor = beforeDrag ? "grabbing" : "grab";
    handle.style.outline = position.locked ? "" : "1px dashed #eadcc277";
    handle.style.background = position.locked ? "transparent" : "#18231d55";
    lock.hidden = position.locked;
    const point = restoreCornerPosition(position, viewport(), size());
    if (!point) return;
    root.style.left = `${bounds.left + point.left}px`; root.style.top = `${bounds.top + point.top}px`;
    lock.style.left = point.left + size().width + 33 <= bounds.width ? "calc(100% + 5px)" : "-33px";
  };
  const commit = () => {
    const next = { ...position };
    queuedPositions.add(next);
    pendingSave = pendingSave.then(async () => {
      if (disposed) return;
      try { await savePosition(next); savedPosition = next; error.textContent = ""; }
      catch {
        if (samePosition(position, next)) position = savedPosition;
        error.textContent = "Position could not be saved. Try again.";
        render();
      } finally { queuedPositions.delete(next); }
    });
  };
  const cancel = () => {
    if (!beforeDrag) return;
    position = beforeDrag; beforeDrag = null;
    render();
  };
  const setPoint = (x: number, y: number) => {
    const point = capture(x, y); if (!point) return;
    position = { ...point, locked: position.locked };
    render();
  };
  const lockPosition = () => { cancel(); position = { ...position, locked: true }; render(); commit(); surface.releaseKeyboard(); };
  const releaseDrag = installOverlayDrag(handle, {
    origin() { beforeDrag = root.style.display === "none" ? null : position; return root.getBoundingClientRect(); },
    move(left, top) { if (beforeDrag) setPoint(left, top); },
    commit() {
      const before = beforeDrag;
      beforeDrag = null; render();
      if (before && !samePosition(position, before)) commit();
    },
    cancel,
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); cancel(); return; }
    if (event.target !== handle) return;
    if (event.key === "Enter" && !position.locked) { event.preventDefault(); lockPosition(); return; }
    const directions: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const direction = directions[event.key]; if (!direction) return;
    event.preventDefault(); const amount = event.shiftKey ? 10 : 1;
    const box = root.getBoundingClientRect(); setPoint(box.left + direction[0] * amount, box.top + direction[1] * amount); commit();
  });
  isolateFromGame(root);
  lock.addEventListener("click", lockPosition);
  view.addEventListener("resize", render);
  return {
    setAlcohol(next: GameAlcohol | null) { alcohol = next; render(); },
    /** Draws only in a PvE map: never at login, character select or while a map loads. */
    setInPve(next: boolean) { if (!next) cancel(); inPve = next; render(); },
    /** The saved position, again after every settings change; its own save coming back changes nothing. */
    setPosition(next: AlcoholTimerPosition) {
      const changed = !samePosition(next, receivedPosition);
      receivedPosition = next;
      const ownEcho = [...queuedPositions].some(value => samePosition(value, next));
      if (changed && !ownEcho) {
        cancel(); position = next; savedPosition = next;
      }
      render();
    },
    // The keyboard goes back to the game when the timer goes while it holds it.
    dispose() { disposed = true; releaseDrag(); if (root.contains(document.activeElement)) surface.releaseKeyboard(); surface.dispose(); view.removeEventListener("resize", render); root.remove(); },
  };
}
