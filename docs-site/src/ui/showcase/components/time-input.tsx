import { Field, TimeInput } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(TimeInput, {
  lead: "A time of day, typed the way people write it.",
  start: { label: "Start time", value: "09:30", dayEnd: false, hint: false, error: false, disabled: false },
  options: ["label", "dayEnd", "hint", "error", "disabled"],
  variants: {
    Time: {},
    Empty: { value: "" },
    "With hint": { hint: true },
    "End of the day": { label: "Closes at", value: "24:00", dayEnd: true },
    Error: { error: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 240,
  example: (p) => {
    const [time, setTime] = createSignal(p.value);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "Doors open 15 minutes earlier." : undefined}
        error={p.error ? "The room is taken until 11:00." : undefined}
      >
        <TimeInput value={time()} onInput={setTime} dayEnd={p.dayEnd} placeholder="09:00" disabled={p.disabled} />
      </Field>
    );
  },
});
