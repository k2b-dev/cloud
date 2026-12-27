import type { Calendar } from "./calendar";
import { bandSize, columnsOf } from "./measures";
import { daysInView, type Lens, openingFirst } from "./navigate";
import { offeredSteps, shownStep, toldStep, viewOf } from "./steps";
import { readDay } from "./zone";

/** The width the first picture of a phone counts with; CSS stretches it to the real one. */
const PHONE = { width: 390, height: 700 };

/** The width is not known yet and a phone shows something else, so the first picture holds both and CSS shows one. */
export const drawsBoth = (calendar: Calendar): boolean =>
  calendar.draws("phone") && !calendar.measured() && (calendar.view() === "weeks" || calendar.view() === "hours");

/**
 * The same calendar as a phone shows it, for the first picture of a server that does not know the width. It goes away as
 * soon as the size is known.
 */
export const asPhone = (calendar: Calendar): Calendar => {
  const options = () => ({ steps: calendar.props.steps, times: calendar.times() });
  const offered = () => offeredSteps(PHONE, options());
  const step = () => shownStep(calendar.chosen(), offered());
  const band = () => bandSize(step(), PHONE.height, true);
  const view = () => viewOf(step(), { phone: true, times: calendar.times() });
  const lens = (): Lens => ({ ...calendar.lens(), view: view(), step: step(), weeks: band().weeks });
  const from = () => {
    const step = toldStep(calendar.chosen(), options());
    return openingFirst(lens(), { step, day: calendar.day(), from: readDay(calendar.props.place.from) });
  };
  return {
    ...calendar,
    size: () => ({ ...PHONE, head: 0 }),
    phone: () => true,
    view,
    picture: view,
    offered,
    step,
    band,
    lens,
    weeks: () => band().weeks,
    wholeMonth: () => step() === "month",
    columns: () => columnsOf(PHONE.width, "phone"),
    from,
    visible: () => ({ from: from(), to: from() + daysInView(lens(), from()) }),
  };
};
