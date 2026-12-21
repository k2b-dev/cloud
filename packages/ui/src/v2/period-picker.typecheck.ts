import { field, type PeriodValue } from "./list-query";
import { PeriodPanel, PeriodPicker } from "./period-picker";

// The same declaration is usable on its own and with the application's trigger. The callback keeps its preset union.
const period = field.dateRange({
  label: "Issued",
  presets: [
    { value: "today", label: "Today" },
    { value: "start", label: "Since the start", resolve: (today) => ({ from: "2026-01-01", to: today }) },
  ],
  max: "today",
  maxDays: 92,
});
const change = (_value: PeriodValue<"today" | "start">) => {};
PeriodPicker({ ...period, value: { kind: "preset", preset: "today" }, onChange: change });
PeriodPanel({ ...period, onChange: change, trigger: (Trigger) => Trigger({ children: "Issued" }) });
// @ts-expect-error The value cannot widen the set of presets.
PeriodPicker({ ...period, value: { kind: "preset", preset: "missing" }, onChange: change });
// @ts-expect-error There is no finite day count for an open period.
PeriodPicker({ label: "Issued", maxDays: 3, openEnded: true, onChange: () => {} });
// @ts-expect-error A custom panel needs a trigger.
PeriodPanel({ ...period, onChange: change });
