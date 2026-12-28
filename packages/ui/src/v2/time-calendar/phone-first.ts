import type { Calendar, Size } from "./calendar";
import { bandSize, columnsOf, focusMonth, HEAD_HEIGHT, WEEKDAYS_HEIGHT } from "./measures";
import { daysInView, type Lens, openingFirst, showsMonth } from "./navigate";
import { PHONE_WIDTH, shownStep, toldStep, viewOf } from "./steps";
import { readDay } from "./zone";

/** The size the first picture of a phone counts with; CSS stretches it to the real one. */
const PHONE: Size = { width: 390, height: 700, head: 0 };

/** A height that has room for so many weeks of a month. */
const HEIGHTS = { 6: 784, 5: 540, 4: 440, 3: 360, 2: 280, 1: 200 } as const;
const roomsOf = (name: string, width: number, rows: readonly (keyof typeof HEIGHTS)[]) =>
  rows.map((weeks) => [`${name}-${weeks}`, { width, height: HEIGHTS[weeks], head: HEAD_HEIGHT }] as const);
/** The room that the calendar itself counts with before it is measured. */
const OWN = "wide-6";
/**
 * The other rooms in which the first picture can be another one, each by the switch that the style sheet turns on in it:
 * whether there is room for the steps between week and month (`wide`) or at least for a day (`middle`), and how many weeks
 * of a month fit. A size stands for all that lie in its room. A page as narrow as a phone shows the weeks as well, as long as
 * there is no picture for a phone.
 */
const ROOMS: readonly (readonly [name: string, size: Size])[] = [
  ...roomsOf("wide", 1200, [5]),
  ...roomsOf("middle", 700, [6, 5, 4, 3, 2, 1]),
  ...roomsOf("narrow", 600, [6, 5, 4, 3, 2, 1]),
  ["phone-6", PHONE],
  ...roomsOf("phone", 390, [5, 4, 3, 2, 1]),
];

/** The same calendar as a room of this size shows it, for the first picture of a server that does not know the size. */
const asSized = (calendar: Calendar, size: Size): Calendar => {
  const isPhone = calendar.draws("phone") && size.width < PHONE_WIDTH;
  const offered = () => calendar.offeredAt(size);
  const step = () => shownStep(calendar.chosenDrawn(), offered());
  const bandRoom = () => size.height - size.head - (isPhone ? 0 : WEEKDAYS_HEIGHT);
  const band = () => bandSize(step(), bandRoom(), isPhone);
  const view = () => viewOf(step(), { phone: isPhone, times: calendar.times() });
  const lens = (): Lens => ({ ...calendar.lens(), view: view(), step: step(), weeks: band().weeks });
  const from = () => {
    const { place } = calendar.props;
    const step = toldStep(calendar.chosen(), { steps: calendar.props.steps, times: calendar.times() });
    return openingFirst(lens(), { step, day: calendar.day(), from: readDay(place.from), away: place.away });
  };
  const visible = () => ({ from: from(), to: from() + daysInView(lens(), from()) });
  return {
    ...calendar,
    size: () => size,
    measured: () => false,
    phone: () => isPhone,
    view,
    picture: view,
    offered,
    step,
    bandRoom,
    band,
    lens,
    weeks: () => band().weeks,
    wholeMonth: () => showsMonth(lens()),
    columns: () => columnsOf(size.width, isPhone ? "phone" : view() === "hours" ? "hours" : "weeks", step() === "day" ? 1 : 7),
    from,
    visible,
    loading: () => calendar.loadingOf(visible()),
  };
};
export const asPhone = (calendar: Calendar): Calendar => asSized(calendar, PHONE);

/** The calendar as some rooms show it, and their names. */
export type InRooms = { readonly calendar: Calendar; readonly rooms: readonly string[] };

/**
 * Nobody knows the size of the calendar yet, so a part of it is drawn once for all rooms in which it looks the same, and CSS
 * chooses one before any script runs. Each part says with `looks` what it shows itself: two rooms with the same title can
 * differ in whether they show today. The first one is the calendar's own; the others go away as soon as the size is known.
 */
export const byLooks = (calendar: Calendar, looks: (room: Calendar) => unknown): readonly InRooms[] => {
  const found = new Map<unknown, { calendar: Calendar; rooms: string[] }>([[looks(calendar), { calendar, rooms: [OWN] }]]);
  for (const [name, size] of calendar.measured() ? [] : ROOMS) {
    const sized = asSized(calendar, size);
    const same = found.get(looks(sized));
    if (same) same.rooms.push(name);
    else found.set(looks(sized), { calendar: sized, rooms: [name] });
  }
  return [...found.values()];
};

/** What someone can tell apart: the view with its step, its first day, and the month that the title names. */
const looksOf = (calendar: Calendar): string => {
  const [view, from, weeks] = [calendar.view(), calendar.from(), calendar.weeks()];
  const length = view !== "weeks" && view !== "phone" ? "" : calendar.wholeMonth() ? `month ${focusMonth(from, weeks)}` : weeks;
  return [view, calendar.step(), from, length].join();
};

/** The first pictures. The view cuts off the weeks that a lower room has no place for, so these need none of their own. */
export const firstPictures = (calendar: Calendar): readonly InRooms[] => byLooks(calendar, looksOf);

/** The style of something with `data-rooms`, which shows in these rooms only: a value that is missing in all others. */
export const inRooms = (rooms: readonly string[]) => ({
  "--tcal-in": rooms.reduceRight((rest, name) => `var(--tcal-${name}${rest && `, ${rest}`})`, ""),
});
