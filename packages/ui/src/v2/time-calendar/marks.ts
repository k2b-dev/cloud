import type { Calendar } from "./calendar";
import { DAY_MINUTES, type Day, startOfWeek } from "./days";
import { type Entry, partOnDay, spanDays } from "./entries";
import { contentOf, isAbove, spotStyle } from "./hours-plan";
import type { Times } from "./target";
import { eventTone, toneOf, toneStyle } from "./tones";

/** What a mark says about the times it lies on. */
export type Marked = {
  readonly times: Times;
  /** The entry it is about, or nothing for a new one. */
  readonly entry?: Pick<Entry, "event" | "title" | "task">;
  /** The words of a new one. */
  readonly title: string;
  /**
   * `target`: only the area where something would land. `drawn`: the entry itself in its new length as well, `top` px below
   * the edge of its row.
   */
  readonly as: "target" | "drawn";
  readonly top?: number;
};

const px = (value: number) => `${Math.round(value)}px`;

export const element = (name: string, className: string, text?: string): HTMLElement => {
  const made = document.createElement(name);
  made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
};

const toned = (made: HTMLElement, marked: Pick<Marked, "entry">): HTMLElement => {
  for (const [name, value] of Object.entries(toneStyle(marked.entry ? eventTone(marked.entry.event) : toneOf("blue")))) {
    made.style.setProperty(name, value);
  }
  return made;
};

/** An entry of the hours as `EntryLink` draws it, in the form that this height has room for, for what the pointer holds. */
export const blockOf = (marked: Omit<Marked, "times" | "as">, height: number, words: { long: string; short: string }): HTMLElement => {
  const made = toned(element("div", "k2-tcal-entry k2-tcal-tone"), marked);
  const event = marked.entry?.event;
  const { lines, narrowLines, place, tiny } = contentOf({ event: event ?? {}, task: false }, height);
  made.dataset.look = "block";
  if (!lines) made.dataset.flat = "";
  if (tiny) made.dataset.tiny = "";
  made.style.setProperty("--tcal-lines", String(lines));
  made.style.setProperty("--tcal-narrow-lines", String(narrowLines));
  const title = element("span", "k2-tcal-title", marked.title);
  title.dataset.lines = String(lines);
  const time = element("span", "k2-tcal-time");
  time.append(element("span", "k2-tcal-long", words.long), element("span", "k2-tcal-short", words.short));
  made.append(title, time);
  if (place) made.append(element("span", "k2-tcal-place", event?.lines?.[0]));
  return made;
};

/**
 * Draws where something would land, straight into the picture. Nothing here is a signal, because it follows the pointer;
 * what looks the same as in the frame before is not touched.
 */
export const createMarks = (calendar: Calendar) => {
  let shown: HTMLElement[] = [];
  let last = "";
  const clear = () => {
    for (const mark of shown) mark.remove();
    shown = [];
    last = "";
  };
  /** The rows of days that are in the picture, or may be while it is on its way, and how many days each has. */
  const rows = (first: Day, until: Day): [start: Day, days: number][] => {
    const { from, to } = calendar.visible();
    const found: [Day, number][] = [];
    const hours = calendar.view() === "hours";
    const days = hours ? to - from : 7;
    // The band has one more on both sides, and a glide of the hours begins up to two pages away.
    const beside = hours ? 2 * days : 7;
    const begin = hours ? from - beside : startOfWeek(Math.max(first, from - beside), calendar.weekStart());
    for (let row = begin; row <= Math.min(until, to + beside); row += days) if (row + days > first) found.push([row, days]);
    return found;
  };
  return {
    clear,
    show(marked: Marked) {
      const handle = calendar.handle();
      const { times, entry, as, title } = marked;
      const { bar, first, last: end, until } = spanDays({ ...times, task: entry?.task ?? false }, calendar.zone());
      const words = calendar.words();
      const made: { layer: HTMLElement; key: string; draw: () => HTMLElement[] }[] = [];
      if (calendar.view() !== "hours" || bar) {
        for (const [start, days] of rows(first, end)) {
          const [day, stop] = [Math.max(first, start), Math.min(end + 1, start + days)];
          if (day >= stop) continue;
          const rect = handle?.rectOf({ day, days: stop - day });
          const layer = rect && handle?.layerOf?.({ day });
          if (!rect || !layer) continue;
          const box = layer.getBoundingClientRect();
          const [left, top] = [rect.left - box.left - layer.clientLeft, rect.top - box.top - layer.clientTop];
          const [before, after] = [first < start, end >= start + days];
          const key = [day, left, top, rect.width, rect.height, before, after, marked.top].join(" ");
          const place = (mark: HTMLElement, at: { left: number; right: number; top: number; height: number }) => {
            if (before) mark.dataset.before = "";
            if (after) mark.dataset.after = "";
            mark.style.left = px(left + at.left);
            mark.style.width = px(rect.width - at.left - at.right);
            mark.style.top = px(top + at.top);
            mark.style.height = px(at.height);
            return mark;
          };
          made.push({
            layer,
            key,
            draw() {
              // A piece that goes on in the next row has no edge there, so its frame ends outside of what shows.
              const area = place(toned(element("div", "k2-tcal-mark k2-tcal-tone"), marked), {
                left: before ? -1 : 2,
                right: after ? -2 : 1,
                top: 2,
                height: rect.height - 3,
              });
              if (as === "target" || !entry) return [area];
              const drawn = toned(element("div", "k2-tcal-entry k2-tcal-tone"), marked);
              drawn.dataset.look = "bar";
              drawn.dataset.drawn = "";
              drawn.append(element("span", "k2-tcal-title", title));
              if (after) {
                drawn.dataset.days = String(stop - day);
                drawn.append(element("span", "k2-tcal-until", words.messages.until({ day: words.shortDate(end) })));
              }
              return [area, place(drawn, { left: before ? 1 : 4, right: after ? 0 : 3, top: marked.top ?? 0, height: 20 })];
            },
          });
        }
      } else {
        const shown = rows(first, until).flatMap(([start, days]) => Array.from({ length: days }, (_, column) => start + column));
        for (const day of shown.filter((one) => one >= first && one <= until)) {
          const { from, to } = partOnDay(times, day);
          const rect = handle?.rectOf({ day, from: 0, to: DAY_MINUTES });
          const layer = rect && handle?.layerOf?.({ day, from, to });
          if (!rect || !layer) continue;
          const hour = rect.height / 24;
          const [before, after] = [times.from < day * DAY_MINUTES, times.to > (day + 1) * DAY_MINUTES];
          made.push({
            layer,
            key: [day, from, to, hour].join(" "),
            draw() {
              let mark = toned(element("div", "k2-tcal-mark k2-tcal-tone"), marked);
              const task = entry?.task ?? false;
              if (as === "drawn") {
                const height = Math.round((to * hour) / 60) - Math.round((from * hour) / 60) - (hour < 30 ? 3 : 5);
                const long = height < 36 ? words.time(times.from) : words.times(times.from, times.to);
                mark = blockOf(marked, Math.max(hour < 30 ? 13 : 16, height), { long, short: words.narrowTime(times.from) });
                mark.dataset.drawn = "";
              }
              if (before) mark.dataset.before = "";
              if (after) mark.dataset.after = "";
              const spot = { from, to, column: 0, span: 1, columns: 1, above: task && isAbove(from, hour) };
              for (const [name, value] of Object.entries(spotStyle(spot, task))) {
                mark.style.setProperty(name, value);
              }
              return [mark];
            },
          });
        }
      }
      const key = `${as} ${title} ${times.from} ${times.to} ${made.map((piece) => piece.key).join("|")}`;
      if (key === last && shown.every((mark) => mark.isConnected)) return;
      clear();
      last = key;
      for (const { layer, draw } of made) {
        for (const mark of draw()) {
          mark.setAttribute("aria-hidden", "true");
          layer.append(mark);
          shown.push(mark);
        }
      }
    },
    /** Where the last piece is drawn, in px of the window. */
    rect: (): DOMRect | undefined => shown.findLast((mark) => mark.isConnected)?.getBoundingClientRect(),
  };
};
export type Marks = ReturnType<typeof createMarks>;
