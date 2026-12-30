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

const stepIn = new WeakMap<Element, HTMLElement>();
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
  const scrolled = comingBack.get(surface) ?? surface.scrollTop;
  comingBack.delete(surface);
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
    comingBack.set(surface, scrolled);
    const parts = shownIn(surface);
    const moving = glide(surface, height, parts);
    slide(parts, surface, -SLIDE);
    let quit: (() => void) | undefined;
    const end = () => {
      quit?.();
      if (stepIn.has(surface)) return;
      comingBack.delete(surface);
      held.get(surface)?.release();
      scrollTo(surface, scrolled);
      // a person may have gone to another control meanwhile
      const now = document.activeElement;
      if (now instanceof HTMLElement && now !== from && now !== surface && surface.contains(now)) show(surface, now);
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

/** What scrolls the panel under its control: the nearest scroller up to the window it stands in. */
const scrollerOf = (panel: HTMLElement, surface: HTMLElement) => {
  for (let element = panel.parentElement; element; element = element.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) return element;
    if (element === surface) return;
  }
};

/** The unfolded pickers of one scroller, in the order they came, and where the person was before the first of them. */
type Trip = {
  start: number;
  /** Where the pickers have scrolled the content to. Anywhere else, the person has scrolled. */
  along: number;
  /** `need` is how far the content scrolls for a picker; one that folds needs `folds` for each px it still has. */
  stops: Map<HTMLElement, { from: HTMLElement; need: number; folds?: number; hurry?: () => void }>;
  /** Ends the listening to the person. */
  quit: () => void;
};
const trips = new WeakMap<Element, Trip>();
const endTrip = (scroller: HTMLElement) => {
  trips.get(scroller)?.quit();
  trips.delete(scroller);
  scroller.style.overflowAnchor = "";
};

/**
 * Starts at `start`. A person who scrolls while a picker glides has the content to themselves: one that folds is gone at
 * once (`hurry`), so the scroll starts from where they were before it, and one that unfolds takes the content no further.
 */
const startTrip = (scroller: HTMLElement, start: number) => {
  const stops: Trip["stops"] = new Map();
  const quit = whenScrolled(scroller, (event) => {
    const gliding = [...stops].filter(([panel]) => glides.has(panel));
    // Tab goes on to the next control of the picker itself
    if (event instanceof KeyboardEvent && event.key === "Tab" && gliding.some(([panel]) => panel.contains(document.activeElement))) return;
    for (const [, { hurry }] of gliding) hurry?.();
    if (gliding.some(([, { hurry }]) => !hurry)) endTrip(scroller);
  });
  const trip: Trip = { start, along: start, stops, quit };
  trips.set(scroller, trip);
  // Chromium keeps in mind a place that folding has cut short, and would scroll there as the next picker comes
  scroller.style.overflowAnchor = "none";
  return trip;
};

/** The trip that still goes on: a person who has scrolled since stays where they are. */
const tripOf = (scroller: HTMLElement | undefined) => {
  const trip = scroller && trips.get(scroller);
  if (!trip) return;
  if (Math.abs(scroller.scrollTop - trip.along) < 1) return trip;
  endTrip(scroller);
};

/**
 * Scrolls the content from where the person was, down only as far as shows its pickers, and never past their controls.
 * The place follows from what shows, so in whatever order pickers come and go, the last one leaves the content where it
 * was. The browser may have a part in it: under a last field a picker covers what stood out of that, so the content has
 * less to scroll.
 */
const travel = (scroller: HTMLElement) => {
  const trip = trips.get(scroller);
  if (!trip) return;
  const { top } = scroller.getBoundingClientRect();
  let place = trip.start;
  for (const [panel, stop] of trip.stops) {
    const lower = scroller.scrollTop - place - top;
    const below = panel.getBoundingClientRect().bottom + EDGE + lower - scroller.clientHeight;
    const room = stop.from.getBoundingClientRect().top - EDGE + lower;
    const need = Math.max(0, Math.min(below, room));
    if (stop.folds !== undefined) stop.need = stop.folds * panel.offsetHeight;
    // one that unfolds again on its way back has not reached yet what it needs
    else stop.need = glides.has(panel) ? Math.max(stop.need, need) : need;
    place += stop.need;
  }
  scrollTo(scroller, place);
  trip.along = scroller.scrollTop;
};

/** Scrolls the content as little as shows the whole control: what came above it meanwhile has moved it down. */
const show = (scroller: HTMLElement, from: HTMLElement) => {
  const shown = scroller.getBoundingClientRect();
  const { top, bottom } = from.getBoundingClientRect();
  const below = bottom - shown.top - scroller.clientHeight;
  scroller.scrollTop += below > 0 ? Math.min(below, top - shown.top) : Math.min(0, top - shown.top);
};

/** The control outside the pickers a person has gone to: it stays in sight while they come and go. */
const goneTo = (scroller: HTMLElement) => {
  const now = document.activeElement;
  const picks = [...(trips.get(scroller)?.stops.values() ?? [])].some(({ from }) => from === now);
  if (now instanceof HTMLElement && now !== scroller && scroller.contains(now) && !now.closest(".k2-below") && !picks) return now;
};

const inSight = (scroller: HTMLElement, control: HTMLElement) => {
  const shown = scroller.getBoundingClientRect();
  const { top, bottom } = control.getBoundingClientRect();
  return bottom > shown.top && top < shown.top + scroller.clientHeight;
};

type Room = {
  /** How high the dialog may get for its own content, unless the window has changed since. */
  most?: number;
  /** The pickers that are unfolded, with how high each needs the dialog. */
  needs: Map<HTMLElement, number>;
  /** Lets a height the dialog has given its content follow the pickers. */
  grow: () => void;
  /**
   * Gives the dialog back what it had. `back` scrolls its content, before the dialog shows the field in use for a status
   * that has changed. Says whether the content or the window has changed.
   */
  close: (back: () => void) => boolean;
};
const opened = new WeakMap<Element, Room>();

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
    needs: new Map(),
    grow: () => {
      if (height)
        content.style.height = `calc(${height} + ${[...room.needs.keys()].reduce((sum, panel) => sum + panel.offsetHeight, 0)}px)`;
    },
    close: (back) => {
      removeEventListener("resize", resized);
      window.visualViewport?.removeEventListener("resize", turned);
      dialog.style.maxHeight = "";
      content.style.height = height;
      back();
      const same = Math.abs(content.scrollHeight - full) <= 1;
      tell(false, !same || (words() === said ? undefined : false));
      return !same;
    },
  };
  return room;
};

/**
 * A dialog that a picker unfolds in keeps its top, and the phone's sheet its height, so the field stays where the person
 * pressed it: a dialog grows down as far as its air allows, and then what stands under the picker scrolls out of sight.
 * Only a picker that does not fit even then makes it higher, as far as that needs. This says how high the dialog may get;
 * where it stands is its own (`dialogRooms`). A `stage`, a drawer and settings have one size and no such room. Returns
 * what gives the room of the picker back, and says as `Room.close` whether something has changed.
 */
const limit = (dialog: HTMLElement, panel: HTMLElement, from: HTMLElement, scroller: HTMLElement | undefined) => {
  const tell = scroller && !dialog.matches("[data-stage]") && dialogRooms.get(scroller);
  if (!tell)
    return (back: () => void) => {
      back();
      return false;
    };
  let room = opened.get(dialog);
  if (!room) {
    // the dialog as it is without the picker
    panel.hidden = true;
    room = openRoom(dialog, scroller, tell);
    panel.hidden = false;
    opened.set(dialog, room);
  }
  const { needs, grow, close } = room;
  const apply = () => {
    if (room.most) dialog.style.maxHeight = `${Math.max(room.most, ...needs.values())}px`;
  };
  const need = panel.getBoundingClientRect().bottom - from.getBoundingClientRect().top + 2 * EDGE;
  const air = isSheet(dialog) ? 48 : 64;
  needs.set(panel, Math.min(need + dialog.offsetHeight - scroller.offsetHeight, window.innerHeight - air));
  apply();
  return (back: () => void) => {
    needs.delete(panel);
    if (needs.size) {
      grow();
      apply();
      back();
      return false;
    }
    opened.delete(dialog);
    return close(back);
  };
};

/**
 * The row whose lines the field of a picker shares: name, control and message. While a picker shows in it, it has one
 * more, or the picker would lie on the message.
 */
const rowOf = (panel: HTMLElement) => {
  const field = panel.parentElement;
  if (!field || !getComputedStyle(field).gridTemplateRows.startsWith("subgrid")) return;
  let row = field.closest(".k2-frow");
  while (row?.parentElement?.matches(".k2-frow")) row = row.parentElement;
  return row;
};

/**
 * Lets a panel unfold under its control, `from`, and gives the focus to `first`; the content scrolls along (`travel`).
 * Returns what folds it; `gone` runs once it has no height, unless it unfolds again before.
 */
export const unfold = (surface: HTMLElement, panel: HTMLElement, from: HTMLElement, first: HTMLElement, back: () => void) => {
  const scroller = scrollerOf(panel, surface);
  const at = scroller?.scrollTop ?? 0;
  const trip = scroller && (tripOf(scroller) ?? startTrip(scroller, at));
  trip?.stops.set(panel, { from, need: trip.stops.get(panel)?.need ?? 0 });
  const folding = glides.has(panel);
  const stood = folding ? settle(panel) : 0;
  panel.inert = false;
  const drop = limit(surface, panel, from, scroller);
  const row = rowOf(panel);
  row?.setAttribute("data-unfolded", "");
  const unfolding = glide(panel, stood, shownIn(panel));
  let left = false;
  /** The control the person has gone to and then scrolled away from. */
  let leftAlone: HTMLElement | undefined;
  const stay = () => {
    const other = scroller && goneTo(scroller);
    if (other && other !== leftAlone && other !== from) show(scroller, other);
  };
  const follow = () => {
    opened.get(surface)?.grow();
    // unfolding, a person who scrolls ends the trip
    if (!scroller || !(left || trips.has(scroller))) return;
    travel(scroller);
    stay();
  };
  /** On every frame while the picker glides, either way. */
  const along = () => {
    follow();
    if (glides.has(panel)) requestAnimationFrame(along);
  };
  opened.get(surface)?.grow();
  first.focus({ preventScroll: true });
  // Chromium on a phone scrolls to it all the same, and past what `travel` allows
  if (scroller) scrollTo(scroller, at);
  // one that was folding has its frames already
  if (folding) follow();
  else along();
  unfolding?.finished.then(follow, () => undefined);
  const unanswer = answersBack(panel, back);
  return (gone?: () => void) => {
    if (left) return;
    left = true;
    unanswer();
    const stop = tripOf(scroller)?.stops.get(panel);
    const other = scroller && goneTo(scroller);
    // where nobody has scrolled, the browser has yet to bring it into sight: WebKit does that a moment after the focus
    if (other && !stop && !inSight(scroller, other)) leftAlone = other;
    if (panel.contains(document.activeElement)) {
      const place = scroller?.scrollTop ?? 0;
      focusIn(surface, from);
      if (scroller) scrollTo(scroller, place);
      keepFocus(surface);
    }
    const end = () => {
      glides.get(panel)?.();
      const place = scroller?.scrollTop ?? 0;
      panel.hidden = true;
      const others = row?.querySelectorAll(".k2-below").length ?? 0;
      if (others < 2) row?.removeAttribute("data-unfolded");
      const goes = scroller && trips.get(scroller);
      goes?.stops.delete(panel);
      const changed = drop(() => {
        if (!scroller) return;
        scrollTo(scroller, place);
        travel(scroller);
      });
      if (changed && scroller && goes) show(scroller, from);
      stay();
      if (scroller && !goes?.stops.size) endTrip(scroller);
      gone?.();
    };
    if (!gone) return end();
    const gliding = glides.has(panel);
    const height = settle(panel);
    const parts = shownIn(panel);
    panel.inert = true;
    if (stop) {
      stop.folds = stop.need / Math.max(1, height);
      stop.hurry = () => {
        settle(panel);
        end();
      };
    }
    const away = move(panel, { height: [`${height}px`, "0px"], overflow: ["hidden", "hidden"] });
    if (!away) return end();
    for (const part of parts) part.style.flex = "none";
    glides.set(panel, () => {
      glides.delete(panel);
      for (const part of parts) part.style.flex = "";
    });
    if (gliding) follow();
    else along();
    away.finished.then(end, () => undefined);
  };
};
