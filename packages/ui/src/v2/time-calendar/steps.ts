import { clamp } from "./days";
import type { TimeCalendarStep } from "./types";

/** The steps on the axis from little to much time. The list stands beside it. */
export const SCALE = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year"] as const;
export type ScaleStep = (typeof SCALE)[number];

/** The steps between week and month. Points in the slider; the chosen one shows its word. */
export const WEEKS_OF: Partial<Record<TimeCalendarStep, number>> = { "2weeks": 2, "3weeks": 3, "4weeks": 4 };

/** Below this width of the calendar itself, not of the window, the phone picture takes over. */
export const PHONE_WIDTH = 560;

/** Below this width there is no room for a slider of words only, which fingers need. */
const TOUCH_WIDTH = 960;

/** Below this height of the calendar the steps between week and month have no room. The style sheet knows it as well. */
export const LOW_HEIGHT = 484;

export type Room = {
  readonly width: number;
  readonly height: number;
  /** Fingers are the main pointer: a point of the slider is too small for them, so its steps are words. */
  readonly touch?: boolean;
};

/** The five pictures. Between 2 weeks and a month nothing is exchanged: it is one band whose rows change their height. */
export type ViewName = "hours" | "weeks" | "year" | "list" | "phone";

const fits = (step: ScaleStep, room: Room, times: boolean): boolean => {
  if (room.width < PHONE_WIDTH) return step === "week" || step === "month" || step === "year";
  if (step === "day") return times && room.width >= 640;
  return !WEEKS_OF[step] || (room.width >= (room.touch ? TOUCH_WIDTH : 720) && room.height >= LOW_HEIGHT);
};

/** The steps of the slider: what the application offers and there is room for, in the order of the axis. */
export const offeredSteps = (room: Room, options: { steps?: readonly TimeCalendarStep[]; times: boolean }): ScaleStep[] =>
  SCALE.filter((step) => (options.steps?.includes(step) ?? true) && fits(step, room, options.times));

/**
 * The step in the picture. The chosen one is kept apart, so it comes back once there is room for it again. Without room a
 * day becomes its week and everything else the month, or the closest step the application offers.
 */
export const shownStep = (chosen: TimeCalendarStep, offered: readonly ScaleStep[]): TimeCalendarStep => {
  if (chosen === "list" || offered.includes(chosen)) return chosen;
  const instead = chosen === "day" ? "week" : "month";
  if (offered.includes(instead) || offered.length === 0) return instead;
  const at = SCALE.indexOf(chosen);
  return offered.reduce((best, step) => (Math.abs(SCALE.indexOf(step) - at) < Math.abs(SCALE.indexOf(best) - at) ? step : best));
};

/**
 * The step whose picture a told place most likely comes from: the one a page with room for all of them shows. The year
 * never says anything else than its own beginning, so where it would stand in, the place comes from the chosen step.
 */
export const toldStep = (chosen: TimeCalendarStep, options: { steps?: readonly TimeCalendarStep[]; times: boolean }): TimeCalendarStep => {
  const shown = shownStep(chosen, offeredSteps({ width: Infinity, height: Infinity }, options));
  return shown === "year" ? chosen : shown;
};

export const viewOf = (step: TimeCalendarStep, options: { phone: boolean; times: boolean }): ViewName => {
  if (step === "list" || step === "year") return step;
  if (options.phone) return "phone";
  return options.times && (step === "day" || step === "week") ? "hours" : "weeks";
};

/** The step some places further on the axis, or nothing at its end. */
export const stepBeside = (step: TimeCalendarStep, offered: readonly ScaleStep[], by: number): ScaleStep | undefined => {
  const at = offered.indexOf(step as ScaleStep);
  return at < 0 ? undefined : offered[at + by];
};

/* ---- The slider ---- */

/** Widths of the words in px, as drawn. `point` is the widest word that a point can show. */
export type SliderWords = Readonly<Record<"day" | "week" | "month" | "year" | "point", number>>;
/** Points between the words, or for fingers only words, or on a phone words of equal width over the whole slider. */
export type SliderForm = "points" | "words" | { readonly equal: number };
export type SliderSlot = { readonly step: ScaleStep; readonly left: number; readonly width: number };

const RIM = 2;

/**
 * Where each step stands. All points together take the same room whether one of them is chosen or not, so the slider
 * never changes its width and nothing beside it moves.
 */
export const sliderSlots = (
  steps: readonly ScaleStep[],
  chosen: ScaleStep | undefined,
  words: SliderWords,
  form: SliderForm = "points",
): SliderSlot[] => {
  if (typeof form === "object") {
    const width = Math.floor((form.equal - 2 * RIM) / steps.length);
    return steps.map((step, index) => ({ step, left: RIM + index * width, width }));
  }
  const wide = words.point + 20;
  const points = steps.filter((step) => WEEKS_OF[step]).length;
  // One word and small points beside it, spread evenly while none of them is chosen.
  const small = 15;
  const all = wide + (points - 1) * small;
  const between = chosen && WEEKS_OF[chosen] && steps.includes(chosen);
  let left = RIM;
  return steps.map((step) => {
    const width = !WEEKS_OF[step]
      ? words[step as "day"] + 24
      : form === "words"
        ? wide
        : between
          ? step === chosen
            ? wide
            : small
          : all / points;
    const slot = { step, left, width };
    left += width;
    return slot;
  });
};

export const sliderWidth = (slots: readonly SliderSlot[]): number => {
  const last = slots.at(-1);
  return last ? last.left + last.width + RIM : 0;
};

/** The white face at a place on the axis, also between two steps: 1.5 lies halfway from the second to the third. */
export const sliderFace = (at: number, slotsFor: (chosen: ScaleStep) => SliderSlot[], steps: readonly ScaleStep[]) => {
  const low = clamp(Math.floor(at), 0, steps.length - 1);
  const high = Math.min(low + 1, steps.length - 1);
  const [a, b] = [slotsFor(steps[low]!)[low]!, slotsFor(steps[high]!)[high]!];
  const share = clamp(at - low, 0, 1);
  const width = a.width + (b.width - a.width) * share;
  const middle = a.left + a.width / 2 + (b.left + b.width / 2 - a.left - a.width / 2) * share;
  return { left: Math.round(middle - width / 2), width: Math.round(width) };
};

/** The place on the axis under a pointer. It uses the slots without a choice, so it does not jump while they change. */
export const sliderPlace = (x: number, resting: readonly SliderSlot[]): number => {
  const middles = resting.map((slot) => slot.left + slot.width / 2);
  if (middles.length === 0 || x <= middles[0]!) return 0;
  for (let index = 1; index < middles.length; index++) {
    if (x < middles[index]!) return index - 1 + (x - middles[index - 1]!) / (middles[index]! - middles[index - 1]!);
  }
  return middles.length - 1;
};
