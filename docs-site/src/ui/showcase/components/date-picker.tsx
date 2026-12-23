import { DatePicker, Field, Popover } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(DatePicker, {
  lead: "A calendar to pick one day from, for a popover of your own.",
  start: {
    open: true,
    text: "Delivery date",
    value: "2026-12-15",
    view: "months",
    time: false,
    limits: false,
    clear: false,
    error: false,
  },
  options: [
    { name: "text", label: "Button" },
    { name: "view", values: { months: "Month", weeks: "Six weeks" } },
    { name: "time", label: "With a time" },
    { name: "limits", label: "Last day" },
    { name: "clear", label: "Can be cleared" },
    "error",
  ],
  variants: {
    Month: {},
    "Day and time": { text: "Start of the meeting", value: "2026-12-16T09:30", time: true },
    "Limited days": { text: "Pick-up", value: "2026-12-10", limits: true },
    "Six weeks": { text: "Remind me", view: "weeks" },
  },
  defaults: { view: "months" },
  opens: "Open",
  height: 460,
  example: (p) => {
    const [open, setOpen] = createSignal(false);
    const [day, setDay] = createSignal(p.value);
    const pick = (next: string) => {
      setDay(next);
      setOpen(false);
    };
    return (
      <Popover
        icon="calendar"
        open={open()}
        onOpenChange={setOpen}
        content={
          <Field>
            <DatePicker
              label={p.text}
              view={p.view}
              value={day()}
              onPick={pick}
              time={p.time}
              min="2026-12-07"
              max={p.limits ? "2026-12-17" : undefined}
              onClear={p.clear ? () => pick("") : undefined}
              error={p.error ? "We are closed that day. Pick another one." : undefined}
              timeZone="Europe/Berlin"
              autoFocus
            />
          </Field>
        }
      >
        {p.text}
      </Popover>
    );
  },
});
