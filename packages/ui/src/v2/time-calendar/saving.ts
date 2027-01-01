import { announce } from "../announce";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import type { PutElsewhere, SaveChange } from "./changes";
import { editMessages } from "./edit-messages";
import { changedTimes, type Entry, readEntry } from "./entries";
import { EASE_CSS, GLIDE, isStill } from "./glide";
import { sameTimes, type Times } from "./target";
import type { TimeCalendarAnswer, TimeCalendarEvent, TimeCalendarTimes } from "./types";

export type EditKind = "move" | "size" | "copy";

/** The event with other times, as the application would give it. One without an end does not get one by moving. */
export const eventAt = (event: TimeCalendarEvent, times: TimeCalendarTimes, sized = false): TimeCalendarEvent => ({
  ...event,
  start: times.start,
  allDay: times.allDay,
  ...((sized || event.end !== undefined) && { end: times.end }),
});

/** A change that was sent: the entry before it, the one before it that had no answer yet, and for an Undo what it takes back. */
type Asked = { readonly entry: Entry; readonly before: Asked | undefined; readonly undoes?: Asked; refused: boolean; failed?: boolean };
/** Where the entry stood before a change, for all that is known: a place that was refused was never one. */
const stoodAt = ({ entry, before }: Asked): Entry => {
  if (before?.refused) return stoodAt(before);
  return before?.undoes ? stoodAt(before.undoes) : entry;
};

/**
 * Sends a change to the application: it shows at once, a message offers to take it back, and a refused one glides to
 * where it was. Changes of one entry reach the application one after the other, those of others do not wait for them.
 */
export const createSaving = (calendar: Calendar, save: SaveChange, find: (id: string) => HTMLElement | undefined) => {
  const toast = useToast();
  /** The last request for each entry, so that Undo and a quick second change do not overtake it. */
  const waiting = new Map<string, Promise<unknown>>();
  /** The last change of each entry that has no answer yet. */
  const asking = new Map<string, Asked>();
  let message: string | undefined;
  /**
   * How long an entry was meant to be on the clock where a change put it, the last change first. The application knows only
   * its times, so one whose end fell into a missing hour would stay longer on every other day.
   */
  const lengths: (Pick<Entry, "id" | "from" | "to"> & { readonly length: number })[] = [];
  /** How long an entry is on the clock wherever that has all of its hours. */
  const lengthOf = ({ id, from, to }: Entry): number =>
    // A copy got its own id from the application meanwhile.
    lengths.find((known) => known.from === from && known.to === to && calendar.entry(known.id)?.id === id)?.length ?? to - from;

  const inTurn = (id: string, ask: () => TimeCalendarAnswer): TimeCalendarAnswer => {
    const before = waiting.get(id);
    // Without anything to wait for the application is asked now, in the same frame.
    const answer = before ? before.then(ask, ask) : ask();
    const mine = answer.then(
      () => {},
      () => {},
    );
    waiting.set(id, mine);
    void mine.then(() => waiting.get(id) === mine && waiting.delete(id));
    return answer;
  };
  const glideBack = (id: string, from: DOMRect | undefined) => {
    const element = find(id);
    if (!element || !from || isStill()) return;
    const to = element.getBoundingClientRect();
    element.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: "none" }], {
      duration: GLIDE.back,
      easing: EASE_CSS,
    });
  };
  /** Shows `next` until the application answers; true once it stands. */
  const send = async (
    mine: Asked,
    next: TimeCalendarEvent,
    ask: (put: PutElsewhere) => TimeCalendarAnswer,
    listed?: TimeCalendarEvent,
  ): Promise<boolean> => {
    let left: DOMRect | undefined;
    asking.set(next.id, mine);
    /** The next one in turn already knows how this one went. */
    const noted = async (put: PutElsewhere) => {
      try {
        // A failed change of a series takes along what was made on top of it, and has said why.
        mine.failed = next.repeats === true && mine.before?.failed === true;
        const answer = mine.failed ? false : await ask(put);
        mine.refused = answer === false;
        return answer;
      } catch (error) {
        mine.refused = mine.failed = true;
        throw error;
      } finally {
        if (asking.get(next.id) === mine) asking.delete(next.id);
      }
    };
    const asked = async (put: PutElsewhere) => {
      try {
        const answer = await inTurn(next.id, () => noted(put));
        if (answer === false) left = find(next.id)?.getBoundingClientRect();
        return answer;
      } catch (error) {
        left = find(next.id)?.getBoundingClientRect();
        throw error;
      }
    };
    const outcome = await save(next, asked, undefined, listed);
    if (outcome !== "saved") glideBack(next.id, left);
    return outcome === "saved";
  };

  /** What the message says: the times without the year, because the picture says it. */
  const said = (kind: EditKind, event: TimeCalendarEvent): string => {
    const t = editMessages(calendar.words().locale);
    const entry = readEntry(event, calendar.zone());
    const when = entry ? calendar.words().when(entry, { year: false }) : "";
    if (calendar.phone()) return { move: t.movedShort, size: t.changedShort, copy: t.copiedShort }[kind]({ when });
    const title = event.title.trim() || calendar.words().messages.untitled;
    return { move: t.moved, size: t.changed, copy: t.copied }[kind]({ title, when });
  };
  const dismiss = () => {
    if (message !== undefined) toast.dismiss(message);
    message = undefined;
  };

  return {
    lengthOf,
    /** Moves an entry, changes its length or puts a copy somewhere. Its old place means that nothing happens. */
    async change(entry: Entry, to: Times, kind: EditKind): Promise<void> {
      if (kind !== "copy" && sameTimes(entry, to)) return;
      const { event } = entry;
      const { props } = calendar;
      const ask = { move: props.onMove, size: props.onResize, copy: props.onCopy }[kind];
      if (!ask) return;
      const zone = calendar.zone();
      const timesAt = (at: Times, entry: Entry): TimeCalendarTimes => {
        const times = changedTimes(entry, at, zone);
        return entry.task ? { ...times, end: times.start } : times;
      };
      const times = timesAt(to, entry);
      const shown = eventAt(event, times, kind === "size");
      const next = kind === "copy" ? { ...shown, id: calendar.makeId(`${event.id} copy`), href: undefined } : shown;
      const text = said(kind, next);
      const { from, to: end } = to;
      lengths.unshift({ id: next.id, from, to: end, length: kind === "size" ? end - from : lengthOf(entry) });
      dismiss();
      calendar.setMoved(next.id);
      const mine: Asked = { entry, before: asking.get(next.id), refused: false };
      const sent = send(mine, next, () => ask(event, times), kind === "copy" ? undefined : event);
      // The application asks what to do with a series, and takes a copy back by itself. So nothing is offered there.
      if (event.repeats || kind === "copy") {
        if (await sent) toast(text);
        return;
      }
      // A request like every other: it has its turn, and a later one counts more.
      const undo = () => {
        const old = stoodAt(mine);
        const placeOf = ({ event: { start, end, allDay } }: Entry) => ({ start, end, allDay });
        const current = calendar.index().get(event.id);
        const back: Asked = { entry: readEntry(shown, zone) ?? entry, before: asking.get(event.id), undoes: mine, refused: false };
        void send(back, { ...(current ?? old).event, ...placeOf(old) }, async (put) => {
          if (mine.refused) return false;
          // The change before may have been refused only now. Then the entry goes to where it really stood.
          const now = stoodAt(mine);
          if (now !== old) put(placeOf(now));
          return ask(shown, timesAt(now, now));
        });
      };
      const offer = toast(text, { undo });
      message = offer;
      if ((await sent) || message !== offer) return;
      dismiss();
    },
    /** Puts a new entry where it will be, and answers with what went wrong. */
    async create(event: TimeCalendarEvent, ask: () => TimeCalendarAnswer): Promise<"saved" | "back" | { failed: string }> {
      let failed = editMessages(calendar.words().locale).notCreated;
      const outcome = await save(event, ask, (message) => {
        failed = message || failed;
      });
      if (outcome === "failed") return { failed };
      if (outcome === "saved") {
        const t = editMessages(calendar.words().locale);
        const entry = readEntry(event, calendar.zone());
        announce(t.created({ title: event.title, when: entry ? calendar.words().when(entry, { year: false }) : "" }));
      }
      return outcome;
    },
  };
};
export type Saving = ReturnType<typeof createSaving>;
