import { type Day, type Month, monthOfDay, type WeekStart, weekNumberOf } from "./days";
import type { Words } from "./words";

/** What the title names. `day` is the chosen day, for the month of a single week on a phone. */
export type TitledPicture =
  | { kind: "day"; from: Day }
  | { kind: "week"; from: Day }
  | { kind: "weeks"; from: Day; weeks: number }
  | { kind: "month"; month: Month }
  | { kind: "phone-week"; from: Day; day: Day }
  | { kind: "year"; year: number }
  | { kind: "list" };

/** A title and the quiet words after it. */
export type TitleForm = readonly [title: string, aside: string];

export type Title = {
  /** From the fullest to the shortest. The head takes the first that fits. */
  readonly forms: readonly TitleForm[];
  readonly previous: string;
  readonly next: string;
};

/** The words for what is in the picture, with shorter ones for less room, and the names of the arrows beside it. */
export const titleOf = (picture: TitledPicture, words: Words, weekStart: WeekStart): Title => {
  const { messages: t } = words;
  const weekOf = (day: Day) => t.weekNumber({ week: weekNumberOf(day, weekStart) });
  const shorter = (long: string, short: string, aside: string): TitleForm[] => [
    [long, aside],
    [short, aside],
    [short, ""],
  ];
  switch (picture.kind) {
    case "day":
      return {
        forms: shorter(
          words.date(picture.from, { weekday: "long" }),
          words.date(picture.from, { weekday: "short", month: "short" }),
          weekOf(picture.from),
        ),
        previous: t.previousDay,
        next: t.nextDay,
      };
    case "week":
      return {
        forms: shorter(
          words.span(picture.from, picture.from + 6),
          words.span(picture.from, picture.from + 6, { month: "short" }),
          weekOf(picture.from),
        ),
        previous: t.previousWeek,
        next: t.nextWeek,
      };
    case "weeks": {
      const { from, weeks } = picture;
      const last = from + 7 * weeks - 1;
      const long = words.span(from, last);
      const aside =
        weeks === 1
          ? weekOf(from)
          : t.weekNumbers({ from: weekNumberOf(from, weekStart), to: weekNumberOf(from + 7 * (weeks - 1), weekStart) });
      return {
        // While the rows are stretched the numbers go first, so the dates change their form as seldom as possible.
        forms: [
          [long, aside],
          [long, ""],
          [words.span(from, last, { month: "short" }), ""],
        ],
        previous: weeks === 1 ? t.previousWeek : t.previousWeeks({ count: weeks }),
        next: weeks === 1 ? t.nextWeek : t.nextWeeks({ count: weeks }),
      };
    }
    case "month":
      return {
        forms: [
          [words.month(picture.month), ""],
          [words.month(picture.month, "short"), ""],
        ],
        previous: t.previousMonth,
        next: t.nextMonth,
      };
    case "phone-week": {
      const shown = picture.day >= picture.from && picture.day < picture.from + 7 ? picture.day : picture.from + 3;
      const month = monthOfDay(shown);
      return {
        forms: shorter(words.month(month), words.month(month, "short"), weekOf(picture.from)),
        previous: t.previousWeek,
        next: t.nextWeek,
      };
    }
    case "year":
      return { forms: [[String(picture.year), ""]], previous: t.previousYear, next: t.nextYear };
    case "list":
      return { forms: shorter(t.upcoming, t.upcoming, t.fromToday), previous: t.back, next: t.forward };
  }
};
