/** The sliders of `v2-slider-zero.fixture.tsx`, which its test measures. */
export type Case = { name: string; min?: number; max?: number; step?: number; value: number; disabled?: boolean; rtl?: boolean };

export const cases: Case[] = [
  { name: "full-left", min: -100, max: 100, value: -100 },
  { name: "full-low", min: -100, max: 100, value: -40 },
  { name: "full-zero", min: -100, max: 100, value: 0 },
  { name: "full-high", min: -100, max: 100, value: 40 },
  { name: "full-right", min: -100, max: 100, value: 100 },
  { name: "uneven-low", min: -20, max: 100, value: -20 },
  { name: "uneven-zero", min: -20, max: 100, value: 0 },
  { name: "uneven-high", min: -20, max: 100, value: 40 },
  { name: "ends-at-zero", min: -100, max: 0, value: -40 },
  { name: "starts-at-zero", min: 0, max: 100, value: 40 },
  { name: "above-zero", min: 8, max: 64, value: 20 },
  { name: "odd-step-low", min: -10, max: 10, step: 3, value: -1 },
  { name: "odd-step-high", min: -10, max: 10, step: 3, value: 2 },
  { name: "thirds-zero", min: -1, max: 2, value: 0 },
  { name: "outside", min: -100, max: 100, value: 250 },
  { name: "disabled", min: -100, max: 100, value: -40, disabled: true },
  { name: "rtl-low", min: -100, max: 100, value: -40, rtl: true },
  { name: "rtl-high", min: -20, max: 100, value: 40, rtl: true },
  { name: "rtl-zero", min: -100, max: 100, value: 0, rtl: true },
];
