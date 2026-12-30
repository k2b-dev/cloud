/**
 * A floating panel shows one thing at a time. A further choice in it, such as the icons of an `IconInput`, takes the
 * place of what the panel showed, which waits unseen as it was: never a second window over the first. In a dialog the
 * choice unfolds under its control instead. This is the DOM side of `picker-panel.tsx`.
 */
import { bindLayer } from "@ui-sdk/core";
import { dialogRooms } from "./dialog-room";
import { STEP_MOVE, type Stand, standing } from "./overlays";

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

/** Gives the focus to `target`, or to the surface around it where it takes none (gone or disabled), never to the page. */
const focusIn = (surface: HTMLElement, target: HTMLElement) => {
  target.focus({ preventScroll: true });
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

const stepIn = new WeakMap<Element, HTMLElement>();

/**
 * Shows `step`, already the last child of `surface`, in the place of the panel's content, and gives the focus to
 * `first`. Returns what leaves it again; call it while the step still stands there. `from`, which opened it, then has the
 * focus again.
 */
export const showStep = (surface: HTMLElement, step: HTMLElement, from: HTMLElement, first: HTMLElement, back: () => void) => {
  step.style.display = "none";
  const stood = settle(surface);
  const scrolled = surface.scrollTop;
  hold(surface);
  step.style.display = "";
  // the focus moves before the content goes, so it is never lost
  first.focus({ preventScroll: true });
  surface.setAttribute("data-step", "");
  stepIn.set(surface, step);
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
    stepIn.delete(surface);
    if (inside) focusIn(surface, from);
    step.style.display = "none";
    held.get(surface)?.rest();
    surface.scrollTop = scrolled;
    const parts = shownIn(surface);
    const moving = glide(surface, height, parts);
    slide(parts, surface, -SLIDE);
    const end = () => {
      if (stepIn.has(surface)) return;
      held.get(surface)?.release();
      surface.scrollTop = scrolled;
    };
    if (moving) moving.finished.then(end, end);
    else end();
    if (inside) keepFocus(surface);
  };
};

/** What scrolls the panel under its control: the nearest scroller up to the window it stands in. */
const scrollerOf = (panel: HTMLElement, surface: HTMLElement) => {
  for (let element = panel.parentElement; element; element = element.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) return element;
    if (element === surface) return;
  }
};

type Room = {
  /** How high the dialog may get for its own content, unless the window has changed since. */
  most?: number;
  /** The pickers that are unfolded, with how high each needs the dialog. */
  needs: Set<{ panel: HTMLElement; height: number }>;
  /** Lets a height the dialog has given its content follow the pickers. */
  grow: () => void;
  /** Gives the dialog back what it had. */
  close: () => void;
};
const opened = new WeakMap<HTMLElement, Room>();

/** Opens a dialog for pickers, until `close`. A status that takes room of the content has given that a height of its own. */
const openRoom = (dialog: HTMLElement, content: HTMLElement, tell: NonNullable<ReturnType<typeof dialogRooms.get>>): Room => {
  const words = () => dialog.querySelector(".k2-dialog-status")?.textContent;
  const stood = dialog.offsetHeight;
  tell(true);
  const most = isSheet(dialog) ? stood : window.innerHeight - 32 - Number.parseFloat(getComputedStyle(dialog).marginTop);
  let { height } = content.style;
  const said = words();
  let full = content.scrollHeight;
  // a window of another size lays the dialog out anew, and so does the keyboard of a phone
  const turned = () => {
    full = Number.NaN;
    height = content.style.height = "";
  };
  const resized = () => {
    turned();
    room.most = undefined;
    dialog.style.maxHeight = "";
  };
  addEventListener("resize", resized);
  window.visualViewport?.addEventListener("resize", turned);
  const room: Room = {
    most,
    needs: new Set(),
    grow: () => {
      if (height) content.style.height = `calc(${height} + ${[...room.needs].reduce((sum, { panel }) => sum + panel.offsetHeight, 0)}px)`;
    },
    close: () => {
      removeEventListener("resize", resized);
      window.visualViewport?.removeEventListener("resize", turned);
      dialog.style.maxHeight = "";
      content.style.height = height;
      const same = Math.abs(content.scrollHeight - full) <= 1;
      tell(false, !same || (words() === said ? undefined : false));
    },
  };
  return room;
};

/**
 * A dialog that a picker unfolds in keeps its top, and the phone's sheet its height, so the field stays where the person
 * pressed it: a dialog grows down as far as its air allows, and then what stands under the picker scrolls out of sight.
 * Only a picker that does not fit even then makes it higher, as far as that needs. This says how high the dialog may get;
 * where it stands is its own (`dialogRooms`). A `stage`, a drawer and settings have one size and no such room.
 */
const limit = (dialog: HTMLElement, panel: HTMLElement, from: HTMLElement, scroller: HTMLElement | undefined) => {
  const tell = scroller && !dialog.matches("[data-stage]") && dialogRooms.get(scroller);
  if (!tell) return { grow: () => {}, drop: () => {} };
  /** Runs `change` as if the picker were not there; the content keeps its scroll place. */
  const without = <T>(change: () => T) => {
    const { scrollTop } = scroller;
    panel.style.display = "none";
    const result = change();
    panel.style.display = "";
    return { result, scrollTop };
  };
  const { result: room, scrollTop } = without(() => opened.get(dialog) ?? openRoom(dialog, scroller, tell));
  opened.set(dialog, room);
  const own = { panel, height: 0 };
  room.needs.add(own);
  const apply = () => {
    if (room.most) dialog.style.maxHeight = `${Math.max(room.most, ...[...room.needs].map((need) => need.height))}px`;
  };
  const need = panel.getBoundingClientRect().bottom - from.getBoundingClientRect().top + 2 * EDGE;
  const air = isSheet(dialog) ? 48 : 64;
  own.height = Math.min(need + dialog.offsetHeight - scroller.offsetHeight, window.innerHeight - air);
  apply();
  scroller.scrollTop = scrollTop;
  /** On every frame while the picker glides. */
  const grow = () => {
    if (!room.needs.has(own)) return;
    room.grow();
    if (glides.has(panel)) requestAnimationFrame(grow);
  };
  const drop = () => {
    room.needs.delete(own);
    if (room.needs.size) {
      room.grow();
      return apply();
    }
    opened.delete(dialog);
    scroller.scrollTop = without(room.close).scrollTop;
  };
  return { grow, drop };
};

/**
 * Lets a panel unfold under its control, `from`, and gives the focus to `first`. The content scrolls along only as far as
 * shows the panel, and never past the control. Returns what folds it; `gone` runs once it has no height, unless it
 * unfolds again before.
 */
export const unfold = (surface: HTMLElement, panel: HTMLElement, from: HTMLElement, first: HTMLElement, back: () => void) => {
  const scroller = scrollerOf(panel, surface);
  const stood = glides.has(panel) ? settle(panel) : 0;
  panel.inert = false;
  const { grow, drop } = limit(surface, panel, from, scroller);
  const start = scroller?.scrollTop ?? 0;
  const moving = glide(panel, stood, shownIn(panel));
  grow();
  const full = panel.scrollHeight;
  first.focus({ preventScroll: true });
  // Chromium on a phone scrolls to it all the same, and past what `follow` allows
  if (scroller) scroller.scrollTop = start;
  /**
   * Where the content is scrolled to once the panel shows; it goes back to `start` as that folds. The browser may have a
   * part in it: under a last field the panel covers what stood out of that, so the content has less to scroll.
   */
  let along = start;
  let left = false;
  const follow = () => {
    if (!scroller || left) return;
    const shown = scroller.getBoundingClientRect();
    const below = panel.getBoundingClientRect().bottom + EDGE - shown.top - scroller.clientHeight;
    const room = from.getBoundingClientRect().top - shown.top - EDGE;
    if (below > 0 && room > 0) scroller.scrollTop += Math.min(below, room);
    along = scroller.scrollTop;
    if (glides.has(panel)) requestAnimationFrame(follow);
  };
  follow();
  moving?.finished.then(follow, () => undefined);
  const unanswer = answersBack(panel, back);
  return (gone?: () => void) => {
    if (left) return;
    left = true;
    unanswer();
    if (panel.contains(document.activeElement)) {
      focusIn(surface, from);
      keepFocus(surface);
    }
    if (!gone) return drop();
    const height = settle(panel);
    const parts = shownIn(panel);
    panel.inert = true;
    // a person who has scrolled since stays where they are
    const returns = scroller && Math.abs(scroller.scrollTop - along) < 1;
    const end = () => {
      glides.get(panel)?.();
      drop();
      if (returns) scroller.scrollTop = start;
      gone();
    };
    const folding = move(panel, { height: [`${height}px`, "0px"], overflow: ["hidden", "hidden"] });
    if (!folding) return end();
    for (const part of parts) part.style.flex = "none";
    glides.set(panel, () => {
      glides.delete(panel);
      for (const part of parts) part.style.flex = "";
    });
    grow();
    const unfollow = () => {
      if (!returns || !panel.inert || !glides.has(panel)) return;
      scroller.scrollTop = start + (along - start) * Math.min(1, panel.offsetHeight / full);
      requestAnimationFrame(unfollow);
    };
    unfollow();
    folding.finished.then(end, drop);
  };
};
