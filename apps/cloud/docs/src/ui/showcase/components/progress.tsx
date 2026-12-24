import { Progress } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const words = (value: number, of: number, unit: string) => `${value} of ${of} ${unit}`;

export default showcase(Progress, {
  lead: "A thin bar for how much of a known total is done or used.",
  start: { value: 3, of: 8, unit: "files uploaded", label: true, status: "" },
  options: [
    { name: "value", min: 0, max: 20 },
    { name: "of", min: 1, max: 20 },
    { name: "status", values: { "": "None", warn: "warn", bad: "bad" } },
    { name: "label", label: "Words beside it" },
  ],
  variants: {
    Running: {},
    Complete: { value: 8 },
    "Almost full": { value: 11, of: 12, unit: "GB used", status: "warn" },
    Full: { value: 12, of: 12, unit: "GB used", status: "bad" },
    "Bar only": { label: false },
  },
  height: 160,
  example: (p) => (
    <Progress value={p.value} of={p.of} status={p.status || undefined} label={p.label ? words(p.value, p.of, p.unit) : undefined} />
  ),
});
