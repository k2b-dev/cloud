import { Field, Slider } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Slider, {
  lead: "Sets a number by dragging, where the feel matters more than the exact value.",
  start: { label: "Opacity", value: 75, max: 100, step: 5, unit: "%", reset: false, hint: false, disabled: false },
  options: [
    "label",
    { name: "max", min: 20, max: 200, step: 10 },
    { name: "step", min: 1, max: 20 },
    "unit",
    { name: "reset", label: "Double-click resets" },
    "hint",
    "disabled",
  ],
  variants: {
    Percent: {},
    Pixels: { label: "Corner radius", value: 12, max: 40, step: 1, unit: "px" },
    "Without a unit": { label: "Volume", value: 4, max: 20, step: 1, unit: "" },
    "With hint": { hint: true, reset: true },
    Disabled: { disabled: true },
  },
  defaults: { max: 100, step: 1 },
  place: "field",
  height: 240,
  example: (p) => {
    const [value, setValue] = createSignal(p.value);
    return (
      <Field label={p.label} hint={p.hint ? "Double-click the slider to go back to 100 %." : undefined}>
        <Slider
          value={value()}
          onChange={setValue}
          max={p.max}
          step={p.step}
          unit={p.unit}
          resetValue={p.reset ? 100 : undefined}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
