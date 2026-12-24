import { Row, type TickState, Ticks } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** 30 minutes, all fine except for the ones named. */
const minutes = (state: TickState, at: number[]) =>
  Array.from({ length: 30 }, (_, minute): TickState => (at.includes(minute) ? state : "ok"));
const healthy = minutes("ok", []);
const failing = minutes("bad", [11, 12, 13]);
const slow = minutes("warn", [6, 7, 18, 24, 25]);
const gaps = minutes("none", [0, 1, 2, 3, 4, 5, 6, 7]);
const shift = minutes("open", [26, 27, 28, 29]);

export default showcase(Ticks, {
  lead: "One small mark per minute, day or place, so a failure or a gap shows at a glance.",
  start: { content: "failing", stretch: false, color: "" },
  options: [
    {
      name: "content",
      values: { healthy: "All fine", failing: "Failures", slow: "Slow", gaps: "No data", shift: "Places to fill", list: "List" },
    },
    { name: "stretch", label: "Full width" },
    { name: "color", values: { "": "App", "#0e7490": "Cyan", "#7c3aed": "Violet" } },
  ],
  variants: {
    "In a list": { content: "list" },
    "Full width": { stretch: true },
    "All fine": { content: "healthy" },
    Slow: { content: "slow" },
    "No data yet": { content: "gaps" },
    "Places to fill": { content: "shift", color: "#7c3aed" },
  },
  place: "field",
  height: 240,
  example: (p) =>
    p.content === "list" ? (
      <>
        <Row
          lines={["Website"]}
          end={<Ticks slots={healthy} label="Website, last 30 minutes: no failures" color={p.color || undefined} />}
        />
        <Row
          lines={["Database"]}
          end={<Ticks slots={failing} label="Database, last 30 minutes: 3 failures" color={p.color || undefined} />}
        />
        <Row lines={["Search"]} end={<Ticks slots={slow} label="Search, last 30 minutes: 5 slow answers" color={p.color || undefined} />} />
        <Row lines={["Mail"]} end={<Ticks slots={gaps} label="Mail, last 30 minutes: no data for 8" color={p.color || undefined} />} />
      </>
    ) : (
      <Ticks
        slots={
          p.content === "healthy"
            ? healthy
            : p.content === "slow"
              ? slow
              : p.content === "gaps"
                ? gaps
                : p.content === "shift"
                  ? shift
                  : failing
        }
        label={
          p.content === "shift"
            ? "Saturday: 26 of 30 places filled"
            : p.content === "healthy"
              ? "Database, last 30 minutes: no failures"
              : p.content === "slow"
                ? "Database, last 30 minutes: 5 slow answers"
                : p.content === "gaps"
                  ? "Database, last 30 minutes: no data for 8"
                  : "Database, last 30 minutes: 3 failures"
        }
        color={p.color || undefined}
        stretch={p.stretch}
      />
    ),
});
