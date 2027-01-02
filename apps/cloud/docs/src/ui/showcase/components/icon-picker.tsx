import { IconPicker } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const used = ["ti ti-truck", "ti ti-calendar", "ti ti-users", "ti ti-coffee", "ti ti-receipt"];

export default showcase(IconPicker, {
  lead: "Picks an icon in a panel of your own.",
  start: { value: "ti ti-briefcase", recent: true },
  options: ["recent"],
  variants: {
    "Recently used": {},
    "Nothing used yet": { recent: false },
  },
  place: "field",
  height: 500,
  example: (p) => {
    const [icon, setIcon] = createSignal(p.value);
    return <IconPicker value={icon()} onPick={setIcon} recent={p.recent ? used : undefined} />;
  },
});
