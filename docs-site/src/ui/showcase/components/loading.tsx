import { Loading } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Loading, {
  lead: "Holds the place of a list until its rows arrive, so nothing moves.",
  start: { rows: 4, lines: 2, lead: "", action: false, end: "", time: false, marks: false, groups: false },
  options: [
    { name: "rows", min: 1, max: 6 },
    { name: "lines", min: 1, max: 3 },
    { name: "lead", values: { "": "None", icon: "icon", mark: "mark", avatar: "avatar", timeline: "timeline" } },
    "action",
    { name: "end", values: { "": "None", text: "text", button: "button" } },
    "time",
    "marks",
    "groups",
  ],
  variants: {
    "Two lines": {},
    People: { lead: "avatar" },
    Icons: { lead: "icon", lines: 1, end: "text", rows: 6 },
    Messages: { lead: "avatar", lines: 3, time: true, marks: true, rows: 3 },
    "With actions": { lead: "mark", action: true, end: "button" },
    Groups: { groups: true, lead: "icon", lines: 1 },
    Timeline: { lead: "timeline", rows: 5 },
  },
  defaults: { rows: 3, lines: 1 },
  place: "pane",
  height: 320,
  example: (p) =>
    p.groups ? (
      <Loading
        groups={[2, 3]}
        lines={p.lines}
        lead={p.lead || undefined}
        action={p.action}
        end={p.end || undefined}
        time={p.time}
        marks={p.marks}
      />
    ) : (
      <Loading
        rows={p.rows}
        lines={p.lines}
        lead={p.lead || undefined}
        action={p.action}
        end={p.end || undefined}
        time={p.time}
        marks={p.marks}
      />
    ),
});
