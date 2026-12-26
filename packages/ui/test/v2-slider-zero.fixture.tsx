import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Slider } from "../src/v2";
import { cases } from "./v2-slider-zero.cases";

// Sliders on both sides of 0 and beside it (test of src/v2/slider-zero.browser.test.ts), rendered on the server and
// hydrated. `window.__k2SliderRange(min, max)` changes the range of the "live" one while it is open.

declare global {
  interface Window {
    __k2SliderRange?: (min: number, max: number) => void;
  }
}

export const Fixture = () => {
  const [range, setRange] = createSignal<[number, number]>([-100, 100]);
  if (typeof window !== "undefined") window.__k2SliderRange = (min, max) => setRange([min, max]);
  return (
    <LocaleProvider locale="en">
      {cases.map((one) => (
        <div data-case={one.name} dir={one.rtl ? "rtl" : undefined}>
          <Slider label={one.name} min={one.min} max={one.max} step={one.step} value={one.value} disabled={one.disabled} />
        </div>
      ))}
      <div data-case="live">
        <Slider label="live" min={range()[0]} max={range()[1]} value={40} />
      </div>
    </LocaleProvider>
  );
};
