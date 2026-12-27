import type { Calendar, Size } from "./calendar";
import { bandSize, columnsOf, focusMonth, HEAD_HEIGHT, WEEKDAYS_HEIGHT } from "./measures";
import { daysInView, type Lens, openingFirst, showsMonth } from "./navigate";
import { offeredSteps, PHONE_WIDTH, shownStep, toldStep, viewOf } from "./steps";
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
 * of a month fit. A size stands for all that lie in its room.
 */
const ROOMS: readonly (readonly [name: string, size: Size])[] = [
  ...roomsOf("wide", 1200, [5]),
  ...roomsOf("middle", 700, [6, 5, 4, 3, 2, 1]),
  ...roomsOf("narrow", 600, [6, 5, 4, 3, 2, 1]),
  ["phone", PHONE],
];

/** The same calendar as a room of this size shows it, for the first picture of a server that does not know the size. */
const asSized = (calendar: Calendar, size: Size): Calendar => {
  const isPhone = size.width < PHONE_WIDTH;
  const options = () => ({ steps: calendar.props.steps, times: calendar.times() });
  const offered = () => offeredSteps(size, options());
  const step = () => shownStep(calendar.chosen(), offered());
  const bandRoom = () => size.height - size.head - (isPhone ? 0 : WEEKDAYS_HEIGHT);
  const band = () => bandSize(step(), bandRoom(), isPhone);
  const view = () => viewOf(step(), { phone: isPhone, times: calendar.times() });
  const lens = (): Lens => ({ ...calendar.lens(), view: view(), step: step(), weeks: band().weeks });
  const from = () => {
    const { place } = calendar.props;
    const step = toldStep(calendar.chosen(), options());
    return openingFirst(lens(), { step, day: calendar.day(), from: readDay(place.from), away: place.away });
  };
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
    visible: () => ({ from: from(), to: from() + daysInView(lens(), from()) }),
  };
};
export const asPhone = (calendar: Calendar): Calendar => asSized(calendar, PHONE);

/** One of the first pictures and the rooms that show it. */
export type FirstPicture = { readonly calendar: Calendar; readonly rooms: readonly string[] };

/** What someone can tell apart: the view with its step, its first day, and the month that the title names. */
const looksOf = (calendar: Calendar): string => {
  const [view, from, weeks] = [calendar.view(), calendar.from(), calendar.weeks()];
  const length = view !== "weeks" && view !== "phone" ? "" : calendar.wholeMonth() ? `month ${focusMonth(from, weeks)}` : weeks;
  return [view, calendar.step(), from, length].join();
};

/**
 * Nobody knows the size of the calendar yet, so the first picture is drawn once for all rooms that show the same, and CSS
 * chooses one before any script runs. The view cuts off the weeks that a lower room has no place for. The first one is the
 * calendar's own; the others go away as soon as the size is known.
 */
export const firstPictures = (calendar: Calendar): readonly FirstPicture[] => {
  const found = new Map<string, { calendar: Calendar; rooms: string[] }>([[looksOf(calendar), { calendar, rooms: [OWN] }]]);
  for (const [name, size] of calendar.measured() ? [] : ROOMS) {
    const sized = asSized(calendar, size);
    const looks = looksOf(sized);
    if (!found.has(looks)) found.set(looks, { calendar: sized, rooms: [] });
    found.get(looks)!.rooms.push(name);
  }
  return [...found.values()];
};

/**
 * The rooms where there is more than one step to choose from, so that the slider shows. Nothing if these are all rooms or
 * the size is known.
 */
export const roomsWithChoice = (calendar: Calendar): readonly string[] | undefined => {
  if (calendar.measured()) return undefined;
  const options = { steps: calendar.props.steps, times: calendar.times() };
  const rooms = ROOMS.flatMap(([name, size]) => (offeredSteps(size, options).length > 1 ? [name] : []));
  return rooms.length < ROOMS.length ? [OWN, ...rooms] : undefined;
};

/** The style of something with `data-rooms`, which shows in these rooms only: a value that is missing in all others. */
export const inRooms = (rooms: readonly string[]) => ({
  "--tcal-in": rooms.reduceRight((rest, name) => `var(--tcal-${name}${rest && `, ${rest}`})`, ""),
});
