import { showPopover } from "../../internal/top-layer";
import type { Calendar } from "./calendar";
import { clamp, DAY_MINUTES, dayOfKey } from "./days";
import { editMessages } from "./edit-messages";
import { type Entry, STEP_MINUTES, spanDays } from "./entries";
import { canMove, canResize } from "./entry";
import { GLIDE, isStill } from "./glide";
import { blockOf, createMarks, element } from "./marks";
import { type Carried, FINGER_WOBBLE, type Pressed } from "./press";
import type { Saving } from "./saving";
import { type Aim, type Hold, offsetIn, sameTimes, type Times, targetOf } from "./target";
import { eventTone, toneStyle } from "./tones";
import type { TimeCalendarIncoming } from "./types";
import type { Spot } from "./view";
import type { Point } from "./zoom";

/** Px between what the pointer holds and the edges around it. */
const EDGE = 4;
/** How far above a finger its picture stands, and below the edge of it for a mouse. */
const ABOVE_FINGER = 62;
const BELOW_MOUSE = 16;
/** Farther than any edge that rolls the picture on is wide. */
const OFF_EDGE = 40;

/** The views where something can be picked up and put down. */
const CARRIES = new Set(["weeks", "hours", "phone"]);

const CURSORS: Readonly<Record<string, string>> = { move: "grabbing", width: "ew-resize", height: "ns-resize" };

type Box = { left: number; top: number; right: number; bottom: number };
const isIn = ({ left, top, right, bottom }: Box, { x, y }: Point) => x >= left && x <= right && y >= top && y <= bottom;

/** Something small that hangs at the pointer, above everything on the page. */
const float = (root: HTMLElement, made: HTMLElement): HTMLElement => {
  made.classList.add("k2-tcal-float");
  made.setAttribute("popover", "manual");
  made.setAttribute("aria-hidden", "true");
  root.append(made);
  showPopover(made);
  return made;
};

export type CarryOptions = {
  root: HTMLElement;
  area: HTMLElement;
  calendar: Calendar;
  saving: Saving;
  entryOf: (id: string) => Entry | undefined;
  find: (id: string) => HTMLElement | undefined;
  /** The free day or time below a point, where something new can go. */
  freeAt: (target: EventTarget | null, at: Point) => Spot | undefined;
  mayCreate: () => boolean;
  /** Something new was drawn from one time to another, and the pointer let go. */
  drawn: (times: Times) => void;
  /** Ends what the pointer holds, because it is no longer there. */
  stop: () => void;
};

/**
 * Moving, pulling and drawing with the pointer, the same in every view: the view says what lies below a point and rolls at
 * its edges, `target.ts` works out where it lands, and `press.ts` decides when a press becomes one of these. All of it
 * goes straight to the elements, because it changes in every frame.
 */
export const createCarry = (options: CarryOptions) => {
  const { root, area, calendar, saving } = options;
  const marks = createMarks(calendar);
  const words = () => calendar.words();
  const inHours = () => calendar.view() === "hours";

  /** The day under a point, and its minute as well while something counts in minutes. */
  const aimAt = (at: Point, exact = false): Aim | undefined => {
    const spot = calendar.handle()?.spotAt(at, exact);
    return spot && { day: spot.day, ...minuteAt(at, spot.day) };
  };
  /** Also above and below the hours in the picture, where they go on. */
  const minuteAt = (at: Point, day: number): { minute: number } | undefined => {
    const rect = inHours() ? calendar.handle()?.rectOf({ day, from: 0, to: DAY_MINUTES }) : undefined;
    return rect?.height ? { minute: clamp(((at.y - rect.top) / rect.height) * DAY_MINUTES, 0, DAY_MINUTES) } : undefined;
  };

  /** What hangs at the pointer says where it would land. */
  const said = (times: Times, by: "days" | "minutes", task: boolean): string => {
    const { from, to, allDay } = times;
    if (by === "minutes") return task ? words().time(from) : words().times(from, to);
    const { first, last } = spanDays({ ...times, task }, calendar.zone());
    return allDay ? words().span(first, last, { year: false }) : `${words().date(first, { year: false })}, ${words().time(from)}`;
  };

  /** Holds something from now on until it is dropped or cancelled. */
  const carry = (
    held: {
      hold: Hold;
      entry?: Entry;
      /** Something from outside, which has no entry. */
      item?: TimeCalendarIncoming;
      /** The element it was taken by, and where in it. */
      from?: { rect: DOMRect; row: number };
      start: Point;
      /** Whether this person may still do it. The application can close an entry at any moment. */
      may: (entry: Entry | undefined) => boolean;
      drop: (times: Times, keys: { alt: boolean }) => void;
    },
    { finger, alt: altHeld }: { finger: boolean; alt: boolean },
  ): Carried => {
    // What still glides back to its old place is there now.
    flying();
    // An open zoom would come to rest under what is held, and the day below the pointer would be another one.
    calendar.begin();
    // The view may still count the wait of the last drag, which ended at an edge.
    calendar.handle()?.rollAt(undefined, { time: calendar.clock.now(), ms: 0 });
    let { hold } = held;
    let entry = held.entry;
    const copies = () => entry !== undefined && hold.kind === "move" && calendar.props.onCopy !== undefined;
    /** The calendar has the entry. One that only the list of a day knows can still arrive while it is held. */
    let known = false;
    const moving = hold.kind === "move" || hold.kind === "incoming";
    const byMinutes = hold.kind !== "incoming" && hold.by === "minutes";
    /** What is held is there and open to this person. The newest times count, because others may have changed them. */
    const stillHeld = (): boolean => {
      // Nobody holds anything in a calendar that the page hides, and there nothing has a place.
      if (calendar.isHidden()) return false;
      const found = entry && calendar.index().get(entry.id);
      if (found) known = true;
      const now = known ? found : entry;
      if ((entry && !now) || !held.may(now)) return false;
      if (!entry || !now || now === entry) return true;
      // Whole days and hours are held in different ways, so one that turned into the other is let go.
      if (now.allDay !== entry.allDay || now.bar !== entry.bar || now.task !== entry.task) return false;
      entry = now;
      if ("entry" in hold) hold = { ...hold, entry: now, length: saving.lengthOf(now) };
      return true;
    };
    const title = entry ? entry.title || words().messages.untitled : (held.item?.title ?? words().messages.newEvent);
    const release = calendar.keep();
    let last = held.start;
    /** Where a jump found the pointer. What was asked for stands until the hand has left the edge it may be at. */
    let jumpedAt: Point | undefined;
    let rolling = false;
    const unwatch = calendar.moves(() => {
      if (!rolling) jumpedAt = last;
    });
    /** The calendar changed its place or size and left the pointer beside it. No edge counts until the pointer is back. */
    let isLeft = false;
    /** Where the calendar stood in the last picture. */
    let stood: string | undefined;
    /** Whether an edge of the calendar can mean this point. What comes from outside has to be over the picture for it. */
    const isAtCalendar = (at: Point): boolean => {
      const box = (held.item ? area : root).getBoundingClientRect();
      const now = [box.left, box.top, box.right, box.bottom].join(" ");
      const inside = isIn(box, at);
      if (inside) isLeft = false;
      else if (stood !== undefined && stood !== now) isLeft = true;
      stood = now;
      if (inside || isLeft || held.item) return inside;
      // Past the edge of the window there is nothing else to point at, so there it counts as being at that edge.
      const { clientWidth, clientHeight } = document.documentElement;
      return isIn(box, { x: clamp(at.x, 0, clientWidth), y: clamp(at.y, 0, clientHeight) });
    };
    /** Rolls on at the edge, which is a jump itself where it turns the page. */
    const rollOn = (at: Point, frame: { time: number; ms: number }) => {
      last = at;
      if (jumpedAt && Math.hypot(at.x - jumpedAt.x, at.y - jumpedAt.y) > OFF_EDGE) jumpedAt = undefined;
      const counts = isAtCalendar(at) && !jumpedAt;
      rolling = true;
      roll(counts ? at : undefined, byMinutes, moving, frame);
      rolling = false;
    };
    const stop = new AbortController();
    let alt = altHeld && copies();
    /** A finger that holds still trembles. Until it goes further, what it holds is where it was taken. */
    let still = finger;
    const aimed = (at: Point): Point => {
      if (still && Math.hypot(at.x - held.start.x, at.y - held.start.y) > FINGER_WOBBLE) still = false;
      return still ? held.start : at;
    };
    let target: Times | undefined;
    let ghost: HTMLElement | undefined;
    let ghostText: HTMLElement | undefined;
    let ghostSize = { width: 0, height: 0 };
    let ghostAt = { left: 0, top: 0 };
    let note: HTMLElement | undefined;
    let saidLast = "";

    const does = moving ? "move" : hold.kind === "new" ? "new" : byMinutes ? "height" : "width";
    root.dataset.carrying = does;
    let below: HTMLElement | undefined;
    /** Only what lies below the pointer gets its cursor. On the calendar it would be a new style for everything inside of it. */
    const showCursor = (at?: Point) => {
      const found = at && CURSORS[does] && !finger ? document.elementFromPoint(at.x, at.y) : undefined;
      const next = found instanceof HTMLElement && root.contains(found) ? found : undefined;
      if (next === below) return;
      below?.style.removeProperty("cursor");
      next?.style.setProperty("cursor", CURSORS[does]!);
      below = next;
    };
    getSelection()?.removeAllRanges();
    calendar.closeWindow();
    const showOld = () => {
      if (entry) calendar.setCarried(moving && alt ? undefined : { id: entry.id, as: moving ? "move" : "size" });
    };
    showOld();
    const setAlt = (now: boolean) => {
      if (now === alt || !copies()) return;
      alt = now;
      showOld();
    };
    // Alt says copy, and Escape belongs to `press.ts`. Every other key would turn the picture, open something or take the
    // last change back below what is held, so it does nothing. Only the browser keeps its own with Ctrl or ⌘.
    const pressedKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      event.stopPropagation();
      if (!event.ctrlKey && !event.metaKey) event.preventDefault();
      if (event.key === "Alt") setAlt(event.type === "keydown");
    };
    // Letting go asks the pointer, so what shows follows it as well: the page does not hear of a key while another window has the focus.
    window.addEventListener("pointermove", (event) => setAlt(event.altKey), { signal: stop.signal });
    window.addEventListener("keydown", pressedKey, { capture: true, signal: stop.signal });
    window.addEventListener("keyup", pressedKey, { capture: true, signal: stop.signal });

    /** In the hours an entry keeps its height; everywhere else a small card says what it is. */
    const makeGhost = () => {
      const event = entry?.event ?? { ...(held.item?.color !== undefined && { color: held.item.color }) };
      const rect = held.from?.rect;
      let made: HTMLElement;
      if (byMinutes && rect && entry && !entry.task) {
        const column = calendar.columns().column;
        made = blockOf({ entry, title }, rect.height, { long: "", short: "" });
        made.style.setProperty("--tcal-breadth", px(Math.min(column - 7, 280)));
        made.style.width = px(Math.min(column - 7, 280));
        made.style.height = px(rect.height);
        ghostText = made.querySelector<HTMLElement>(".k2-tcal-time")!;
      } else {
        made = element("div", "k2-tcal-tone");
        made.dataset.card = "";
        ghostText = element("span", "");
        made.append(element("b", "", title), ghostText);
      }
      for (const [name, value] of Object.entries(toneStyle(eventTone(event)))) made.style.setProperty(name, value);
      made.classList.add("k2-tcal-ghost");
      float(root, made);
      return made;
    };
    const bounds = (): Box =>
      held.item ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight } : root.getBoundingClientRect();

    const showGhost = (at: Point) => {
      ghost ??= makeGhost();
      const t = editMessages(words().locale);
      const copying = alt && entry !== undefined;
      let text = target
        ? said(
            target,
            // Without the hours only the text says at which day it lands.
            (byMinutes && inHours()) || (hold.kind === "incoming" && !target.allDay) ? "minutes" : "days",
            hold.kind === "incoming" ? hold.task : (entry?.task ?? false),
          )
        : t.notHere;
      if (!target && held.item) text = "";
      if (copying && target) text = t.copyTo({ target: text });
      if (text !== saidLast) {
        saidLast = text;
        ghostText!.textContent = text;
        ghostSize = { width: ghost.offsetWidth, height: ghost.offsetHeight };
      }
      const box = bounds();
      const rect = held.from?.rect;
      const block = ghost.dataset.look === "block";
      const across = rect ? held.start.x - rect.left : 12;
      const x = at.x - Math.min(across, block ? ghostSize.width - 13 : 46);
      const y = at.y - (block && rect ? held.start.y - rect.top : finger ? ABOVE_FINGER : BELOW_MOUSE);
      // Of a tall one its beginning is what has to stay in the picture.
      const high = block ? Math.min(ghostSize.height, 42) : ghostSize.height;
      ghostAt = {
        left: Math.round(clamp(x, box.left + EDGE, Math.max(box.left + EDGE, box.right - ghostSize.width - EDGE))),
        top: Math.round(clamp(y, box.top + EDGE, Math.max(box.top + EDGE, box.bottom - high - EDGE))),
      };
      ghost.style.transform = `translate(${ghostAt.left}px, ${ghostAt.top}px)`;
    };
    /** How many days it covers while its length changes in days. */
    const showNote = (at: Point) => {
      if (!target) return;
      const { first, until } = spanDays({ ...target, task: false }, calendar.zone());
      const count = until - first + 1;
      if (!note && hold.kind === "new" && count < 2) return;
      note ??= float(root, element("div", "k2-tcal-note"));
      const text = words().messages.days({ count });
      if (note.textContent !== text) {
        note.textContent = text;
        ghostSize = { width: note.offsetWidth, height: note.offsetHeight };
      }
      const box = bounds();
      const left = clamp(at.x + 12, box.left + EDGE, box.right - ghostSize.width - EDGE);
      const top = clamp(at.y + (finger ? -52 : 16), box.top + EDGE, box.bottom - 28);
      note.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    };

    const targetAt = (at: Point): Times | undefined => {
      if (!CARRIES.has(calendar.view())) return undefined;
      // Free time that a finger only holds stays what it was when it was pressed, also when the picture goes on.
      if (still && hold.kind === "new") return targetOf(hold, { day: hold.by === "days" ? hold.day : 0 }, calendar.zone());
      const inside = area.getBoundingClientRect();
      const outside = at.x < inside.left || at.x > inside.right || at.y < inside.top || at.y > inside.bottom;
      if (held.item && outside) return undefined;
      // Below the month of a phone stands the list of the day, where nothing can be put down.
      const spot = calendar.handle()?.spotAt(at, calendar.view() === "phone");
      if (!spot) return undefined;
      const minute = hold.kind === "incoming" ? spot.minute : byMinutes ? minuteAt(at, spot.day)?.minute : undefined;
      // The hours went away while someone draws in them. What was drawn stays.
      if (hold.kind === "new" && byMinutes && minute === undefined) return target;
      return targetOf(hold, { day: spot.day, ...(minute !== undefined && { minute }) }, calendar.zone());
    };

    const end = () => {
      stop.abort();
      unwatch();
      release();
      marks.clear();
      note?.remove();
      showCursor();
      delete root.dataset.carrying;
    };
    const putBack = () => {
      const gone = ghost;
      const rect = held.from?.rect;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        gone?.remove();
        calendar.setCarried(undefined);
      };
      if (!gone || !rect || isStill() || calendar.isHidden()) return finish();
      // Where it stood may have rolled on meanwhile.
      const to = (entry && options.find(entry.id)?.getBoundingClientRect()) ?? rect;
      const glide = gone.animate(
        [
          { transform: `translate(${ghostAt.left}px, ${ghostAt.top}px)` },
          { transform: `translate(${to.left}px, ${to.top}px)`, opacity: 0.4 },
        ],
        { duration: GLIDE.back, easing: "ease-out" },
      );
      glide.onfinish = glide.oncancel = finish;
      // At once: the browser tells of the end only with its next picture, and something else may be held by then.
      flying = finish;
    };

    return {
      move(to, { time, ms }) {
        if (!stillHeld()) return options.stop();
        const at = aimed(to);
        showCursor(to);
        if (!still || hold.kind !== "new") rollOn(at, { time, ms });
        target = targetAt(at);
        if (target) {
          marks.show({
            times: target,
            title,
            ...(entry ? { entry } : held.item && { entry: incomingEntry(held.item) }),
            as: moving || (hold.kind === "new" && !byMinutes) ? "target" : "drawn",
            ...(held.from && { top: held.from.row }),
          });
        } else marks.clear();
        if (moving) showGhost(at);
        else if (!byMinutes) showNote(at);
      },
      drop(at, keys) {
        // New events can have come since the last picture.
        if (!stillHeld()) {
          end();
          return putBack();
        }
        target = targetAt(aimed(at));
        const goal = target;
        end();
        if (!goal || (entry && hold.kind !== "new" && sameTimes(entry, goal) && !(keys.alt && calendar.props.onCopy))) {
          if (goal) {
            ghost?.remove();
            return calendar.setCarried(undefined);
          }
          return putBack();
        }
        ghost?.remove();
        // The new place and the end of the old one are one picture.
        calendar.setCarried(undefined);
        held.drop(goal, keys);
      },
      cancel() {
        end();
        putBack();
      },
    };
  };
  let flying = () => {};

  /** Rolls the picture on while something is held at its edge, or says that it is at none. */
  const roll = (at: Point | undefined, byMinutes: boolean, moving: boolean, frame: { time: number; ms: number }) => {
    const handle = calendar.handle();
    if (!handle) return;
    let point = at;
    if (at && inHours()) {
      const box = area.getBoundingClientRect();
      const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
      // What counts in days has no hour to roll to, and a length in minutes stays in its day.
      if (!byMinutes) point = { x: at.x, y: middle.y };
      else if (!moving) point = { x: middle.x, y: at.y };
    }
    handle.rollAt(point, frame);
  };

  /** What a press on an entry, a grip or free time could become. */
  const pressed = (event: PointerEvent): Pressed["lift"] => {
    if (!(event.target instanceof Element) || !CARRIES.has(calendar.view())) return undefined;
    const at = { x: event.clientX, y: event.clientY };
    const link = event.target.closest<HTMLElement>("[data-entry]");
    if (link) return pressedEntry(link, event.target.closest<HTMLElement>("[data-grip]")?.dataset.grip, at);
    const spot = options.freeAt(event.target, at);
    if (!spot) return undefined;
    const hold: Hold =
      spot.minute === undefined
        ? { kind: "new", by: "days", day: spot.day }
        : { kind: "new", by: "minutes", from: spot.day * DAY_MINUTES + Math.floor(spot.minute / STEP_MINUTES) * STEP_MINUTES };
    return (start, how) => (options.mayCreate() ? carry({ hold, start, may: options.mayCreate, drop: options.drawn }, how) : undefined);
  };
  const pressedEntry = (link: HTMLElement, grip: string | undefined, at: Point): Pressed["lift"] => {
    const id = link.dataset.entry!;
    const may = (entry: Entry | undefined) => entry !== undefined && (grip ? canResize : canMove)(calendar, entry);
    const first = options.entryOf(id);
    if (!first || !may(first)) return undefined;
    const listed = calendar.window();
    const inList = listed?.kind === "day" && link.closest(".k2-tcal-window") !== null;
    const by = inHours() && !first.bar && !first.allDay && !inList ? "minutes" : "days";
    const rect = link.getBoundingClientRect();
    // A row of a list stands for the day of that list, wherever it is on the screen.
    const day = inList ? listed.day : link.closest(".k2-tcal-chosen") ? calendar.day() : undefined;
    const aim = day === undefined ? aimAt(at) : { day };
    if (!aim) return undefined;
    // Its row, so that a bar that gets longer keeps its lane.
    const cell = link.closest<HTMLElement>("[data-day]");
    const place = cell && calendar.handle()?.rectOf({ day: dayOfKey(cell.dataset.day!) });
    const row = place ? rect.top - place.top : 0;
    return (start, how) => {
      const entry = options.entryOf(id);
      if (!entry || !may(entry)) return undefined;
      const kind = grip === "start" || grip === "end" ? grip : "move";
      const hold: Hold = { kind, by, entry, length: saving.lengthOf(entry), offset: offsetIn(entry, kind, by, aim) };
      return carry(
        {
          hold,
          entry,
          from: { rect, row },
          start,
          may,
          drop: (times, { alt }) => {
            const kind = grip ? "size" : alt && calendar.props.onCopy ? "copy" : "move";
            void saving.change(options.entryOf(id) ?? entry, times, kind);
          },
        },
        how,
      );
    };
  };

  return {
    pressed,
    /** Something pressed outside of the calendar that is dragged into it. */
    incoming:
      (item: TimeCalendarIncoming, drop: (times: Times) => void): NonNullable<Pressed["lift"]> =>
      (start, how) =>
        carry({ hold: { kind: "incoming", minutes: item.minutes, task: item.kind === "task" }, item, start, may: () => true, drop }, how),
  };
};
export type Carry = ReturnType<typeof createCarry>;

const px = (value: number) => `${Math.round(value)}px`;
const incomingEntry = ({ title, kind, color }: TimeCalendarIncoming): Pick<Entry, "event" | "title" | "task"> => ({
  title,
  task: kind === "task",
  event: { id: "", title, start: "", kind, ...(color !== undefined && { color }) },
});
