import { escapeLeft, holdEscape, noteOpened } from "../internal/open-layers";
import { phoneQuery } from "./phone";

/**
 * The phone's sheet of a detail (`Pane detail phone="sheet"`): while the window is a phone (below 1024 px, the one query
 * of v2.css for the phone layout), the detail stands over what it belongs to as a sheet (v2.css draws it: the dimmed
 * content, the sheet 14 px below the top, its grip). This module gives it what a sheet does: it is a modal dialog for
 * assistive technology, the focus goes into it and stays there, and Escape, a tap on the dimmed content or a swipe
 * down on its grip or head close it. Closing presses the pane's way back, so its address, `onNavigate` and the focus
 * that goes back to what opened it stay as the way back has them. On a wider window it does nothing.
 */

const focusable =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** What a finger on the head may still press or type into: no swipe starts there. */
const control =
  "a, button, input, select, textarea, label, [contenteditable], [role='button'], [role='menuitem'], [tabindex]:not([tabindex='-1'])";
/** A swipe closes where it went down a quarter of the sheet's height, or quicker than this (px per ms) beyond 32 px. */
const flick = 0.5;
/** Movement before a finger is a swipe and not a tap. */
const slop = 6;

export const watchPaneSheet = (pane: HTMLElement): (() => void) => {
  const media = matchMedia(phoneQuery);
  let stopActive: (() => void) | undefined;

  const close = () => pane.querySelector<HTMLElement>(":scope > .k2-pane-back > :is(a, button)")?.click();
  const top = () => Number.parseFloat(getComputedStyle(pane).getPropertyValue("--k2-sheet-top")) || 0;

  const start = () => {
    const role = pane.getAttribute("role");
    const tabIndex = pane.getAttribute("tabindex");
    pane.setAttribute("role", "dialog");
    pane.setAttribute("aria-modal", "true");
    noteOpened(pane);
    // the focus goes into the sheet, so a keyboard and a screen reader are where the eye is
    if (!pane.contains(document.activeElement)) {
      pane.tabIndex = -1;
      pane.focus({ preventScroll: true });
    }

    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        // What the sheet holds decides first, also with a handler that Solid runs at the document. This listener comes
        // after all of them there.
        holdEscape(pane);
        const last = (late: KeyboardEvent) => {
          if (late !== event || !escapeLeft(event, pane)) return;
          event.preventDefault();
          close();
        };
        pane.ownerDocument.addEventListener("keydown", last, { once: true });
        return;
      }
      if (event.key !== "Tab") return;
      // the focus goes round inside the sheet
      const inside = [...pane.querySelectorAll<HTMLElement>(focusable)].filter((element) => element.getClientRects().length > 0);
      if (inside.length === 0) {
        event.preventDefault();
        return;
      }
      const first = inside[0]!;
      const last = inside.at(-1)!;
      const at = document.activeElement;
      if (event.shiftKey && (at === first || at === pane)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && at === last) {
        event.preventDefault();
        first.focus();
      }
    };

    // a tap on the dimmed content above the sheet closes it
    const click = (event: MouseEvent) => {
      if (event.target === pane && event.clientY < top()) close();
    };

    // a swipe down on the grip or the head moves the sheet with the finger and closes it past a quarter of its height
    let drag: { id: number; y: number; at: number; moved: boolean } | undefined;
    const set = (dy: number) => pane.style.setProperty("--k2-sheet-drag", `${dy}px`);
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || drag) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const onGrip = target === pane && event.clientY >= top() && event.clientY < top() + 24;
      const onHead = pane.querySelector(':scope > [data-slot="head"]')?.contains(target) ?? false;
      if (!onGrip && !(onHead && !target.closest(control))) return;
      drag = { id: event.pointerId, y: event.clientY, at: event.timeStamp, moved: false };
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dy = Math.max(0, event.clientY - drag.y);
      if (!drag.moved && dy < slop) return;
      if (!drag.moved) {
        drag.moved = true;
        pane.setAttribute("data-dragging", "");
        pane.setPointerCapture(event.pointerId);
      }
      set(dy);
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const { y, at, moved } = drag;
      drag = undefined;
      pane.removeAttribute("data-dragging");
      if (!moved) return;
      const dy = Math.max(0, event.clientY - y);
      const speed = dy / Math.max(1, event.timeStamp - at);
      if (dy > (pane.clientHeight - top()) / 4 || (dy > 32 && speed > flick)) close();
      // a sheet that stays (no way back took it away) settles back
      set(0);
    };
    const cancel = () => {
      if (!drag) return;
      drag = undefined;
      pane.removeAttribute("data-dragging");
      set(0);
    };

    pane.addEventListener("keydown", keydown);
    pane.addEventListener("click", click);
    pane.addEventListener("pointerdown", down);
    pane.addEventListener("pointermove", move);
    pane.addEventListener("pointerup", up);
    pane.addEventListener("pointercancel", cancel);
    stopActive = () => {
      pane.removeEventListener("keydown", keydown);
      pane.removeEventListener("click", click);
      pane.removeEventListener("pointerdown", down);
      pane.removeEventListener("pointermove", move);
      pane.removeEventListener("pointerup", up);
      pane.removeEventListener("pointercancel", cancel);
      if (role === null) pane.removeAttribute("role");
      else pane.setAttribute("role", role);
      pane.removeAttribute("aria-modal");
      if (tabIndex === null) pane.removeAttribute("tabindex");
      else pane.setAttribute("tabindex", tabIndex);
      pane.removeAttribute("data-dragging");
      pane.style.removeProperty("--k2-sheet-drag");
      stopActive = undefined;
    };
  };

  const follow = () => {
    if (media.matches && !stopActive) start();
    else if (!media.matches) stopActive?.();
  };
  follow();
  media.addEventListener("change", follow);
  return () => {
    media.removeEventListener("change", follow);
    stopActive?.();
  };
};
