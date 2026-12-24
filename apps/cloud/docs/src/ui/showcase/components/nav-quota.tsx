import { NavQuota } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const gigabytes = (used: number) => `${used} of 100 GB`;

export default showcase(NavQuota, {
  lead: "Shows how much of a limit is used, at the end of the sidebar.",
  start: { label: "Storage", value: 38 },
  options: ["label", { name: "value", min: 0, max: 100 }],
  variants: {
    "Plenty left": {},
    "Three quarters": { value: 78 },
    "Almost full": { value: 96 },
  },
  place: "field",
  height: 160,
  example: (p) => <NavQuota label={p.label} value={p.value} of={100} text={gigabytes(p.value)} />,
});
