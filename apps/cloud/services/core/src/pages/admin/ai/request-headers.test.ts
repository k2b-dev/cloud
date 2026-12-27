import { expect, test } from "bun:test";
import { type HeaderRow, headerChange } from "./request-headers";

const row = (name: string, value = "", stored = false): HeaderRow => ({ name, value, ...(stored ? { stored } : {}) });
const many = (count: number, prefix = "X-N") => Array.from({ length: count }, (_, at) => row(`${prefix}${at}`, "demo"));
const names = (rows: HeaderRow[]) => rows.map((entry) => entry.name);

test("a header keeps, changes, replaces or loses its value as the rows say", () => {
  const stored = ["X-Demo", "X-Keep"];
  const cases: [rows: HeaderRow[], patches: Record<string, string | null>[]][] = [
    [[row("X-Demo", "", true), row("X-Keep", "", true)], []],
    [[row("X-Demo", "new", true), row("X-Keep", "", true)], [{ "X-Demo": "new" }]],
    [[row("X-Keep", "", true)], [{ "X-Demo": null }]],
    // a new row that names a stored header gives it a new value, also in another spelling
    [[row("X-Demo", "", true), row("X-Keep", "", true), row("X-Demo", "new")], [{ "X-Demo": "new" }]],
    [[row("X-Demo", "", true), row("X-Keep", "", true), row(" x-demo ", "new")], [{ "x-demo": "new" }]],
    // removed and added again in another spelling: one entry, never both names
    [[row("X-Keep", "", true), row("x-demo", "new")], [{ "x-demo": "new" }]],
    // an empty row is none, and one that only repeats a stored name sets nothing
    [[row("X-Demo", "", true), row("X-Keep", "", true), row(""), row("x-demo")], []],
  ];
  for (const [rows, patches] of cases) {
    const change = headerChange(rows, stored);
    expect({ rows, ...change }).toEqual({ rows, patches, refused: [] });
  }
  expect(headerChange([row("X-Title", "Demo"), row("X-Empty"), row("")])).toEqual({
    patches: [{ "X-Title": "Demo", "X-Empty": "" }],
    refused: [],
  });
});

test("what the server refuses is marked at its row", () => {
  const refused = (rows: HeaderRow[], stored: string[] = []) =>
    headerChange(rows, stored).refused.map(({ row: at, problem }) => `${at} ${problem}`);
  expect(
    refused([row(""), row("bad name", "demo"), row("Host", "demo"), row("", "demo"), row("X-A", "Grüße"), row("n".repeat(129), "demo")]),
  ).toEqual(["1 name", "2 reserved", "3 name", "4 value", "5 name"]);
  expect(refused([row("X-Demo", "one"), row("x-demo", "two")])).toEqual(["1 duplicate"]);
  // two new values for one stored header
  expect(refused([row("X-Demo", "one", true), row("X-Demo", "two")], ["X-Demo"])).toEqual(["1 duplicate"]);
});

test("a provider has at most 32 headers, counted with the ones that stay", () => {
  expect(headerChange(many(32)).refused).toEqual([]);
  expect(headerChange(many(34)).refused).toEqual([
    { row: 32, problem: "count" },
    { row: 33, problem: "count" },
  ]);
  const kept = many(32).map((entry) => row(entry.name, "", true));
  expect(headerChange([...kept, row("X-More", "demo")], names(kept)).refused).toEqual([{ row: 32, problem: "count" }]);
  // a new value for a stored one adds none
  expect(headerChange([...kept, row("x-n0", "demo")], names(kept)).refused).toEqual([]);
  // all of them exchanged for others: more than one request may change, so it takes two
  const others = many(32, "X-O");
  const { patches, refused } = headerChange(others, names(kept));
  expect({ refused, parts: patches.map((patch) => Object.keys(patch).length) }).toEqual({ refused: [], parts: [32, 32] });
  expect(patches[0]).toEqual(Object.fromEntries(names(kept).map((name) => [name, null])));
});
