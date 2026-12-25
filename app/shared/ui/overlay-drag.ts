/**
 * Owns the one drag gesture that movable in-game panels and icons share: Target Distance,
 * the Compass dock, Alcohol Timer and the Whispers icon. An overlay is always draggable: a
 * press that travels a few pixels moves it live and commits once on release, and a press
 * that does not travel stays an ordinary click. Escape, pointer cancel and window blur
 * return it to where it started. Nothing here decides where an overlay may sit or how its
 * position is stored; each overlay owns that.
 */
export type OverlayDrag = Readonly<{
  /** The overlay's current top-left corner in client pixels. */
  origin(): Readonly<{ left: number; top: number }>;
  /** Shows the overlay at this top-left corner without saving. */
  move(left: number, top: number): void;
  /** Saves the place the overlay was last moved to. */
  commit(): void;
  /** Returns the overlay to where the drag started. */
  cancel(): void;
}>;

/** How far a press travels before it is a drag and no longer a click. */
export const OVERLAY_DRAG_THRESHOLD = 4;

export function installOverlayDrag(handle: HTMLElement, drag: OverlayDrag): () => void {
  const document = handle.ownerDocument;
  const view = document.defaultView;
  let press: { id: number; x: number; y: number; origin: { left: number; top: number } | null } | null = null;
  const swallowClick = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  // The release of a drag is not a click on the button that was dragged.
  const swallowRelease = () => {
    document.addEventListener("click", swallowClick, { capture: true, once: true });
    view?.setTimeout(() => document.removeEventListener("click", swallowClick, true), 0);
  };
  const release = () => {
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", interrupt, true);
    view?.removeEventListener("keydown", key, true);
    view?.removeEventListener("blur", interrupt);
    press = null;
  };
  function cancel() {
    const dragging = press?.origin != null;
    release();
    if (dragging) drag.cancel();
  }
  /** Cancels while the button may still be held: its release, if it comes, is no click either. */
  function interrupt() {
    const id = press?.origin ? press.id : null;
    cancel();
    if (id === null) return;
    const disarm = () => {
      document.removeEventListener("pointerup", released, true);
      document.removeEventListener("pointerdown", disarm, true);
    };
    const released = (event: PointerEvent) => {
      if (event.pointerId !== id) return;
      disarm();
      swallowRelease();
    };
    document.addEventListener("pointerup", released, true);
    document.addEventListener("pointerdown", disarm, true);
  }
  function move(event: PointerEvent) {
    if (press?.id !== event.pointerId) return;
    const dx = event.clientX - press.x, dy = event.clientY - press.y;
    if (press.origin === null) {
      if (Math.hypot(dx, dy) < OVERLAY_DRAG_THRESHOLD) return;
      const origin = drag.origin();
      press.origin = { left: origin.left, top: origin.top };
    }
    drag.move(press.origin.left + dx, press.origin.top + dy);
  }
  function up(event: PointerEvent) {
    if (press?.id !== event.pointerId) return;
    const dragging = press.origin !== null;
    release();
    if (!dragging) return;
    drag.commit();
    swallowRelease();
  }
  function key(event: KeyboardEvent) {
    if (event.key !== "Escape" || press?.origin == null) return;
    event.preventDefault(); event.stopImmediatePropagation();
    interrupt();
  }
  const down = (event: PointerEvent) => {
    if (press || !event.isPrimary || event.button !== 0) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: null };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", interrupt, true);
    view?.addEventListener("keydown", key, true);
    view?.addEventListener("blur", interrupt);
  };
  handle.addEventListener("pointerdown", down);
  return () => { cancel(); handle.removeEventListener("pointerdown", down); };
}
