import { expect, test } from "bun:test";
import { dayOfKey, keyOfDay, monthOfDay } from "./days";
import { bandSize, bandSteps, columnsOf, focusMonth, openingMinute, topWeekFor, weeksAt, wholeHour } from "./measures";
import { offeredSteps, SCALE, type ScaleStep, shownStep, sliderFace, sliderPlace, sliderSlots, sliderWidth, viewOf } from "./steps";

const offered = (width: number, height = 800, times = true) => offeredSteps({ width, height }, { times });

test("the points go first when room gets short, then the day, never week, month and year", () => {
  expect(offered(720, 484)).toEqual([...SCALE]);
  expect(offered(719)).toEqual(["day", "week", "month", "year"]);
  expect(offered(1200, 483)).toEqual(["day", "week", "month", "year"]);
  expect(offered(639)).toEqual(["week", "month", "year"]);
  expect(offered(390)).toEqual(["week", "month", "year"]);
  expect(offered(1200, 800, false)).toEqual(["week", "2weeks", "3weeks", "4weeks", "month", "year"]);
  // fingers need words, which take more room than points
  const touched = (width: number) => offeredSteps({ width, height: 800, touch: true }, { times: true }).length;
  expect([touched(959), touched(960)]).toEqual([4, 7]);
  expect(offeredSteps({ width: 1200, height: 800 }, { times: true, steps: ["month", "week", "list"] })).toEqual(["week", "month"]);
});

test("a step without room shows its closest one, and the chosen one comes back", () => {
  expect(shownStep("day", offered(600))).toBe("week");
  expect(shownStep("3weeks", offered(700))).toBe("month");
  expect(shownStep("3weeks", offered(1200))).toBe("3weeks");
  expect(shownStep("list", offered(390))).toBe("list");
  expect(shownStep("day", ["month", "year"])).toBe("month");
  expect(shownStep("month", ["day", "week"])).toBe("week");
  expect([viewOf("week", { phone: false, times: true }), viewOf("week", { phone: false, times: false })]).toEqual(["hours", "weeks"]);
  expect([viewOf("month", { phone: true, times: true }), viewOf("year", { phone: true, times: true })]).toEqual(["phone", "year"]);
});

const words = { day: 22, week: 41, month: 36, year: 24, point: 57 };
const slots = (chosen?: ScaleStep) => sliderSlots(SCALE, chosen, words);

test("the slider keeps its width, whichever step is chosen, and the words beside the points their place", () => {
  const widths = [undefined, ...SCALE].map((step) => sliderWidth(slots(step)));
  expect(new Set(widths.map((width) => Math.round(width * 1000))).size).toBe(1);
  const month = SCALE.indexOf("month");
  expect(new Set(SCALE.map((step) => Math.round(slots(step)[month]!.left * 1000))).size).toBe(1);
});

test("the pointer's place and the white face run evenly along the axis and end at its ends", () => {
  const resting = slots();
  let last = -1;
  for (let x = 0; x <= sliderWidth(resting); x++) {
    const place = sliderPlace(x, resting);
    expect(place).toBeGreaterThanOrEqual(last);
    expect(place).toBeLessThanOrEqual(6);
    last = place;
  }
  expect([sliderPlace(-50, resting), sliderPlace(9999, resting)]).toEqual([0, 6]);
  for (const step of SCALE) {
    const at = SCALE.indexOf(step);
    const own = slots(step)[at]!;
    expect(sliderFace(at, slots, SCALE)).toEqual({ left: Math.round(own.left), width: Math.round(own.width) });
  }
});

test("the band shares its height between whole weeks, and stretching runs through them evenly", () => {
  expect(bandSize("month", 700, false)).toEqual({ weeks: 6, rowHeight: 116, rest: 4 });
  expect(bandSize("month", 500, false).weeks).toBe(5);
  expect(bandSize("month", 390, false).weeks).toBe(4);
  expect(bandSize("month", 30, false).weeks).toBe(1);
  expect(bandSize("3weeks", 700, false)).toEqual({ weeks: 3, rowHeight: 233, rest: 1 });
  const band = bandSteps(SCALE, 700, true);
  expect(band.map(({ step, weeks }) => `${step} ${weeks}`)).toEqual(["2weeks 2", "3weeks 3", "4weeks 4", "month 6"]);
  expect([0, 2, 3, 5, 6].map((at) => Math.round(weeksAt(at, band) * 100) / 100)).toEqual([2, 2, 3, 6, 6]);
  expect(weeksAt(2.5, band)).toBeCloseTo(Math.sqrt(6), 6);
});

test("a month shows from the week of its first, or later when its day would not be in the picture", () => {
  const top = (key: string, weeks: number, start: 0 | 1 = 1) => keyOfDay(topWeekFor(dayOfKey(key), weeks, true, start));
  expect(top("2027-03-31", 6)).toBe("2027-03-01");
  expect(top("2027-05-31", 6)).toBe("2027-04-26");
  expect(top("2027-05-31", 5)).toBe("2027-05-03");
  expect(top("2027-05-31", 6, 0)).toBe("2027-04-25");
  expect(focusMonth(dayOfKey("2027-04-26"), 6)).toBe(monthOfDay(dayOfKey("2027-05-01")));
  expect(focusMonth(dayOfKey("2027-03-29"), 6)).toBe(monthOfDay(dayOfKey("2027-04-01")));
});

test("days are equally wide in whole px, and hours rest at whole ones", () => {
  for (let width = 560; width < 1600; width += 7) {
    for (const kind of ["weeks", "hours"] as const) {
      const { left, column } = columnsOf(width, kind);
      expect(left + 7 * column).toBe(width);
      expect(left).toBeGreaterThanOrEqual(kind === "hours" ? 60 : 36);
      expect(Number.isInteger(column)).toBe(true);
    }
  }
  expect([wholeHour(53.4, 16), wholeHour(71.2, 16), wholeHour(400, 16), wholeHour(3, 24)]).toEqual([53, 72, 168, 24]);
  expect(openingMinute({ today: false, minute: 0, room: 600, hourHeight: 52 })).toBe(406);
  expect(Math.round(openingMinute({ today: true, minute: 1200, room: 600, hourHeight: 52 }))).toBe(612);
});
