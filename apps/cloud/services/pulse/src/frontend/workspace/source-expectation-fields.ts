import { createSignal } from "solid-js";

/** The usual answers to how often a push source delivers, in seconds; any other value is "every" or "daily". */
export const EXPECTATION_PRESETS = ["3600", "86400"] as const;
const isPreset = (mode: string) => EXPECTATION_PRESETS.some((preset) => preset === mode);

const initialMode = (initial: { expectEverySeconds?: number | null; expectDailyBy?: string | null }) => {
  if (initial.expectEverySeconds == null) return initial.expectDailyBy ? "daily" : "none";
  const seconds = String(initial.expectEverySeconds);
  return isPreset(seconds) ? seconds : "every";
};

// Domain-only form state shared by the create and edit flows. Mode changes clear
// the other expectation explicitly in the request, including "none".
export function createSourceExpectationForm(initial: { expectEverySeconds?: number | null; expectDailyBy?: string | null }) {
  const [mode, setMode] = createSignal(initialMode(initial));
  const [seconds, setSeconds] = createSignal<number | null>(initial.expectEverySeconds ?? 3600);
  const [time, setTime] = createSignal(initial.expectDailyBy ?? "04:00");
  const valid = () =>
    mode() === "every"
      ? Number.isInteger(seconds()) && seconds()! > 0 && seconds()! <= 2_147_483_647
      : mode() !== "daily" || /^([01]\d|2[0-3]):[0-5]\d$/.test(time());
  const value = () => ({
    expectEverySeconds: isPreset(mode()) ? Number(mode()) : mode() === "every" ? seconds() : null,
    expectDailyBy: mode() === "daily" ? time() : null,
  });
  return { mode, setMode, seconds, setSeconds, time, setTime, valid, value };
}
