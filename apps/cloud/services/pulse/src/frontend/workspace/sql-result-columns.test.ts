import { expect, test } from "bun:test";
import { sqlCellText, sqlResultWidths } from "./sql-result-columns";

const time = "2026-11-25 09:00:00";
const dimensions = { host: "node-1", device: "nvme0n1", region: "south", rack: "rack-12" };
const widths = (...cells: [name: string, type: string, value: unknown][]) =>
  sqlResultWidths({ columns: cells.map(([name, type]) => ({ name, type })), rows: [cells.map(([, , value]) => value)] });
const total = (list: { px: number }[]) => list.reduce((sum, { px }) => sum + px, 0);

test("a cell shows the raw value", () => {
  expect([null, 2026, "door", { host: "node-1" }].map(sqlCellText)).toEqual(["NULL", "2026", "door", '{"host":"node-1"}']);
});

test("a time and its dimensions both get the room their values ask for", () => {
  const [first, second] = widths(["time", "DateTime('UTC')", time], ["dimensions", "JSON", dimensions]);
  // measured in the browser: 163 and 444 px
  expect(first!.px).toBeGreaterThanOrEqual(163);
  expect(second!.px).toBeGreaterThanOrEqual(444);
  expect(first!.px + second!.px).toBeLessThanOrEqual(719);
});

test("room that short columns do not need goes to the long value, not to the first column", () => {
  for (const list of [
    widths(["a", "UInt64", 1], ["b", "UInt64", 2], ["note", "String", "x".repeat(200)]),
    widths(["time", "DateTime('UTC')", time], ["name", "String", "hall-1"], ["note", "String", "x".repeat(200)]),
  ]) {
    expect(list.map(({ rest }) => rest)).toEqual([false, false, true]);
    expect(list[0]!.px).toBeLessThanOrEqual(180);
    expect(list[1]!.px).toBe(78);
  }
});

test("five counts leave a time at the end whole", () => {
  const counts = ["a", "b", "c", "d", "e"].map((name): [string, string, unknown] => [name, "UInt64", 12]);
  expect(widths(...counts, ["last_seen", "DateTime('UTC')", time])[5]!.px).toBeGreaterThanOrEqual(163);
});

test("long values share the room, and the longest gives way first", () => {
  const list = widths(["message", "String", "x".repeat(300)], ["dimensions", "JSON", dimensions], ["note", "String", "x".repeat(200)]);
  expect(list[0]).toEqual({ px: 240, rest: true });
  expect(list[1]!.px).toBeGreaterThan(280);
  expect(total(list)).toBeLessThanOrEqual(879);
});

test("a result without columns has no widths", () => {
  expect(sqlResultWidths({ columns: [], rows: [] })).toEqual([]);
});
