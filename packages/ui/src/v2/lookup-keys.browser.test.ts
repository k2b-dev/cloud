import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Mode, Start } from "../../test/v2-lookup-keys.client";

// What every key does on every kind of row of a `Lookup`. The arrows, Home, End, Page Up and Page Down pass over a row that
// nobody can choose, so it is never the first, the last or the next one (test/v2-lookup-keys.client.tsx writes a list as
// `o[x]-`). The events come from the page itself; second-press.browser.test.ts has some of them with real keys.

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-lookup-keys.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const PAGES = 4;
/** What these turns do to each of these lists. A few pages share the work, and the answers keep the order of the lists. */
const turnsOn = async (mode: Mode, starts: readonly Start[], turns: readonly string[]) => {
  const size = Math.ceil(starts.length / PAGES);
  const parts = Array.from({ length: PAGES }, (_, index) => starts.slice(index * size, (index + 1) * size));
  const tables = await Promise.all(
    parts.map(async (part) => {
      const page = await browser.newPage();
      const errors = pageErrors(page);
      try {
        await page.route("https://keys.test/**", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><html lang="en"><body class="k2-ui"><div id="root"></div></body></html>',
          }),
        );
        await page.goto("https://keys.test/");
        await page.addScriptTag({ content: client });
        const table = await page.evaluate(([how, lists, keys]) => window.__turns(how, lists, keys), [mode, part, turns] as const);
        expect(errors).toEqual([]);
        return table;
      } finally {
        await page.close();
      }
    }),
  );
  return tables.flat();
};

const HELD = "*";
/** The turns of the table. `held` is a key that repeats, `⇧` is Shift, and `^↓` is the arrow down in the search. */
const TURNS: Record<string, string> = {
  "↓": "ArrowDown",
  "↓held": `ArrowDown${HELD}`,
  "↑": "ArrowUp",
  Home: "Home",
  End: "End",
  Enter: "Enter",
  "^↓": "search ArrowDown",
  "⇧↓": "Shift+ArrowDown",
  "⇧↓held": `Shift+ArrowDown${HELD}`,
  "⇧↑": "Shift+ArrowUp",
  "⇧Home": "Shift+Home",
  "⇧End": "Shift+End",
  "⇧Enter": "Shift+Enter",
};

// Each cell says where the focus is after the turn, and who was chosen or taken out with it: `b+ab` is the focus on b, with a
// and b chosen. `^` is the search. The person pressed the row that has the focus just before.
const SEVERAL = `
  list    ↓       ↓held   ↑       Home    End     Enter   ^↓      ⇧↓      ⇧↓held  ⇧↑      ⇧Home   ⇧End    ⇧Enter
  [o]oo   b       c       ^       a       c       a+a     a       b+ab    c+abc   a+a     a+a     c+abc   a+a
  o[o]o   c       c       a       a       c       b+b     b       c+bc    c+bc    a+ab    a+ab    c+bc    b+b
  oo[o]   c       c       b       a       c       c+c     c       c+c     c+c     b+bc    a+abc   c+c     c+c
  [o]ox   b       b       ^       a       c       a+a     a       b+ab    c+ab    a+a     a+a     c+ab    a+a
  o[o]x   c       c       a       a       c       b+b     b       c+b     c+b     a+ab    a+ab    c+b     b+b
  oo[x]   a       b       b       a       c       c-c     c       c       c       b+b     a+ab    c       c
  [o]xx   b       c       ^       a       c       a+a     a       b+a     c+a     a+a     a+a     c+a     a+a
  o[x]x   c       c       a       a       c       b-b     b       c       c       a+a     a+a     c       b
  ox[x]   a       a       b       a       c       c-c     c       c       c       b       a+a     c       c
  [x]xx   b       c       ^       a       c       a-a     a       b       c       ^       a       c       a
  x[x]x   c       c       a       a       c       b-b     b       c       c       a       a       c       b
  xx[x]   ^       ^       b       a       c       c-c     c       c       c       b       a       c       c
  [x]oo   b       c       ^       a       c       a-a     a       b+b     c+bc    ^       a       c+bc    a
  x[o]o   c       c       a       a       c       b+b     b       c+bc    c+bc    a+b     a+b     c+bc    b+b
  xo[o]   c       c       b       a       c       c+c     c       c+c     c+c     b+bc    a+bc    c+c     c+c
  [o]o-   b       b       ^       a       b       a+a     a       b+ab    b+ab    a+a     a+a     b+ab    a+a
  o[o]-   b       b       a       a       b       b+b     b       b+b     b+b     a+ab    a+ab    b+b     b+b
  oo[-]   a       b       b       a       b       c       a       c       c       b+b     a+ab    b+b     c
  [o]x-   b       b       ^       a       b       a+a     a       b+a     b+a     a+a     a+a     b+a     a+a
  o[x]-   a       a       a       a       b       b-b     b       b       b       a+a     a+a     b       b
  ox[-]   a       a       b       a       b       c       a       c       c       b       a+a     b       c
  [x]x-   b       b       ^       a       b       a-a     a       b       b       ^       a       b       a
  x[x]-   ^       ^       a       a       b       b-b     b       b       b       a       a       b       b
  xx[-]   ^       ^       b       a       b       c       a       c       c       b       a       b       c
  [o]--   a       a       ^       a       a       a+a     a       a+a     a+a     a+a     a+a     a+a     a+a
  o[-]-   a       a       a       a       a       b       a       b       b       a+a     a+a     a+a     b
  o-[-]   a       a       a       a       a       c       a       c       c       a+a     a+a     a+a     c
  [x]--   ^       ^       ^       a       a       a-a     a       a       a       ^       a       a       a
  x[-]-   ^       ^       a       a       a       b       a       b       b       a       a       a       b
  x-[-]   ^       ^       a       a       a       c       a       c       c       a       a       a       c
  [-]oo   b       c       ^       b       c       a       b       b+b     c+bc    ^       b+b     c+bc    a
  -[o]o   c       c       ^       b       c       b+b     b       c+bc    c+bc    b+b     b+b     c+bc    b+b
  -o[o]   c       c       b       b       c       c+c     c       c+c     c+c     b+bc    b+bc    c+c     c+c
  [-]ox   b       b       ^       b       c       a       b       b+b     c+b     ^       b+b     c+b     a
  -[o]x   c       c       ^       b       c       b+b     b       c+b     c+b     b+b     b+b     c+b     b+b
  -o[x]   b       b       b       b       c       c-c     c       c       c       b+b     b+b     c       c
  [o]-o   c       c       ^       a       c       a+a     a       c+ac    c+ac    a+a     a+a     c+ac    a+a
  o[-]o   c       c       a       a       c       b       a       c+c     c+c     a+a     a+a     c+c     b
  o-[o]   c       c       a       a       c       c+c     c       c+c     c+c     a+ac    a+ac    c+c     c+c
  [x]-x   c       c       ^       a       c       a-a     a       c       c       ^       a       c       a
  x[-]x   c       c       a       a       c       b       a       c       c       a       a       c       b
  x-[x]   ^       ^       a       a       c       c-c     c       c       c       a       a       c       c
  [o]-x   c       c       ^       a       c       a+a     a       c+a     c+a     a+a     a+a     c+a     a+a
  o[-]x   c       c       a       a       c       b       a       c       c       a+a     a+a     c       b
  o-[x]   a       a       a       a       c       c-c     c       c       c       a+a     a+a     c       c
  [-]--   ^       ^       ^       a       a       a       ^       a       a       ^       a       a       a
  -[-]-   ^       ^       ^       b       b       b       ^       b       b       ^       b       b       b
  --[-]   ^       ^       ^       c       c       c       ^       c       c       ^       c       c       c
  [o]o!   b       c       ^       a       c       a+a     a       b+ab    c+ab    a+a     a+a     c+ab    a+a
  o[o]!   c       c       a       a       c       b+b     b       c+b     c+b     a+ab    a+ab    c+b     b+b
  oo[!]   c       c       b       a       c       c       c       c       c       b+b     a+ab    c       c
  [o]x!   b       c       ^       a       c       a+a     a       b+a     c+a     a+a     a+a     c+a     a+a
  o[x]!   c       c       a       a       c       b-b     b       c       c       a+a     a+a     c       b
  ox[!]   c       c       b       a       c       c       c       c       c       b       a+a     c       c
  [x]x!   b       c       ^       a       c       a-a     a       b       c       ^       a       c       a
  x[x]!   c       c       a       a       c       b-b     b       c       c       a       a       c       b
  xx[!]   c       c       b       a       c       c       c       c       c       b       a       c       c
  [x]     ^       ^       ^       a       a       a-a     a       a       a       ^       a       a       a
  [x]-    ^       ^       ^       a       a       a-a     a       a       a       ^       a       a       a
  -[x]-   ^       ^       ^       b       b       b-b     b       b       b       ^       b       b       b
`;

// One value at most: a choice takes the place of the one before, and Enter never takes anybody out.
const ONE = `
  list    ↓       ↓held   ↑       Home    End     Enter   ^↓
  [o]oo   b       c       ^       a       c       a+a     a
  o[o]o   c       c       a       a       c       b+b     b
  oo[o]   c       c       b       a       c       c+c     c
  [x]oo   b       c       ^       a       c       a       a
  o[x]o   c       c       a       a       c       b       b
  oo[x]   a       b       b       a       c       c       c
  o[o]x   c       c       a       a       c       b+b-c   b
  o[x]-   a       a       a       a       b       b       b
  oo[-]   a       b       b       a       b       c       a
  -[x]o   c       c       ^       b       c       b       b
  [-]xo   b       c       ^       b       c       a       b
  o[x]!   c       c       a       a       c       b       b
  ox[!]   c       c       b       a       c       c       c
  [x]-    ^       ^       ^       a       a       a       a
`;

const linesOf = (table: string) => table.split("\n").filter((line) => line.trim());
const line = (cells: readonly string[]) => `  ${cells.map((cell) => cell.padEnd(8)).join("")}`.trimEnd();

for (const [mode, table, name] of [
  ["several", SEVERAL, "for several values"],
  ["touch", SEVERAL, "for several values in a touch workspace"],
  ["one", ONE, "for one value"],
] as const)
  test(`what every key does right after a press, ${name}`, async () => {
    const [head, ...rows] = linesOf(table);
    const names = head!.trim().split(/\s+/).slice(1);
    const lists = rows.map((row) => row.trim().split(/\s+/)[0]!);
    const cells = await turnsOn(
      mode,
      // a single choice that is pressed again stays chosen, so there the page chooses
      lists.map((list) => ({ list, pressed: mode !== "one" })),
      names.map((each) => TURNS[each]!),
    );
    expect(lists.map((list, index) => line([list, ...cells[index]!]))).toEqual(rows);
  }, 60_000);

const every = (length: number, kinds: string): string[] =>
  length ? every(length - 1, kinds).flatMap((list) => [...kinds].map((kind) => list + kind)) : [""];
const focusOn = (list: string) => [...list].map((kind, at) => `${list.slice(0, at)}[${kind}]${list.slice(at + 1)}`);
const rowOf = (list: string) => "abcdefghijklmnop"[list.indexOf("[")]!;

// The rules behind the table, on every list of three rows.
test("no key goes to a row that nobody can choose or chooses it, and the arrow down with Enter does not take out the row just pressed", async () => {
  const starts = every(3, "ox-!")
    .flatMap(focusOn)
    .map((list) => ({ list, pressed: true }));
  const moves = ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"];
  const ranges = moves.map((key) => `Shift+${key}`);
  const goOn = ["", "Control+", "Meta+"].flatMap((held) => [`${held}ArrowDown Enter`, `${held}ArrowDown${HELD} Enter`]);
  const turns = [...moves, ...ranges, ...goOn, "search ArrowDown"];
  const cells = await turnsOn("several", starts, turns);
  const wrong: string[] = [];
  for (const [index, { list }] of starts.entries()) {
    const from = rowOf(list);
    const kinds = list.replace(/[[\]]/g, "");
    const away = [..."abc"].filter((_, at) => kinds[at] === "-");
    for (const [at, turn] of turns.entries()) {
      const cell = cells[index]![at]!;
      const [, place, came, went] = /^(.)(?:\+(\w+))?(?:-(\w+))?$/.exec(cell) ?? [];
      const unreachable = away.includes(place!) && place !== from;
      const chosen = away.some((name) => came?.includes(name));
      const lost = went !== undefined && (!goOn.includes(turn) || went.includes(from));
      const moved = moves.includes(turn) && cell !== place;
      if (!"abc^".includes(place ?? "?") || unreachable || chosen || lost || moved) wrong.push(`${list} ${turn}: ${cell}`);
    }
  }
  expect(wrong).toEqual([]);
}, 60_000);

test("Ctrl and Cmd change no key, Alt has none but the way back to the search, and Page Up, Page Down and Space act as Home, End and Enter", async () => {
  const starts = ["ooo", "oox", "ox-", "-xo", "x-o", "xx!"].flatMap(focusOn).flatMap((list) => [
    { list, pressed: true },
    { list, pressed: false },
  ]);
  const pairs = ["", HELD].flatMap((held) => [
    ...["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp", "Enter", "Space"].flatMap((key) => [
      [`Control+${key}${held}`, `${key}${held}`],
      [`Meta+${key}${held}`, `${key}${held}`],
    ]),
    ...["", "Shift+"].flatMap((shift) => [
      [`${shift}PageDown${held}`, `${shift}End${held}`],
      [`${shift}PageUp${held}`, `${shift}Home${held}`],
      [`${shift}Space${held}`, `${shift}Enter${held}`],
    ]),
  ]) as [string, string][];
  const alts = ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp", "Enter", "Space"].map((key) => `Alt+${key}`);
  const turns = [...new Set([...pairs.flat(), ...alts])];
  const cells = await turnsOn("several", starts, turns);
  const wrong: string[] = [];
  for (const [index, { list, pressed }] of starts.entries()) {
    const cell = (turn: string) => cells[index]![turns.indexOf(turn)]!;
    for (const [turn, same] of pairs) if (cell(turn) !== cell(same)) wrong.push(`${list} ${pressed} ${turn}: ${cell(turn)}, ${cell(same)}`);
    for (const turn of alts) {
      const back = turn === "Alt+ArrowUp" && cell("ArrowUp") === "^";
      if (cell(turn) !== (back ? "^" : rowOf(list))) wrong.push(`${list} ${pressed} ${turn}: ${cell(turn)}`);
    }
  }
  expect(wrong).toEqual([]);
}, 60_000);

test("Page Up and Page Down go ten rows on, and count none that nobody can choose", async () => {
  // a to n, without f and n
  const starts = ["[x]oooo-ooooooo-", "oooo[x]-ooooooo-", "ooooo-oooooo[x]-"].map((list) => ({ list, pressed: true }));
  expect(await turnsOn("several", starts, ["PageDown", "PageUp", "End", "Home", "PageDown Enter"])).toEqual([
    ["l", "a", "m", "a", "l+l"],
    ["m", "a", "m", "a", "m+m"],
    ["m", "b", "m", "a", "m-m"],
  ]);
}, 60_000);

// A range starts at the row that was chosen last. Where the arrow down starts over, it starts there.
// On a chosen first row the arrow up leaves the list, and nobody is chosen on the way out.
test("a range after other keys holds the rows between its ends and nobody else", async () => {
  const turns = [
    "ArrowDown Shift+ArrowDown",
    "ArrowDown Shift+Enter",
    "Home Shift+ArrowUp",
    "ArrowUp ArrowUp Shift+ArrowDown",
    "Shift+ArrowUp Shift+ArrowUp Shift+ArrowDown",
  ];
  const starts = ["ooo[x]", "oo[x]-", "xoo[x]"].map((list) => ({ list, pressed: true }));
  expect(await turnsOn("several", starts, turns)).toEqual([
    ["b+ab", "a+a", "a+abc", "c+c", "c+c"],
    ["b+ab", "a+a", "a+ab", "b+b", "b+b"],
    ["c+bc", "b+b", "^", "c+c", "c+c"],
  ]);
}, 60_000);

// Nobody is chosen: the row pressed last was taken out again, and the next press meets a row that nobody can choose.
test("a range starts where the arrow down started over, also while nobody is chosen", async () => {
  const turns = ["press:f ArrowDown Shift+ArrowDown", "press:f ArrowDown Shift+End", "press:f Control+ArrowDown Shift+Enter"];
  const starts = ["ooo[o]o-", "xoo[o]o-"].map((list) => ({ list, pressed: true }));
  expect(await turnsOn("several", starts, turns)).toEqual([
    ["b+ab", "e+abcde", "a+a"],
    ["c+bc", "e+bcde", "b+b"],
  ]);
  expect(await turnsOn("several", [{ list: "ooo[-]", pressed: true }], ["ArrowDown Shift+ArrowDown"])).toEqual([["b+ab"]]);
}, 60_000);
