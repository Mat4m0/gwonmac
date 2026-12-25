import { describe, expect, it, vi } from "vitest";
import { installOverlayDrag } from "../../../shared/ui/overlay-drag";

const pointer = (target: EventTarget, type: string, x = 0) => target.dispatchEvent(
  new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, pointerId: 1, clientX: x }));

describe("shared overlay drag", () => {
  it.each([
    ["pointer cancel", () => pointer(document, "pointercancel")],
    ["Escape", () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))],
    ["window blur", () => window.dispatchEvent(new Event("blur"))],
  ])("%s returns the item, saves nothing and leaves the next click alone", (_, interrupt) => {
    const handle = document.body.appendChild(document.createElement("button"));
    const click = vi.fn();
    handle.addEventListener("click", click);
    const drag = { origin: () => ({ left: 10, top: 20 }), move: vi.fn(), commit: vi.fn(), cancel: vi.fn() };
    const dispose = installOverlayDrag(handle, drag);

    pointer(handle, "pointerdown");
    pointer(document, "pointermove", 30);
    interrupt();
    pointer(document, "pointermove", 60);
    pointer(handle, "pointerdown");
    pointer(handle, "pointerup");
    handle.click();

    expect(drag.move).toHaveBeenCalledExactlyOnceWith(40, 20);
    expect(drag.cancel).toHaveBeenCalledOnce();
    expect(drag.commit).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledOnce();
    dispose();
    handle.remove();
  });
});
