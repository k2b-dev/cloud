import { Button, VirtualTableBody } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { showcase } from "../showcase";

type Reading = { kind: "reading"; id: string; sensor: string; time: string; value: string; note: string };
type Heading = { kind: "heading"; id: string; day: string };

const sensors = ["Boiler room", "Cold store", "Roof", "Workshop", "Office, first floor"];
const notes = [
  "",
  "",
  "Door open",
  "",
  "Sensor replaced by Tom Adler. The first values after the change can be up to two degrees too low.",
  "",
];
const dayName = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** 4,800 readings, one every half hour, the newest first. */
const readings: Reading[] = Array.from({ length: 4800 }, (_, index) => ({
  kind: "reading",
  id: `reading-${index}`,
  sensor: sensors[(index * 3) % sensors.length]!,
  time: `${String(23 - Math.floor((index % 48) / 2)).padStart(2, "0")}:${index % 2 ? "00" : "30"}`,
  value: `${(18 + ((index * 37) % 60) / 10).toFixed(1)} °C`,
  note: notes[(index * 5) % notes.length]!,
}));
/** A heading is a row of its own: with `headings` one stands before each day. */
const rowsOf = (headings: boolean, withNotes: boolean) =>
  readings.flatMap((reading, index): (Reading | Heading)[] => {
    const row = withNotes ? reading : { ...reading, note: "" };
    if (!headings || index % 48 > 0) return [row];
    return [{ kind: "heading", id: `day-${index}`, day: dayName.format(Date.UTC(2026, 11, 18 - index / 48)) }, row];
  });

const table = { width: "100%", "table-layout": "fixed", "border-spacing": "0" } as const;
const cell = { padding: "8px 16px", "border-bottom": "1px solid var(--k2-n200)", "vertical-align": "top", "text-align": "start" } as const;
const heading = { ...cell, "font-weight": "600", "padding-top": "20px" } as const;
const head = { ...cell, position: "sticky", top: "0", background: "var(--k2-surface)", "font-weight": "500" } as const;

export default showcase(VirtualTableBody<Reading | Heading>, {
  lead: "The body of a table you draw yourself. It keeps your markup and only draws the rows in view.",
  start: { groups: false, notes: false, more: false },
  options: [
    { name: "groups", label: "Day headings" },
    { name: "notes", label: "Rows of different height" },
    { name: "more", label: "More rows to load" },
  ],
  variants: {
    "4,800 rows": {},
    "Day headings": { groups: true },
    "Different heights": { notes: true },
    "More to load": { more: true },
  },
  place: "pane",
  height: 400,
  example: (p) => {
    const [loaded, setLoaded] = createSignal(p.more ? 6 : 5000);
    const items = createMemo(() => rowsOf(p.groups, p.notes));
    return (
      <table style={table} aria-label="Readings" aria-rowcount={p.more ? -1 : undefined}>
        <thead>
          <tr>
            <th style={head}>Sensor</th>
            <th style={{ ...head, width: "72px" }}>Time</th>
            <th style={{ ...head, width: "88px" }}>Value</th>
          </tr>
        </thead>
        <VirtualTableBody
          items={items().slice(0, loaded())}
          rowKey={(item) => item.id}
          columns={3}
          estimate={(item) => (item.kind === "heading" ? 49 : 37)}
          row={(item) => {
            const row = item();
            return row.kind === "heading" ? (
              <tr>
                <th style={heading} colSpan={3} scope="colgroup">
                  {row.day}
                </th>
              </tr>
            ) : (
              <tr>
                <td style={cell}>
                  {row.sensor}
                  <div>{row.note}</div>
                </td>
                <td style={cell}>{row.time}</td>
                <td style={cell}>{row.value}</td>
              </tr>
            );
          }}
        />
        {p.more && (
          <Show when={loaded() < readings.length}>
            <tbody>
              <tr>
                <td style={cell} colSpan={3}>
                  <Button onClick={() => setLoaded(loaded() + 50)}>Show 50 more</Button>
                </td>
              </tr>
            </tbody>
          </Show>
        )}
      </table>
    );
  },
});
