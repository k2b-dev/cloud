import { DateTimeInput, Field } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(DateTimeInput, {
  lead: "A day and a time of day together, such as the start of a meeting.",
  start: { label: "Starts", value: "2026-12-15T09:30", timeOptional: false, optional: false, hint: false, error: false },
  options: ["label", "timeOptional", "optional", "hint", "error"],
  variants: {
    "Day and time": {},
    Empty: { value: "" },
    Optional: { label: "Reminder", value: "", optional: true },
    "Time may stay open": { label: "Due", value: "2026-12-18", timeOptional: true },
    "With hint": { hint: true },
    Error: { error: true },
  },
  place: "field",
  height: 240,
  example: (p) => {
    const [start, setStart] = createSignal(p.value);
    return (
      <Field
        label={p.label}
        optional={p.optional ? "optional" : undefined}
        hint={p.hint ? "Guests see this time in their own time zone." : undefined}
        error={p.error ? "The start is after the end." : undefined}
      >
        <DateTimeInput value={start()} onInput={setStart} timeOptional={p.timeOptional} timeZone="Europe/Berlin" />
      </Field>
    );
  },
});
