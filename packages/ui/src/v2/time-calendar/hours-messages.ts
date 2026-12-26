import { i18n } from "@k2b/stdlib";

const clock = (minute: number) => `${Math.floor(minute / 60) % 24}:${String(minute % 60).padStart(2, "0")}`;
/** German says "2 Uhr" and "2:30 Uhr". */
const uhr = (minute: number) => clock(minute).replace(":00", "");
type Change = { from: number; to: number };

/** The words of day and week with their hours. Times of a change of the clocks are minutes of the day. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      wholeDay: "all day",
      openDay: "Open day",
      stretch: "Drag to make the hours taller or flatter, double-click to reset them",
      forward: "Summer time",
      forwardHint: ({ from, to }: Change) => `At ${clock(from)} the clocks go forward to ${clock(to)}.`,
      back: "Winter time",
      backHint: ({ from, to }: Change) => `At ${clock(to)} the clocks go back to ${clock(from)}, so this time comes twice.`,
    },
    de: {
      wholeDay: "ganztägig",
      openDay: "Tag öffnen",
      stretch: "Ziehen macht die Stunden höher oder flacher, ein Doppelklick setzt sie zurück",
      forward: "Sommerzeit",
      forwardHint: ({ from, to }) => `Um ${uhr(from)} Uhr springt die Uhr auf ${uhr(to)} Uhr.`,
      back: "Winterzeit",
      backHint: ({ from, to }) => `Um ${uhr(to)} Uhr geht die Uhr auf ${uhr(from)} Uhr zurück. Diese Zeit gibt es zweimal.`,
    },
  },
});

export type HoursMessages = ReturnType<(typeof messages)["resolve"]>["t"];
export const hoursMessages = (locale: string): HoursMessages => messages.resolve([locale]).t;
export const checkHoursMessages = () => messages.check();
