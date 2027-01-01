/**
 * A floating panel shows one thing at a time. A further choice in it, such as the icons of an `IconInput`, takes the
 * place of what the panel showed, which waits unseen as it was: never a second window over the first. This is the DOM
 * side of `picker-panel.tsx`; it knows nothing of what the step shows.
 */
import { bindLayer } from "@ui-sdk/core";
import { STEP_MOVE } from "./overlays";
import { type Stand, standing } from "./popover";

const TIMING: KeyframeAnimationOptions = { id: STEP_MOVE, duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "both" };
/** How far a step comes from the side, in px. */
const SLIDE = 28;
/** The room a held panel keeps to the edges of the window, in px, as `collisionPadding` of the pickers. */
const EDGE = 8;

/** `undefined` for a person who asks for less motion: the change is there at once. */
const move = (element: Element, frames: PropertyIndexedKeyframes) => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const moving = element.animate(frames, TIMING);
  // `fill` holds the last frame until this ends it; a move that another one replaces is cancelled there
  moving.finished.then(
    () => moving.cancel(),
    () => undefined,
  );
  return moving;
};

const isSheet = (surface: Element) => surface.getAttribute("data-presentation") === "sheet";

/** What a glide wrote into styles, taken back when it ends. */
const glides = new WeakMap<Element, () => void>();

/** Ends a glide that still runs and says how high the element showed in it. */
const settle = (element: HTMLElement) => {
  // a sheet glides by its place: what stands below the edge of the screen does not show
  const height = element.getBoundingClientRect().height - new DOMMatrixReadOnly(getComputedStyle(element).transform).m42;
  for (const animation of element.getAnimations()) if (animation.id === STEP_MOVE) animation.cancel();
  glides.get(element)?.();
  return height;
};

/**
 * Lets the height of an element glide from `before` to the one it has now, while its `parts` keep the size they have: a
 * list that scrolls in it is not squeezed on the way and keeps its place. A sheet is laid out once, as high as the higher
 * of the two, and moves up from the bottom of the screen or down below it, because core lays it out anew for each height.
 */
const glide = (element: HTMLElement, before: number, parts: readonly HTMLElement[]) => {
  const now = element.getBoundingClientRect().height;
  if (Math.abs(now - before) < 0.5) return;
  const sheet = isSheet(element);
  const away = `translateY(${Math.abs(now - before)}px)`;
  const sizes = parts.map((part) => [part, getComputedStyle(part).height, part.style.height, part.style.flex] as const);
  const moving = move(
    element,
    sheet
      ? { transform: now > before ? [away, "none"] : ["none", away] }
      : { height: [`${before}px`, `${now}px`], maxHeight: ["none", "none"], overflow: ["hidden", "hidden"] },
  );
  if (!moving) return;
  const { height, transform } = element.style;
  // the first frame stands in the style too: WebKit may draw one before it counts the animation
  if (sheet && now > before) element.style.transform = away;
  else element.style.height = `${before}px`;
  for (const [part, size] of sizes) {
    part.style.height = size;
    part.style.flex = "none";
  }
  const end = () => {
    // A sheet that closes meanwhile keeps its height and its place while it slides out. A new height would end that slide
    // (`holdSheetBottom`) and take the sheet away inside an observer's round, which WebKit reports as a resize loop.
    if (sheet && now < before && element.hasAttribute("data-closed")) {
      element.style.transform = away;
      return;
    }
    glides.delete(element);
    element.style.height = height;
    element.style.transform = transform;
    for (const [part, , own, flex] of sizes) {
      part.style.height = own;
      part.style.flex = flex;
    }
  };
  glides.set(element, end);
  moving.finished.then(end, () => undefined);
  return moving;
};

/** The parts of a surface that show and stand in its flow. */
const shownIn = (surface: Element) =>
  [...surface.children].filter(
    (part): part is HTMLElement =>
      part instanceof HTMLElement && part.offsetHeight > 0 && !/absolute|fixed/.test(getComputedStyle(part).position),
  );

/** Parts that take the place of others come from the side; those that come back, from the other side. */
const slide = (parts: readonly HTMLElement[], surface: Element, from: number) => {
  const x = getComputedStyle(surface).direction === "rtl" ? -from : from;
  for (const part of parts) move(part, { opacity: [0, 1], translate: [`${x}px 0`, "0 0"] });
};

/** The part of the window a person sees: an on-screen keyboard takes the rest. */
const view = () => {
  const visual = window.visualViewport;
  return {
    left: visual?.offsetLeft ?? 0,
    top: visual?.offsetTop ?? 0,
    width: visual?.width ?? window.innerWidth,
    height: visual?.height ?? window.innerHeight,
  };
};
const within = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** The panels that are held, with what lets go of each. A step that opens while the panel glides back holds it on. */
const held = new WeakMap<Element, { free: () => void; rest: () => void; release: () => void }>();

/**
 * Holds a floating panel where it stands: under its button its top stays, above it its bottom, so it does not jump to
 * the other side when a step is higher than the room there. It moves only as far as the window needs, keeps its width
 * and goes with its button when the page scrolls. A sheet stands on the bottom of the screen and needs no hold.
 *
 * Core places it at the line of that edge and on the side it has anyway: the adapter keeps the side of an open panel, so
 * a line meant for the other side put the panel one whole height off (#7405).
 */
const hold = (surface: HTMLElement) => {
  const host = standing.get(surface);
  if (!host || isSheet(surface)) return;
  const before = held.get(surface);
  if (before) return before.free();
  const box = surface.getBoundingClientRect();
  const above = surface.getAttribute("data-side") === "top";
  const { width } = surface.style;
  const limit = getComputedStyle(surface).maxHeight;
  const given = host.anchor();
  const anchor = given instanceof Element ? given : document.querySelector(`[aria-controls="${CSS.escape(surface.id)}"]`);
  let from = anchor?.getBoundingClientRect();
  let x = box.left;
  let edge = above ? box.bottom : box.top;
  const line = () => {
    // a button that is gone keeps the panel where it was
    if (anchor && from && anchor.getClientRects().length > 0) {
      const now = anchor.getBoundingClientRect();
      x += now.left - from.left;
      edge += now.top - from.top;
      from = now;
    }
    const { left, top, width, height } = view();
    const tall = surface.getBoundingClientRect().height;
    const end = top + height - EDGE;
    // where it is higher than the window has room for, its top shows
    const y = above ? Math.max(top + EDGE + tall, Math.min(edge, end)) : within(edge, top + EDGE, end - tall);
    return new DOMRect(within(x, left + EDGE, left + width - EDGE - box.width), y, box.width, 0);
  };
  const stand: Stand = {
    anchor: { getBoundingClientRect: line },
    side: above ? "top" : "bottom",
    sideOffset: 0,
    collisionPadding: 0,
  };
  // held, only the window limits its height, no longer the room beside its button
  const free = () => {
    surface.style.maxHeight = `${view().height - 2 * EDGE}px`;
  };
  surface.style.width = `${box.width}px`;
  free();
  window.visualViewport?.addEventListener("resize", free);
  host.hold(stand);
  held.set(surface, {
    free,
    // on the way back: the height it may have once it stands at its button again
    rest: () => {
      surface.style.maxHeight = limit;
    },
    release: () => {
      window.visualViewport?.removeEventListener("resize", free);
      held.delete(surface);
      surface.style.width = width;
      host.hold(undefined);
      // core first places it at its button and then finds the room there: until it has, the height it had there stays
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!held.has(surface)) surface.style.maxHeight = "";
        }),
      );
    },
  });
};

/**
 * Gives the focus to `target`, or to the surface around it where it takes none (gone or disabled), never to the page.
 *
 * Nothing scrolls for it. Core's sheet scrolls what gets the focus into sight and measures that at once, while the sheet
 * still stands between two heights, so it moved a control that shows (#7405). It passes over what does not scroll.
 */
const focusIn = (surface: HTMLElement, target: HTMLElement) => {
  const around: [HTMLElement, string][] = [];
  for (let part = isSheet(surface) ? target : null; part && surface.contains(part); part = part.parentElement)
    around.push([part, part.style.overflow]);
  for (const [part] of around) part.style.overflow = "hidden";
  target.focus({ preventScroll: true });
  for (const [part, overflow] of around) part.style.overflow = overflow;
  if (document.activeElement !== target) surface.focus({ preventScroll: true });
};

/** After a choice an application may disable or remove the button that has the focus again: the surface takes it over. */
const keepFocus = (surface: HTMLElement) =>
  setTimeout(() => {
    if (surface.isConnected && document.activeElement === document.body) surface.focus({ preventScroll: true });
  }, 50);

/**
 * `back` answers the one Escape or back gesture that comes first while the element shows. A half-typed value and
 * anything that opens above it still take theirs before.
 */
const answersBack = (element: HTMLElement, back: () => void) => {
  const unbind = bindLayer(element, { onDismiss: (reason) => reason === "escape-key" && back() });
  // core listens to Android's gesture for each of its windows; the one asked for last gets it
  const Watcher: (new () => EventTarget & { destroy: () => void }) | undefined = Reflect.get(window, "CloseWatcher");
  const watcher = Watcher && /Android/.test(navigator.userAgent) ? new Watcher() : undefined;
  watcher?.addEventListener("close", back);
  return () => {
    unbind();
    watcher?.destroy();
  };
};

/** Scrolls there, unless the content is there already: writing the same place would end a scroll of the person. */
const scrollTo = (scroller: HTMLElement, place: number) => {
  if (scroller.scrollTop !== place) scroller.scrollTop = place;
};

/** Whether what is done at `target` scrolls `scroller`, and not something that scrolls inside it, such as a list. */
const reaches = (scroller: HTMLElement, target: EventTarget | null) => {
  if (!(target instanceof Element) || !scroller.contains(target)) return false;
  for (let element: Element | null = target; element && element !== scroller; element = element.parentElement)
    if (element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)) return false;
  return true;
};

/**
 * Calls `answer` as a person scrolls: with the wheel, a finger, the scroll bar or a key, and also with Tab, which scrolls
 * to the next control. It comes before the scroll itself, so what `answer` changes is where that starts. Returns what
 * ends it.
 */
const whenScrolled = (scroller: HTMLElement, answer: (event: Event) => void) => {
  const listening = new AbortController();
  const { signal } = listening;
  const heard = (event: Event) => {
    if (reaches(scroller, event.target)) answer(event);
  };
  // not passive, or the browser would scroll before the answer
  scroller.addEventListener("wheel", (event) => !event.ctrlKey && event.deltaY !== 0 && heard(event), { passive: false, signal });
  scroller.addEventListener("touchmove", heard, { passive: true, signal });
  scroller.addEventListener("pointerdown", (event) => event.target === scroller && answer(event), { signal });
  // on the window, after the controls: a key that one of them has taken does not scroll
  const keys = /^(Tab|Home|End|Page(Up|Down)|Arrow(Up|Down))$/;
  window.addEventListener("keydown", (event) => !event.defaultPrevented && keys.test(event.key) && heard(event), { signal });
  return () => listening.abort();
};

/** The nearest scroller around a control, up to the panel it stands in. */
const scrollerOf = (control: HTMLElement, surface: HTMLElement) => {
  let element = control.parentElement;
  while (element && element !== surface && !/auto|scroll/.test(getComputedStyle(element).overflowY)) element = element.parentElement;
  return element ?? surface;
};

/** How far the content has to scroll, and no further, to show the whole control; 0 where it shows. */
const away = (scroller: HTMLElement, control: HTMLElement) => {
  const shown = scroller.getBoundingClientRect();
  const { top, bottom } = control.getBoundingClientRect();
  const below = bottom - shown.top - scroller.clientHeight;
  return below > 0 ? Math.min(below, top - shown.top) : Math.min(0, top - shown.top);
};
const show = (scroller: HTMLElement, control: HTMLElement) => {
  scroller.scrollTop += away(scroller, control);
};

/** Where the content of a panel that glides back from a step is scrolled to: the glide itself may cut that short. */
const comingBack = new WeakMap<Element, number>();

/**
 * Shows `step`, already the last child of `surface`, in the place of the panel's content, and gives the focus to
 * `first`. Returns what leaves it again; call it while the step still stands there. `from`, which opened it, then has the
 * focus again.
 */
export const showStep = (surface: HTMLElement, step: HTMLElement, from: HTMLElement, first: HTMLElement, back: () => void) => {
  step.style.display = "none";
  const stood = settle(surface);
  let scrolled = comingBack.get(surface) ?? surface.scrollTop;
  comingBack.delete(surface);
  scrollTo(surface, scrolled);
  const scroller = scrollerOf(from, surface);
  const cut = Math.abs(away(scroller, from));
  hold(surface);
  step.style.display = "";
  // the focus moves before the content goes, so it is never lost
  focusIn(surface, first);
  surface.setAttribute("data-step", "");
  surface.scrollTop = 0;
  glide(surface, stood, [step]);
  slide([step], surface, SLIDE);
  const unanswer = answersBack(step, back);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    unanswer();
    const height = settle(surface);
    const active = document.activeElement;
    const inside = step.contains(active) || active === document.body;
    surface.removeAttribute("data-step");
    if (inside) focusIn(surface, from);
    step.style.display = "none";
    held.get(surface)?.rest();
    surface.scrollTop = scrolled;
    // what came or went above the button meanwhile may have moved it out of sight
    if (document.activeElement === from && Math.abs(away(scroller, from)) > cut + 1) {
      show(scroller, from);
      scrolled = surface.scrollTop;
    }
    comingBack.set(surface, scrolled);
    const parts = shownIn(surface);
    const moving = glide(surface, height, parts);
    slide(parts, surface, -SLIDE);
    let quit: (() => void) | undefined;
    const end = () => {
      quit?.();
      if (surface.hasAttribute("data-step")) return;
      comingBack.delete(surface);
      held.get(surface)?.release();
      scrollTo(surface, scrolled);
      // a person may have gone to another control meanwhile
      const now = document.activeElement;
      if (now instanceof HTMLElement && now !== from && now !== surface && surface.contains(now)) show(scrollerOf(now, surface), now);
    };
    if (moving) {
      // a person who scrolls does not wait for the height, and scrolls on from where the content was
      quit = whenScrolled(surface, (event) => {
        settle(surface);
        end();
        // as high as the step was, the panel had nothing to scroll, so the browser would drop this turn of the wheel
        if (!(event instanceof WheelEvent) || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return;
        event.preventDefault();
        surface.scrollTop += event.deltaY;
      });
      moving.finished.then(end, () => quit?.());
    } else end();
    if (inside) keepFocus(surface);
  };
};
