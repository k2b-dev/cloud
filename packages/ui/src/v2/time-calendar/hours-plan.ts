import { ROW_HEIGHT, ROW_PITCH } from "./cards";
import { clamp, DAY_MINUTES, type Day } from "./days";
import { type Entry, partOnDay, STEP_MINUTES } from "./entries";
import { type Placed, placeInLanes, planRow, type RowPlan } from "./lanes";

/* ---- The row for whole days ---- */

/** Height of the names of the days, and the room below the lanes of the row for whole days. */
export const NAMES_HEIGHT = 34;
const ROW_END = 6;
const MOST_LANES = 4;

/** The heads of the days with a row for whole days of this many lanes. */
export const topHeight = (lanes: number): number => NAMES_HEIGHT + lanes * ROW_PITCH + ROW_END;

/** Whole days of some days beside each other: at most four lanes, the last of them for "+n more" where they do not do. */
export const planWholeDays = (
  entries: readonly Entry[],
  start: Day,
  days: number,
  omitted: readonly number[],
): RowPlan & { readonly lanes: number } => {
  const bars = entries.filter((entry) => entry.bar);
  const { placed } = placeInLanes(bars, start, days);
  const used = (column: number) =>
    placed.reduce((most, item: Placed) => (item.from <= column && item.to >= column ? Math.max(most, item.lane + 1) : most), 0);
  const needed = omitted.map((count, column) => used(column) + (count > 0 ? 1 : 0));
  const lanes = clamp(Math.max(...needed, ...placed.map(({ lane }) => lane + 1)), 1, MOST_LANES);
  return { ...planRow(bars, start, lanes, days, omitted), lanes };
};

/* ---- The hours of one day ---- */

/** Where something stands on a day: its minutes, and its columns among those that share them. */
export type HourSpot = {
  readonly from: number;
  readonly to: number;
  readonly column: number;
  readonly span: number;
  readonly columns: number;
  /** Only the first picture, whose width nobody knows: the least and the most room for which it stands here. */
  readonly fits?: string;
};

export type HourItem = HourSpot & {
  readonly entry: Entry;
  /** It goes on before or after this day. */
  readonly before: boolean;
  readonly after: boolean;
  /** Lines of the title, and one more or less where the block is too narrow for its place. 0 is one row for everything. */
  readonly lines: number;
  readonly narrowLines: number;
  readonly place: boolean;
  /** Not even the usual letters fit. */
  readonly tiny: boolean;
  /** A task so late that its words have no room below its line: they stand above it. */
  readonly above: boolean;
};

export type HourMore = HourSpot & {
  readonly count: number;
  /** Its number stands in the middle, as the title of an entry of this height does. */
  readonly flat: boolean;
};
export type HourDay = { readonly items: readonly HourItem[]; readonly more: readonly HourMore[] };

/** Below this height of an hour everything moves closer together. */
export const isLow = (hourHeight: number): boolean => hourHeight < 30;
/** Px between an entry and the lines around it, and its least height. The style sheet has the same two numbers. */
const gapAt = (hourHeight: number) => (isLow(hourHeight) ? 1 : 2);
const leastAt = (hourHeight: number) => (isLow(hourHeight) ? 13 : 16);

/** How many entries have room beside each other in a day of this width. */
export const besideIn = (column: number): number => Math.max(column >= 74 ? 2 : 1, Math.floor((column - 10) / 44));

/** The least width of a day in which so many have room beside each other: `besideIn` the other way round. */
const widthFor = (room: number): number => (room <= 1 ? 0 : room === 2 ? 74 : room * 44 + 10);
/** The most rooms that a first picture tells apart. A day that is as wide as that is on no usual screen. */
const MOST_ROOMS = 60;

type Part = {
  readonly entry: Entry;
  readonly from: number;
  readonly to: number;
  /** Its edges as it is drawn: a short one is higher than its time, and may begin earlier to end at the line of its hour. */
  readonly top: number;
  readonly bottom: number;
  lane: number;
};

/** Whether two share some time, or would lie on each other as they are drawn. */
const meet = (a: Omit<Part, "entry" | "lane">, b: Omit<Part, "entry" | "lane">): boolean =>
  (a.from < b.to && b.from < a.to) || (a.top < b.bottom && b.top < a.bottom);

/** The line of the hour in which a time lies, which a short entry must not cover. */
const hourEnd = (minute: number) => Math.max(1, Math.ceil(minute / 60)) * 60;

/** Whether the words of a task stand above its line, because the day ends before there is room for them below. */
export const isAbove = (from: number, hourHeight: number): boolean => from + (ROW_HEIGHT / hourHeight) * 60 > DAY_MINUTES;

/** Below this height an entry has one row for everything, in its middle. */
const isFlat = (height: number) => height < 36;

/** The height of a block of this time in whole px, as `spotStyle` draws it. */
const heightOf = ({ from, to }: { from: number; to: number }, hourHeight: number) =>
  Math.max(leastAt(hourHeight), Math.round((to * hourHeight) / 60) - Math.round((from * hourHeight) / 60) - 1 - 2 * gapAt(hourHeight));

/** What a block of this height has room for. */
export const contentOf = (
  entry: { task: boolean; event: { busy?: boolean; lines?: readonly string[] } },
  height: number,
): Pick<HourItem, "lines" | "narrowLines" | "place" | "tiny"> => {
  if (entry.task || isFlat(height)) return { lines: 0, narrowLines: 0, place: false, tiny: !entry.task && height < 18 };
  const lines = Math.floor((height - 6) / 16);
  const place = lines >= 4 && !entry.event.busy && !!entry.event.lines?.[0];
  return { lines: Math.max(1, lines - (place ? 2 : 1)), narrowLines: Math.max(1, lines - 1), place, tiny: false };
};

/** The edges of a block of this time as `spotStyle` draws it, in minutes of the day. */
const edgesOf = ({ from, to }: { from: number; to: number }, hourHeight: number) => {
  const minutes = (px: number) => (px / hourHeight) * 60;
  const [gap, least] = [minutes(gapAt(hourHeight)), minutes(leastAt(hourHeight))];
  const top = Math.min(from + minutes(1) + gap, hourEnd(to) - gap - least);
  return { top, bottom: Math.max(top + least, to - gap) };
};

type Covered = HourMore & { readonly top: number; readonly bottom: number };

/** Counts what has no room, together where it meets. Each count takes the last column for its time only. */
const countHidden = (hidden: readonly Part[], columns: number, hourHeight: number): Covered[] => {
  const counts: Covered[] = [];
  for (const part of hidden) {
    // A task has no length, but it is as high as its line of text.
    const own = {
      from: part.entry.task ? part.top : part.from,
      to: Math.min(DAY_MINUTES, part.entry.task ? part.bottom : part.to),
      count: 1,
    };
    let next = { ...own, ...edgesOf(own, hourHeight) };
    for (let at = 0; at < counts.length; ) {
      const other = counts[at]!;
      if (!meet(other, next)) {
        at++;
        continue;
      }
      counts.splice(at, 1);
      const [from, to] = [Math.min(next.from, other.from), Math.max(next.to, other.to)];
      next = { from, to, count: next.count + other.count, ...edgesOf({ from, to }, hourHeight) };
      at = 0;
    }
    counts.push({ ...next, flat: isFlat(heightOf(next, hourHeight)), column: columns - 1, span: 1, columns });
  }
  return counts;
};

/**
 * Gives those that overlap one after the other their columns. Where more of them meet than there is room for, the shortest
 * ones are counted in the last column, and never `keep`. So a count stands only at the times that are too full.
 */
const layGroup = (group: readonly Part[], most: number, day: Day, hourHeight: number, keep: string | undefined): HourDay => {
  // Beside a count there has to be a column for the one that stays.
  const room = keep !== undefined && group.some((part) => part.entry.id === keep) ? Math.max(2, most) : most;
  const hidden = new Set<Part>();
  let lanes: Part[][] = [];
  let counts: Covered[] = [];
  /** Finds a column for each, or names one that has to go. */
  const place = (): Part | undefined => {
    lanes = [];
    counts = countHidden([...hidden], room, hourHeight);
    const isFree = (part: Part, lane: number) =>
      !lanes[lane]?.some((other) => meet(other, part)) && !(lane === room - 1 && counts.some((count) => meet(count, part)));
    const put = (part: Part, lane: number) => {
      part.lane = lane;
      while (lanes.length <= lane) lanes.push([]);
      lanes[lane]!.push(part);
    };
    const all = Array.from({ length: room }, (_, lane) => lane);
    for (const part of group) {
      if (hidden.has(part)) continue;
      let lane = all.find((lane) => isFree(part, lane));
      // A count further down can close the last column. What stands in another one may have room there before it.
      for (const from of lane === undefined ? all : []) {
        const inTheWay = lanes[from]?.filter((other) => meet(other, part)) ?? [];
        const to = all.find((to) => to !== from && inTheWay.every((other) => isFree(other, to)));
        if (to === undefined || (from === room - 1 && counts.some((count) => meet(count, part)))) continue;
        lanes[from] = lanes[from]!.filter((other) => !inTheWay.includes(other));
        for (const other of inTheWay) put(other, to);
        lane = from;
        break;
      }
      if (lane === undefined) {
        const length = ({ top, bottom }: Part) => bottom - top;
        const meeting = [...lanes.flat().filter((other) => meet(other, part)), part].filter((other) => other.entry.id !== keep);
        meeting.sort((a, b) => length(a) - length(b) || group.indexOf(b) - group.indexOf(a));
        return meeting[0] ?? part;
      }
      put(part, lane);
    }
    return undefined;
  };
  for (let crowded = place(); crowded; crowded = place()) hidden.add(crowded);
  const columns = counts.length > 0 ? room : lanes.length;
  const items = group.flatMap((part): HourItem[] => {
    if (hidden.has(part)) return [];
    const taken = (column: number) =>
      (column === room - 1 && counts.some((count) => meet(count, part))) || !!lanes[column]?.some((other) => meet(other, part));
    let span = 1;
    while (part.lane + span < columns && !taken(part.lane + span)) span++;
    const { entry, from, to } = part;
    return [
      {
        entry,
        from,
        to,
        column: part.lane,
        span,
        columns,
        before: entry.from < day * DAY_MINUTES,
        after: entry.to > (day + 1) * DAY_MINUTES,
        above: entry.task && isAbove(from, hourHeight),
        ...contentOf(entry, heightOf(part, hourHeight)),
      },
    ];
  });
  return { items, more: counts.map(({ top: _, bottom: __, ...count }) => count) };
};

/**
 * The entries of one day beside each other. `room` is how many have room there (`besideIn`); what goes beyond that is
 * counted in the last column, so shown and counted together are always all of them. `keep` is one that is never counted.
 */
export const planHours = (entries: readonly Entry[], day: Day, form: { hourHeight: number; room: number; keep?: string }): HourDay => {
  const { hourHeight, room, keep } = form;
  const [line, px] = [(ROW_HEIGHT / hourHeight) * 60, 60 / hourHeight];
  const parts = entries.flatMap((entry): Part[] => {
    if (entry.bar || entry.first > day || entry.until < day) return [];
    const { from, to: end } = partOnDay(entry, day);
    // The clock went back in between, and it ends before it begins. Its real length would cover times at which it is over.
    const to = entry.clockEnd !== undefined && entry.clockEnd < entry.from ? Math.min(end, from + STEP_MINUTES) : end;
    const top = isAbove(from, hourHeight) ? Math.min(from + px, DAY_MINUTES) - line : from;
    return [{ entry, from, to, ...(entry.task ? { top, bottom: top + line } : edgesOf({ from, to }, hourHeight)), lane: 0 }];
  });
  const begin = (part: Part) => Math.min(part.from, part.top);
  parts.sort((a, b) => begin(a) - begin(b) || b.to - a.to);
  const days: HourDay[] = [];
  let group: Part[] = [];
  let until = -1;
  const close = () => {
    if (group.length > 0) days.push(layGroup(group, room, day, hourHeight, keep));
    group = [];
    until = -1;
  };
  for (const part of parts) {
    if (begin(part) >= until) close();
    group.push(part);
    until = Math.max(until, part.to, part.bottom);
  }
  close();
  return { items: days.flatMap(({ items }) => items), more: days.flatMap(({ more }) => more) };
};

/** The day for every width at once: what stands elsewhere when there is less room says for which rooms it is meant. */
export const planFirstHours = (entries: readonly Entry[], day: Day, hourHeight: number): HourDay => {
  const plans: HourDay[] = [];
  // With more room than all of them need nothing changes any more.
  do plans.push(planHours(entries, day, { hourHeight, room: plans.length + 1 }));
  while (plans.at(-1)!.more.length > 0 && plans.length < MOST_ROOMS);
  const merge = <Spot extends HourSpot>(lists: readonly (readonly Spot[])[], name: (spot: Spot) => string): Spot[] => {
    const found: { spot: Spot; least: number; most: number }[] = [];
    const last = new Map<string, (typeof found)[number]>();
    lists.forEach((list, at) => {
      for (const spot of list) {
        const key = [name(spot), spot.column, spot.span, spot.columns].join(" ");
        const known = last.get(key);
        if (known?.most === at) known.most = at + 1;
        else {
          const next = { spot, least: at + 1, most: at + 1 };
          last.set(key, next);
          found.push(next);
        }
      }
    });
    return found.map(({ spot, least, most }) => {
      const always = most === lists.length;
      return least === 1 && always ? spot : { ...spot, fits: `${least} ${always ? Number.POSITIVE_INFINITY : most}` };
    });
  };
  return {
    items: merge(
      plans.map(({ items }) => items),
      ({ entry }) => entry.id,
    ),
    more: merge(
      plans.map(({ more }) => more),
      ({ count, from, to }) => `${count} ${from} ${to}`,
    ),
  };
};

/** Whether something of the first picture stands in a day with so much room. */
export const fitsIn = (fits: string | undefined, room: number): boolean => {
  const [least, most] = (fits ?? "1 Infinity").split(" ").map(Number);
  return room >= least! && room <= most!;
};

/** For the style sheet, which alone knows the width: 1px where it stands, and 0px elsewhere. */
export const fitsStyle = (fits: string | undefined): Record<string, string> => {
  if (fits === undefined) return {};
  const [least, most] = fits.split(" ").map(Number);
  const above = `var(--tcal-column) - ${widthFor(least!) - 1}px`;
  const below = most === Number.POSITIVE_INFINITY ? "1px" : `${widthFor(most! + 1)}px - var(--tcal-column)`;
  return { "--tcal-fits": `clamp(0px, min(${above}, ${below}), 1px)` };
};

const SPOT = ["from", "to", "column", "span", "columns", "fits"] as const;
const ITEM = [...SPOT, "entry", "before", "after", "lines", "narrowLines", "place", "tiny", "above"] as const;
/** Whether two items look alike, so that nothing is drawn again. */
export const sameHourItem = (a: HourItem, b: HourItem): boolean => ITEM.every((field) => a[field] === b[field]);
export const sameHourMore = (a: HourMore, b: HourMore): boolean =>
  a.count === b.count && a.flat === b.flat && SPOT.every((field) => a[field] === b[field]);

/**
 * The place of an item in its day, in shares of the day's height and width, so that the browser moves all of them when
 * the hours stretch and nobody has to touch a single one. Whole px come from the browser, which paints on whole ones.
 */
export const spotStyle = (spot: HourSpot & { readonly above?: boolean }, task: boolean): Record<string, string> => {
  const { from, to, column, span, columns, above } = spot;
  const share = (minute: number) => `${(minute / DAY_MINUTES) * 100}%`;
  const width = `(100% - 6px) * ${span / columns}`;
  const across = {
    left: `calc(3px + (100% - 6px) * ${column / columns})`,
    width: column + span < columns ? `calc(${width} - 2px)` : `calc(${width})`,
  };
  // Its line is the first px of its row, or with the words above it the last one.
  const top = above ? `calc(min(${share(from)}, 100% - 1px) - ${ROW_HEIGHT - 1}px)` : `min(${share(from)}, 100% - ${ROW_HEIGHT}px)`;
  if (task) return { ...across, top, height: `${ROW_HEIGHT}px` };
  // One that is too short for its least height ends at the line of its hour instead of covering it.
  return {
    ...across,
    "--tcal-breadth": across.width,
    top: `min(${share(from)} + 1px + var(--tcal-gap), ${share(hourEnd(to))} - var(--tcal-gap) - var(--tcal-least))`,
    height: `max(var(--tcal-least), ${share(to - from)} - 1px - 2 * var(--tcal-gap))`,
  };
};

/**
 * A task in the first picture, where only the style sheet knows the height of an hour. `--tcal-over` is 1px when the day has
 * no room for its words below its line, and 0px otherwise.
 */
export const firstTaskStyle = (spot: HourSpot): Record<string, string> => ({
  ...spotStyle(spot, true),
  "--tcal-over": `clamp(0px, (${ROW_HEIGHT}px - ${(DAY_MINUTES - spot.from) / 60} * var(--tcal-hour)) * 999, 1px)`,
  top: `calc(min(${(spot.from / DAY_MINUTES) * 100}%, 100% - 1px) - ${ROW_HEIGHT - 1} * var(--tcal-over))`,
});
