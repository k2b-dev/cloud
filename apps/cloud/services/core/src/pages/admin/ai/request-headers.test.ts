import { expect, test } from "bun:test";
import { patchAiRequestHeaders } from "../../../../../../../../packages/cloud/src/shared/ai-request-options";
import { type HeaderRow, headerChange } from "./request-headers";

const row = (name: string, value = "", stored = false): HeaderRow => ({ name, value, ...(stored ? { stored } : {}) });
const many = (count: number, prefix = "X-N") => Array.from({ length: count }, (_, at) => row(`${prefix}${at}`, "demo"));
const names = (rows: HeaderRow[]) => rows.map((entry) => entry.name);
/** What the provider has after the server took each request. */
const saved = (had: Record<string, string>, patches: Record<string, string | null>[]) => patches.reduce(patchAiRequestHeaders, had);

test("a header keeps, changes, replaces or loses its value as the rows say, and the server takes it", () => {
  const had = { "X-Demo": "old", "X-Keep": "kept" };
  const stored = Object.keys(had);
  const cases: [rows: HeaderRow[], patches: Record<string, string | null>[], after: Record<string, string>][] = [
    [[row("X-Demo", "", true), row("X-Keep", "", true)], [], had],
    [[row("X-Demo", "new", true), row("X-Keep", "", true)], [{ "X-Demo": "new" }], { "X-Demo": "new", "X-Keep": "kept" }],
    [[row("X-Keep", "", true)], [{ "X-Demo": null }], { "X-Keep": "kept" }],
    // a new row that names a stored header gives it a new value, also in another spelling
    [
      [row("X-Demo", "", true), row("X-Keep", "", true), row("X-Demo", "new")],
      [{ "X-Demo": "new" }],
      { "X-Demo": "new", "X-Keep": "kept" },
    ],
    [
      [row("X-Demo", "", true), row("X-Keep", "", true), row(" x-demo ", "new")],
      [{ "x-demo": "new" }],
      { "x-demo": "new", "X-Keep": "kept" },
    ],
    // removed and added again in another spelling: one entry, never both names
    [[row("X-Keep", "", true), row("x-demo", "new")], [{ "x-demo": "new" }], { "x-demo": "new", "X-Keep": "kept" }],
    // an empty row is none, and one that only repeats a stored name sets nothing
    [[row("X-Demo", "", true), row("X-Keep", "", true), row(""), row("x-demo")], [], had],
  ];
  for (const [rows, patches, after] of cases) {
    const change = headerChange(rows, stored);
    expect({ rows, ...change }).toEqual({ rows, patches, refused: [] });
    expect(saved(had, change.patches)).toEqual(after);
  }
  expect(headerChange([row("X-Title", "Demo"), row("X-Empty"), row("")])).toEqual({
    patches: [{ "X-Title": "Demo", "X-Empty": "" }],
    refused: [],
  });
});

test("what the server refuses is marked at its row", () => {
  const refused = (rows: HeaderRow[], stored: string[] = []) =>
    headerChange(rows, stored).refused.map(({ row: at, problem }) => `${at} ${problem}`);
  expect(refused([row(""), row("bad name", "demo"), row("Host", "demo"), row("", "demo"), row("X-A", "Grüße")])).toEqual([
    "1 name",
    "2 reserved",
    "3 name",
    "4 value",
  ]);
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
  expect(() => patchAiRequestHeaders({}, headerChange(many(33)).patches[0]!)).toThrow();
  const kept = many(32).map((entry) => row(entry.name, "", true));
  expect(headerChange([...kept, row("X-More", "demo")], names(kept)).refused).toEqual([{ row: 32, problem: "count" }]);
  // a new value for a stored one adds none
  expect(headerChange([...kept, row("x-n0", "demo")], names(kept)).refused).toEqual([]);
  // all of them exchanged for others: more than one request may change, so it takes two
  const others = many(32, "X-O");
  const { patches, refused } = headerChange(others, names(kept));
  expect({ refused, parts: patches.map((patch) => Object.keys(patch).length) }).toEqual({ refused: [], parts: [32, 32] });
  const had = Object.fromEntries(kept.map((entry) => [entry.name, "old"]));
  expect(Object.keys(saved(had, patches))).toEqual(names(others));
});
