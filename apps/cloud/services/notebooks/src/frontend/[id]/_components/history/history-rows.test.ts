import { expect, test } from "bun:test";
import type { HistoryRow } from "../../../../service/note-history";
import { matchParts } from "./drawing";
import { daysOf, drawnId, keepRows, nearestRow, rowsOf } from "./history-rows";

const row = (key: string, at: string, change: Partial<HistoryRow> = {}): HistoryRow => ({
  key,
  versionId: key.startsWith("now-") ? null : key,
  at: `2026-11-${at}:00.000Z`,
  people: [],
  changes: null,
  first: false,
  current: false,
  state: `now-${key}`,
  ...change,
});
const keys = (rows: readonly HistoryRow[]) => rows.map(({ key }) => key);

test("every version stands once, and only the newest page knows what the note reads like now", () => {
  const newest = { rows: [row("now-x", "20T12:00", { current: true }), row("v3", "20T11:00"), row("v2", "20T10:00")] };
  const older = { rows: [row("now-old", "20T10:30", { current: true }), row("v2", "20T10:00"), row("v1", "19T10:00", { current: true })] };
  const rows = rowsOf([newest, older]);
  expect(keys(rows)).toEqual(["now-x", "v3", "v2", "v1"]);
  expect(rows.map(({ current }) => current)).toEqual([true, false, false, false]);
});

test("a state that was typed over keeps its place while somebody looks at it, and goes once a version holds it", () => {
  const held = row("now-a", "20T10:30", { current: true });
  const page = { rows: [row("now-b", "20T12:00", { current: true }), row("v2", "20T11:00"), row("v1", "20T10:00")] };
  const rows = rowsOf([page], held);
  expect(keys(rows)).toEqual(["now-b", "v2", "now-a", "v1"]);
  expect(rows[2]!.current).toBe(false);
  expect(keys(rowsOf([page], page.rows[1]))).toEqual(["now-b", "v2", "v1"]);
});

test("loaded pages stay after a new version when they still join the newest page", () => {
  const second = { rows: [row("v2", "20T10:00"), row("v1", "19T10:00")] };
  const third = { rows: [row("v0", "18T10:00")] };
  const fresh = [{ rows: [row("v4", "20T12:00"), row("v3", "20T11:00"), row("v2", "20T10:00")] }];
  expect(keepRows(fresh, [second, third], true)).toEqual([second, third]);
  expect(keepRows(fresh, [second, third], false)).toEqual([second, third]);
  expect(keepRows([{ rows: [row("v9", "21T10:00")] }], [second, third], false)).toBeNull();
});

test("days follow the reader's own time zone", () => {
  const rows = [row("v3", "20T23:30"), row("v2", "20T22:30"), row("v1", "20T08:00")];
  const day = (timeZone: string) => (at: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(at));
  expect(daysOf(rows, day("UTC")).map(({ rows }) => keys(rows))).toEqual([["v3", "v2", "v1"]]);
  expect(daysOf(rows, day("Europe/Berlin")).map(({ day, rows }) => [day, keys(rows)])).toEqual([
    ["2026-11-21", ["v3"]],
    ["2026-11-20", ["v2", "v1"]],
  ]);
});

test("the nearest version takes the place of one that is gone, and the newest is drawn as such", () => {
  const rows = [row("v3", "20T12:00", { current: true }), row("v2", "20T10:00"), row("v1", "19T10:00")];
  expect(nearestRow(rows, "2026-11-20T10:50:00.000Z")?.key).toBe("v2");
  expect(nearestRow(rows, "2026-11-01T00:00:00.000Z")?.key).toBe("v1");
  expect(nearestRow([], "2026-11-01T00:00:00.000Z")).toBeUndefined();
  expect(drawnId(rows[0]!)).not.toBe(drawnId({ ...rows[0]!, current: false }));
});

test("the same parts of two versions find each other, in order and each only once", () => {
  const match = (before: string, after: string) => matchParts([...before], [...after]);
  expect(match("abc", "abc")).toEqual([0, 1, 2]);
  expect(match("abc", "abxc")).toEqual([0, 1, -1, 2]);
  expect(match("abxc", "abc")).toEqual([0, 1, 3]);
  expect(match("abc", "axc")).toEqual([0, -1, 2]);
  // what moved past what stays is drawn anew
  expect(match("abcd", "dabc")).toEqual([-1, 0, 1, 2]);
  // equal parts, such as rules between sections, belong to their neighbors
  expect(match("a-b-c", "a-x-b-c")).toEqual([0, 1, -1, -1, 2, 3, 4]);
  expect(match("----", "--")).toEqual([0, 1]);
  for (const [before, after] of [
    ["-a-a-", "a--a-a"],
    ["xyxyx", "yxyxy"],
    ["", "ab"],
    ["ab", ""],
  ] as const) {
    const places = match(before, after).filter((place) => place >= 0);
    expect(places).toEqual([...new Set(places)].sort((a, b) => a - b));
  }
});
