import { DateInput, Field, Input, Presets } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const days = [
  { value: "2026-12-15", label: "Today" },
  { value: "2026-12-16", label: "Tomorrow" },
  { value: "2026-12-21", label: "Next Monday" },
];
const minutes = [
  { value: "30", label: "30 min" },
  { value: "60", label: "1 h" },
  { value: "120", label: "2 h" },
];

export default showcase(Presets, {
  lead: "The most usual values under a control, each one press away.",
  start: { kind: "minutes", label: "Estimate", value: "60", hint: false, error: false },
  options: [{ name: "kind", label: "Control", values: { minutes: "Number", day: "Date" } }, "label", "hint", "error"],
  variants: {
    Duration: {},
    Day: { kind: "day", label: "Due", value: "2026-12-16" },
    "Nothing chosen": { value: "" },
    "With hint": { hint: true },
    Error: { value: "", error: true },
  },
  place: "field",
  height: 260,
  example: (p) => {
    const [value, setValue] = createSignal(p.value);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "You can change this later." : undefined}
        error={p.error ? (value() ? undefined : "Say how long it takes.") : undefined}
      >
        {p.kind === "minutes" && (
          <Presets label={p.label} options={minutes} value={value()} onPick={setValue}>
            <Input type="number" min={1} value={value()} onInput={setValue} end="minutes" />
          </Presets>
        )}
        {p.kind === "day" && (
          <Presets label={p.label} options={days} value={value()} onPick={setValue}>
            <DateInput value={value()} onInput={setValue} timeZone="Europe/Berlin" />
          </Presets>
        )}
      </Field>
    );
  },
});
