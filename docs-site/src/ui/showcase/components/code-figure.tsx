import { CodeFigure } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(CodeFigure, {
  lead: "A short code in large groups, to compare it with another screen.",
  start: { value: "482913", label: "Pairing code", group: 3 },
  options: ["value", "label", { name: "group", min: 2, max: 6 }],
  variants: {
    "Six digits": {},
    "Groups of four": { value: "48291307", group: 4 },
    Letters: { value: "K7QX2M", label: "Room code" },
    "One group": { value: "4829", label: "Table number", group: 4 },
  },
  defaults: { group: 3 },
  height: 200,
  example: (p) => <CodeFigure value={p.value} label={p.label} group={p.group} />,
});
