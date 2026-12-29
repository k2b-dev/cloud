import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import {
  clickBefore,
  editorLines,
  FIELD,
  MOMENTS,
  markdownOf,
  NOTICE,
  note,
  noteText,
  openHeld,
  paste,
  pointAt,
  WRITABLE,
} from "./early-typing.fixture";
import { collectErrors, serverState, settle, snapshot, startNoteServer } from "./note-preview.browser-fixture";
import { chance, EVERYTHING, fenced, JANUARY, MAY, NEIGHBOURS, secondPerson, wrongPlace } from "./second-person.fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type Spot = (page: Page) => Promise<{ x: number; y: number }>;
/** So far beside and below a letter. */
const near =
  (before: string, after: string, right = 0, down = 0): Spot =>
  async (page) => {
    const { x, y } = await pointAt(page, before, after);
    return { x: x + right, y: y + down };
  };
/** Beside the line with a word, close to the edge of the note's surface. */
const margin =
  (side: "left" | "right", before: string, after: string): Spot =>
  async (page) => {
    const { y } = await pointAt(page, before, after);
    const box = (await page.locator(".cm-scroller, .notebook-note-preview__scroller").first().boundingBox())!;
    return { x: side === "left" ? box.x + 5 : box.x + box.width - 14, y };
  };
const white: Spot = async (page) => ({ x: page.viewportSize()!.width / 2, y: 850 });
const FINISHED_EDITOR = "the finished editor";
const EVERY_STATE: readonly string[] = [...MOMENTS, FINISHED_EDITOR];
const WEBKIT = process.env.TEST_BROWSER === "webkit";
/** What a note says after a person did something in it, in each of the three states and in a wide and a narrow window. */
const inEveryState = async (given: string, act: (page: Page) => Promise<void>, states = EVERY_STATE) => {
  serverState.given = given;
  serverState.snapshot = snapshot(given);
  const said: Record<string, string> = {};
  for (const width of [1440, 390])
    await Promise.all(
      states.map(async (state) => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const errors = collectErrors(page);
        try {
          const { takeOver, read } = await openHeld(page, "given&parity");
          const ready = async () => {
            read();
            await page.locator(WRITABLE).waitFor();
            await settle(page);
          };
          if (state !== MOMENTS[0]) await takeOver();
          if (state === FINISHED_EDITOR) await ready();
          await settle(page);
          await act(page);
          if (state === MOMENTS[0]) await takeOver();
          await ready();
          expect(errors).toEqual([]);
          said[`${state}, ${width} px`] = await markdownOf(page);
        } finally {
          await page.close();
        }
      }),
    );
  return said;
};
const clickOn = async (page: Page, spot: Spot) => {
  const { x, y } = await spot(page);
  await page.mouse.click(x, y);
  await settle(page);
};
/** Where a person clicks, the line there, and the same line with the letters typed after the click. */
const SPOTS: [spot: Spot, line: string, typed: string][] = [
  [margin("right", "Ein", "kauf"), "# Einkauf", "# EinkaufNEU"],
  [near("Milch ", "und"), "\nMilch und Brot.\n", "\nMilch NEUund Brot.\n"],
  [near("Zwei Äpfel", ".", 40), "\nZwei Äpfel.\n", "\nZwei Äpfel.NEU\n"],
  [margin("left", "Links ", "davon"), "\nLinks davon.\n", "\nNEULinks davon.\n"],
  [margin("right", "Rechts ", "davon"), "\nRechts davon.\n", "\nRechts davon.NEU\n"],
  [near("Oben ", "eins", 0, 26), "\nOben eins.\n", "\nOben eins.\nNEU"],
  [margin("right", "Bezahl", "t"), "- [ ] Bezahlt\n", "- [ ] BezahltNEU\n"],
  [near("Erster ", "Punkt"), "- Erster Punkt\n", "- Erster NEUPunkt\n"],
  [margin("right", "Zweiter ", "Punkt"), "- Zweiter Punkt\n", "- Zweiter PunktNEU\n"],
  [near("Dübe", "l", 12), "| Dübel |", "| DübelNEU |"],
  [near("En", "de."), "\nEnde.", "\nEnNEUde."],
];
const EVERY_LINE = [
  "# Einkauf",
  ...["Milch und Brot.", "Zwei Äpfel.", "Links davon.", "Rechts davon.", "Oben eins.", "Unten zwei."],
  "- [ ] Bezahlt\n- Erster Punkt\n- Zweiter Punkt",
  "| Artikel | Lager |\n| --- | --- |\n| Dübel | 7 |",
  "Ende.",
].join("\n\n");
test("a click goes to the same letter in every state of the page, beside the text as well", async () => {
  const said = await inEveryState(
    EVERY_LINE,
    async (page) => {
      for (const [spot] of SPOTS) {
        await clickOn(page, spot);
        await page.keyboard.type("NEU");
      }
    },
    // In WebKit the finished editor takes no letters after a click in the left margin of a wide window.
    WEBKIT ? MOMENTS : EVERY_STATE,
  );
  const expected = SPOTS.reduce((text, [, line, typed]) => text.replace(line, typed), EVERY_LINE);
  for (const [state, text] of Object.entries(said)) expect(text, state).toBe(expected);
}, 60_000);

/** A note of a few lines, with much white area below it. */
const SHORT = "# Einkauf\n\nMilch und Brot.\n\n- [ ] Bezahlt\n\n## Später\n\nEnde.";
const behindBread = near("Milch und Brot", ".", 60);
const FIRST_CLICKS: [where: string, given: string, spot: Spot, expected: string, between?: string, states?: readonly string[]][] = [
  ["the white area below a short note", SHORT, white, `${SHORT} Hallo du`],
  ["an empty note", "", white, " Hallo du"],
  // The finished editor writes in front of the notice, whose source it shows by then.
  ["the white area below a notice", `${SHORT}\n\n${NOTICE}`, white, `${SHORT}\n\n${NOTICE}\n\n Hallo du`, undefined, MOMENTS],
  [
    "a line, and a task is ticked in between",
    SHORT,
    behindBread,
    SHORT.replace("Brot.", "Brot. Hallo du").replace("[ ]", "[x]"),
    'input[type="checkbox"]',
  ],
  ["a line, and a section is folded in between", SHORT, behindBread, SHORT.replace("Brot.", "Brot. Hallo du"), ".note-section-arrow"],
];
for (const [where, given, spot, expected, between, states] of FIRST_CLICKS)
  test(`the letters after a click are there in every state of the page: ${where}`, async () => {
    const said = await inEveryState(
      given,
      async (page) => {
        await clickOn(page, spot);
        await page.keyboard.type(" Hallo");
        if (between) await page.locator(between).last().click();
        await page.keyboard.type(" du");
      },
      states,
    );
    for (const [state, text] of Object.entries(said)) expect(text, state).toBe(expected);
  }, 60_000);

/** What can be pressed in a note, and where the letters typed after it go. */
const LEADS = [
  ["go to the heading after a press on an entry of the contents", "a[href^='#']", "AAA ", "BBB "],
  ["go on in the line after a press on the icon behind a web link", ".cm-link-icon", "AAA BBB ", ""],
] as const;
for (const [what, selector, inLine, atHeading] of LEADS)
  test(`the letters ${what}`, async () => {
    const line = "Siehe [Plan](https://example.test/plan) dazu.";
    const given = note(":::toc\n:::", line, "## Teil");
    const act = async (page: Page) => {
      await page.evaluate(() => {
        window.open = () => null;
      });
      await clickBefore(page, "Eingang der ", "Ware");
      await page.keyboard.type("AAA ");
      await page.locator(`:is(.cm-content, #notebook-note-preview) :is(${selector})`).first().click();
      await settle(page);
      await page.keyboard.type("BBB ");
    };
    // The first entry leads to the title.
    const expected = atHeading + given.replace("der Ware", `der ${inLine}Ware`);
    for (const [state, text] of Object.entries(await inEveryState(given, act, MOMENTS))) expect(text, state).toBe(expected);
  }, 30_000);

test("a double click beside the last line loses no letter, although nothing stands below the note", async () => {
  const given = "# Kopf\n\nMitte.\n\nLetzte Zeile.";
  const act = async (page: Page) => {
    const { x, y } = await pointAt(page, "Letzte Zeile", ".");
    await page.mouse.dblclick(x + 60, y);
    await page.keyboard.type("NEU");
  };
  // The editor selects the full stop there, and the browser no letter at all.
  for (const [state, text] of Object.entries(await inEveryState(given, act, MOMENTS)))
    expect(text, state).toBe(`${state.startsWith(MOMENTS[0]) ? given : given.slice(0, -1)}NEU`);
}, 30_000);

/** One of every kind of block. The last line is for the clicks between two points. */
const EVERY_BLOCK = [
  "# Kopf der Seite",
  "Erste Zeile hier.\nZweite Zeile direkt darunter.",
  "Ein Absatz mit **fettem** Text und [einem Plan](https://example.test/plan) darin.",
  "> Ein Zitat steht hier.\n> Und noch eins.",
  "- Punkt eins\n- Punkt zwei\n    - Innen drei",
  "1. Nummer eins\n2. Nummer zwei",
  "- [ ] Offene Arbeit",
  "| Artikel | Lager |\n| --- | --- |\n| Birne | 7 |\n| Mutter | 12 |",
  "Unter der Tabelle.",
  "## Zweiter Teil",
  "```\neins\n\ndrei\n```",
  ":::info\nIm Kasten steht etwas.\n:::",
  "$$\na + b\n$$",
  ":::data\nbudget: 5000\n:::",
  "---",
  "Nach dem Strich.",
  "Letzter Absatz.",
].join("\n\n");
/** The distance between two rows of points, and in how many of the six columns each row has one. Smaller steps find more. */
const GRID = { step: 45, columns: 1 };
/**
 * Points over the whole surface, and the first and the last pixel of some lines. Left out is only what the page itself
 * calls pressable: a press there leads somewhere else or changes something. The lowest come first, because letters in
 * the sign of a code block change what stands below it.
 */
const gridOf = (page: Page) =>
  page.evaluate(({ step, columns }) => {
    const surface = document.querySelector(".notebook-note-preview__scroller")!.getBoundingClientRect();
    const rows = [...document.querySelectorAll("#notebook-note-preview [data-line]")];
    const text = rows[0]!.getBoundingClientRect();
    const across = [
      surface.left + 5,
      text.left + 4,
      text.left + 60,
      text.left + text.width * 0.4,
      text.left + text.width * 0.8,
      surface.right - 14,
    ];
    const at: [number, number][] = [];
    // The last line stays free for the clicks between two points.
    const end = rows.at(-1)!.getBoundingClientRect().top - 4;
    for (let y = surface.top + 3, row = 0; y < end; y += step, row++)
      for (let column = 0; column < columns; column++) at.push([across[(row + column) % across.length]!, y]);
    for (const line of rows.filter((row) => /Zweite Zeile|noch eins|Punkt zwei|Zweiter Teil/.test(row.textContent!))) {
      const { top, bottom } = line.getBoundingClientRect();
      for (const x of [across[2]!, across[4]!]) at.push([x, Math.ceil(top)], [x, Math.ceil(bottom) - 1]);
    }
    at.push([surface.left + surface.width / 2, innerHeight - 20]);
    return at
      .sort(([, one], [, other]) => other - one)
      .flatMap(([x, y]) => {
        const element = document.elementFromPoint(x, y);
        if (!element || element.closest(window.notebookEarlyInput!.pressable)) return [];
        const row = element.closest("[data-line]");
        return [{ x, y, block: !!row && !row.matches(".notebook-note-preview__line") && !element.closest("td, th") }];
      });
  }, GRID);
/** What the point with this number types. */
const mark = (index: number) => `Q${String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26))}`;
/** Where letters stand: in which cell of a table, or behind how many signs of the note, and whether alone in their line. */
const placeIn = (text: string, letters: string) => {
  const others = (part: string) => part.replaceAll(/Q[a-z]{2}/g, "");
  const at = text.indexOf(letters);
  if (at < 0) return "nowhere";
  const line = text.slice(text.lastIndexOf("\n", at) + 1).split("\n")[0]!;
  if (line.startsWith("Letzter ")) return line.split(letters)[0]!.includes(".") ? "the end" : "where the caret was";
  const signs = (part: string) => others(part).replaceAll(/\s|-{3,}/g, "").length;
  // The finished editor puts the caret at the end of a cell, wherever the click on its text was.
  if (line.startsWith("|")) return `${signs(text.slice(0, text.lastIndexOf("\n", at)))}, cell ${line.split(letters)[0]!.split("|").length}`;
  return `${signs(text.slice(0, at))}${others(line).trim() ? "" : ", alone"}`;
};
/** What every row of the note shows, and where. Waits until that is as expected. */
const rowsOf = async (page: Page, expected = "") => {
  const rows = await page.waitForFunction((expected) => {
    const rows = document.querySelectorAll(".cm-content > *, #notebook-note-preview [data-line]");
    const now = [...rows].map((row) => `${Math.round(row.getBoundingClientRect().top)} ${row.textContent}`).join("\n");
    return (!expected || now === expected) && now;
  }, expected);
  return `${await rows.jsonValue()}`;
};
for (const selected of [false, true])
  for (const width of [1440, 390])
    test(`a click anywhere on the note goes to the same letter in every state of the page: ${width} px${selected ? ", with a word selected before" : ""}`, async () => {
      serverState.given = EVERY_BLOCK;
      serverState.snapshot = snapshot(EVERY_BLOCK);
      const open = async (state: string) => {
        const page = await browser.newPage({ viewport: { width, height: 2400 } });
        try {
          const { takeOver, read } = await openHeld(page, "given&parity");
          // settled: openHeld has waited for the fonts and the first frames, and the page's code that could move the view is still held.
          const points = await gridOf(page);
          if (state !== MOMENTS[0]) await takeOver();
          if (state === FINISHED_EDITOR) {
            read();
            await page.locator(WRITABLE).waitFor();
          }
          await settle(page);
          let drawn = "";
          // The clicked block may show its source: the next point counts from the page at rest.
          const rest = async () => {
            const { x, y } = await pointAt(page, "Letzter ", "Absatz");
            await page.mouse.click(x, y);
            await rowsOf(page, drawn);
            if (selected) await page.mouse.dblclick(x + 4, y);
          };
          await rest();
          await settle(page);
          drawn = await rowsOf(page);
          const places: string[] = [];
          for (const [index, { x, y }] of points.entries()) {
            await page.mouse.click(x, y);
            await settle(page);
            await page.keyboard.type(mark(index));
            if (state === FINISHED_EDITOR) {
              // A cell hands its letters on a little later. Where no letter arrives, the wait ends.
              for (let tries = 0; tries < 25 && !(await noteText(page)).includes(mark(index)); tries++) await page.waitForTimeout(20);
              places.push(placeIn(await noteText(page), mark(index)));
              await noteText(page, EVERY_BLOCK);
              await settle(page);
            }
            await rest();
          }
          if (state === FINISHED_EDITOR) return { points, places };
          if (state === MOMENTS[0]) await takeOver();
          read();
          await page.locator(WRITABLE).waitFor();
          await page.locator(FIELD).waitFor({ state: "detached" });
          const now = await noteText(page);
          return { points, places: points.map((_, index) => placeIn(now, mark(index))), now };
        } finally {
          await page.close();
        }
      };
      const [early, waiting, finished] = await Promise.all(EVERY_STATE.map(open));
      const differ = early!.points.flatMap(({ x, y, block }, index) => {
        const [one, two, three] = [early!, waiting!, finished!].map(({ places }) => places[index]!);
        // The finished editor opens the source of a drawn block, leaves a table for a click beside the text field of a cell,
        // and in some places moves no caret. The letters are kept there. Where it keeps a selection, too, such as beside
        // the sign of a list, the early view ends it.
        const unmoved = ["nowhere", "where the caret was"].includes(three!);
        const same = one === two || (unmoved && two === three);
        const kept =
          same &&
          one !== "nowhere" &&
          two !== "nowhere" &&
          (block ? one!.endsWith(", alone") : unmoved || (one!.includes("cell") && !three!.includes("cell")));
        return kept || (one === two && one === three)
          ? []
          : [`${Math.round(x)},${Math.round(y * 10) / 10}${block ? " block" : ""}: ${one} | ${two} | ${three}`];
      });
      expect(early!.points.length).toBeGreaterThan(30);
      expect(differ).toEqual([]);
    }, 150_000);

/** A line of each kind, before and behind the pressed place, and what another person writes above it. */
const HELD_LINES = [
  ["a line", "Unten gute ", "neue Plan hier.", "Ganz neu.\n\n"],
  ["a heading", "## Zweiter guter ", "neuer Teil hier", "## Ganz neu\n\n"],
  ["a list entry", "- Punkt guter ", "zwei hier", "- Ganz neu\n"],
  ["a task", "- [ ] Offene gute ", "Arbeit hier", "- [ ] Ganz neu\n"],
  ["a table cell", "| Grosse gute ", "Mutter hier | 7 |", "| Ganz neu | 3 |\n"],
  ["an empty line", "Oben leer.\n", "\nUnten leer.", "Ganz neu.\n\n"],
] as const;
const HELD_NOTE = note(
  "Unten gute neue Plan hier.",
  NOTICE,
  "## Zweiter guter neuer Teil hier",
  "- Punkt eins\n- Punkt guter zwei hier",
  "Dazwischen.",
  "- [ ] Erste Arbeit\n- [ ] Offene gute Arbeit hier",
  "| Artikel | Lager |\n| --- | --- |\n| Schraube | 12 |\n| Grosse gute Mutter hier | 7 |",
  "Oben leer.\n\nUnten leer.",
);
type Held = { what: string; spot: Spot; saved: string; expected: string; drag?: Spot };
const HELD: Held[] = [
  ...HELD_LINES.flatMap(([kind, before, after, above]): Held[] => {
    const line = before + after;
    const empty = kind === "an empty line";
    const [first, last] = [before, after].map((part) => part.replace(/^(#+|-( \[ \])?|\|) | \| 7 \|$/g, "")) as [string, string];
    const spot = empty ? near("Oben ", "leer", 0, 26) : near(first, last);
    // In a changed note the click does not count, and the letters go nowhere.
    const more = HELD_NOTE.replace(line, above + line);
    return [
      { what: `${kind}, and nothing changes`, spot, saved: HELD_NOTE, expected: HELD_NOTE.replace(line, `${before}Hallo${after}`) },
      { what: `${kind}, and there is more above`, spot, saved: more, expected: more },
    ];
  }),
  {
    what: "a selected word, and there is more before it",
    spot: near("Unten gute ", "neue"),
    drag: near("neue ", "Plan"),
    saved: HELD_NOTE.replace("Unten gute", "Unten ganz gute"),
    expected: HELD_NOTE.replace("Unten gute", "Unten ganz gute"),
  },
];
/** When the button comes up: after the editor is ready, or in one of the two moments before. */
const RELEASES = ["the button still down", ...MOMENTS] as const;
type Release = (typeof RELEASES)[number] | "outside the window";
const focused = (page: Page) => page.evaluate(() => document.activeElement?.tagName);
/**
 * Presses, lets another person's change arrive and looks at the page then. `letters` are typed and `next` runs before the
 * editor is ready.
 */
const during = async <T>(
  { spot, saved, drag }: Pick<Held, "spot" | "saved" | "drag">,
  {
    width = 1440,
    height = 1200,
    release = RELEASES[0] as Release,
    letters = "",
    gone = false,
    twice = false,
    next = undefined as ((page: Page) => Promise<void>) | undefined,
  },
  look: (page: Page) => Promise<T>,
) => {
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    await page.routeWebSocket(/\/ws/, () => {});
    const document = { generation: "0", mode: "current", historyIncomplete: false, locked: false };
    const { takeOver, read } = await openHeld(page, "given&parity", (route) =>
      route.fulfill({ json: { ...document, durable: { state: snapshot(saved), cursor: null } } }),
    );
    if (release !== MOMENTS[0]) await takeOver();
    await settle(page);
    const from = await spot(page);
    const to = await drag?.(page);
    await page.mouse.move(from.x, from.y);
    if (twice) await page.mouse.click(from.x, from.y);
    await page.mouse.down({ clickCount: twice ? 2 : 1 });
    if (to) await page.mouse.move(to.x, to.y, { steps: 4 });
    if (release === MOMENTS[0] || release === MOMENTS[1]) await page.mouse.up({ clickCount: twice ? 2 : 1 });
    if (letters) await page.keyboard.type(letters);
    await next?.(page);
    if (release === MOMENTS[0]) await takeOver();
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    if (release === RELEASES[0]) {
      if (gone) expect(await focused(page)).toBe("BODY");
      // A hand is never quite still.
      const last = to ?? from;
      await page.mouse.move(last.x + 2, last.y);
      await page.mouse.up();
      await settle(page);
    }
    return await look(page);
  } finally {
    await page.close();
  }
};
const holds = ({ what, ...held }: Held, width: number) =>
  during(held, { width }, async (page) => {
    // The click alone changes nothing, also where a line is gone.
    expect(await noteText(page), what).toBe(held.saved);
    await page.keyboard.type("Hallo");
    await settle(page);
    return await noteText(page);
  });
/** Four at a time. */
const each = async <T>(cases: readonly T[], run: (one: T) => Promise<void>) => {
  const waiting = [...cases];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) await run(next);
    }),
  );
};
/** The click did not count: no key and no paste changes the note, and the person has to click again. */
const nowhere = async (page: Page, saved: string, what: string) => {
  expect(await focused(page), what).toBe("BODY");
  // Without a caret no line shows its signs, as when the note was opened.
  expect((await editorLines(page))[0], what).toBe("Kopf");
  await page.keyboard.type("Hallo");
  await paste(page, "Kopie");
  await settle(page);
  expect(await noteText(page), what).toBe(saved);
  expect(await focused(page), what).toBe("BODY");
};
for (const width of [1440, 390])
  test(`the letters go where the button went down, although another person's change arrives before it is up: ${width} px`, async () => {
    serverState.given = HELD_NOTE;
    const cases = width === 1440 ? HELD : HELD.filter(({ what }) => what.endsWith("more above"));
    const said: Record<string, string> = {};
    await each(cases, async (held) => {
      said[held.what] = await holds(held, width);
    });
    for (const { what, expected } of cases) expect(said[what], what).toBe(expected);
  }, 90_000);

for (const [kind, head, before, after] of [
  ["list entry", "", "- ", ""],
  ["table row", "| Posten | Betrag |\n| --- | --- |\n", "| ", " | 800 |"],
] as const)
  test(`a click does not count if its ${kind} is deleted before anything is typed, and nothing goes into the next one`, async () => {
    const lines = (...texts: string[]) => note(head + texts.map((text) => before + text + after).join("\n"));
    // The pressed line, and the one that stays.
    for (const [pressed, left, given] of [
      ["Miete Februar", "Miete Januar", lines("Miete Januar 2026", "Miete Februar 2026")],
      ["Miete Januar", "Miete Februar", lines("Miete Januar 2026", "Miete Februar 2026")],
      ["Miete Januar", "Kleine Zange", lines("Miete Januar 2026", "Kleine Zange 2026")],
    ] as const) {
      serverState.given = given;
      const saved = lines(`${left} 2026`);
      await each(RELEASES, (release) =>
        during({ spot: near(`${pressed} `, "2026"), saved }, { release, gone: true }, async (page) => {
          const what = `${pressed}, and ${left} stays: ${release}`;
          await nowhere(page, saved, what);
          // The finished editor puts the caret at the end of a cell.
          await clickBefore(page, `${left} `, "2026");
          await page.keyboard.type("da");
          await settle(page);
          expect(await noteText(page), what).toBe(saved.replace(`${left} 2026`, head ? `${left} 2026da` : `${left} da2026`));
        }),
      );
    }
  }, 90_000);

/** The button still down, and the two moments before the editor is ready, there also with letters typed at once. */
const EVERY_MOMENT = [...RELEASES.map((release) => ({ release, letters: "" })), ...MOMENTS.map((release) => ({ release, letters: "QQ" }))];
test("in a note that somebody changed, letters get a paragraph of their own, and a click alone does not count", async () => {
  // One in a table and one in a list. The others run without a browser, in `early-typing.behavior.test.ts`.
  // The page of each case reads its own note.
  for (const { what, given, saved: after, apart } of NEIGHBOURS.filter(({ inBrowser }) => inBrowser)) {
    serverState.given = note(given);
    const saved = note(after);
    await each(EVERY_MOMENT, ({ release, letters }) =>
      during({ spot: near("Miete Halle Januar ", "2026"), saved }, { release, letters }, async (page) => {
        const where = `${what}: ${release}${letters && ", with letters"}`;
        if (!letters) return nowhere(page, saved, where);
        await settle(page);
        expect(await noteText(page), where).toBe(apart ? note(apart) : note(after, "QQ"));
        // One step takes back the paragraph, too, and nothing of the other person.
        await page.keyboard.press("ControlOrMeta+z");
        await settle(page);
        expect(await noteText(page), `${where}, after Undo`).toBe(saved);
      }),
    );
  }
}, 150_000);

test("selected lines are replaced only in a note that nobody changed", async () => {
  const list = (...lines: string[]) => note(lines.map((line) => `- ${line}`).join("\n"));
  serverState.given = list(JANUARY, MAY, "Strom");
  const selected = { spot: near("Miete Halle ", "Januar"), drag: near("Miete Halle ", "Mai") };
  /** Without letters, a selection that does not count is gone, and nothing is written. */
  const cases: [what: string, saved: string, typed: string, counts?: boolean][] = [
    ["nothing changes", serverState.given, list("Miete Halle QQMai 2026", "Strom"), true],
    ["there is a new one below them", list(JANUARY, MAY, "Strom", "Neu"), list(JANUARY, MAY, "Strom", "Neu\n\nQQ")],
  ];
  const all = cases.flatMap(([what, saved, typed, counts]) => EVERY_MOMENT.map((moment) => ({ what, saved, typed, counts, ...moment })));
  await each(all, ({ what, saved, typed, counts, release, letters }) =>
    during({ ...selected, saved }, { release, letters }, async (page) => {
      const where = `${what}: ${release}${letters && ", with letters"}`;
      if (!counts && !letters) return nowhere(page, saved, where);
      if (!letters) await page.keyboard.type("QQ");
      await settle(page);
      expect(await noteText(page), where).toBe(typed);
      await page.keyboard.press("ControlOrMeta+z");
      await settle(page);
      expect(await noteText(page), `${where}, after Undo`).toBe(saved);
    }),
  );
}, 150_000);

const PLAN = note("Mitte Plan hier.");
/** What another person did with the note before it arrives. */
const CHANGES = {
  unchanged: PLAN,
  "with a new line above": PLAN.replace("Mitte", "Ganz neu.\n\nMitte"),
  "with more in the pressed line": PLAN.replace("Plan hier.", "Plan hier und dort."),
};
/** A field beside the note, at its right edge in the line with "Plan". */
const OUTSIDE = "#outside";
const addOutside = async (page: Page) => {
  const { y } = await pointAt(page, "Mitte ", "Plan");
  await page.evaluate((y) => {
    const field = document.createElement("input");
    field.id = "outside";
    field.style.cssText = `position:fixed;right:0;top:${y - 12}px;z-index:9999;width:80px;height:24px`;
    document.body.append(field);
  }, y);
};
const inOutside: Spot = async (page) => {
  const { x, y, width, height } = (await page.locator(OUTSIDE).boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};
/** The page hears nothing of the next release. */
const loseRelease = (page: Page) =>
  page.evaluate(() => {
    for (const type of ["pointerup", "mouseup", "click"])
      window.addEventListener(type, (event) => event.stopImmediatePropagation(), { capture: true, once: true });
  });
type Way = Pick<Held, "spot" | "drag"> & { twice?: boolean; lost?: boolean; typed: string };
/** How a press can end, and the line once "NEU" is typed after it in an unchanged note. */
const WAYS = {
  "a click": { spot: near("Mitte ", "Plan"), typed: "Mitte NEUPlan hier." },
  "a double click": { spot: near("Mitte P", "lan"), twice: true, typed: "Mitte NEU hier." },
  "a drag": { spot: near("Mitte ", "Plan"), drag: near("Plan", " hier"), typed: "Mitte NEU hier." },
  "a drag that ends beside the note": { spot: near("Mitte ", "Plan"), drag: inOutside, typed: "Mitte NEU" },
  "a release outside the window": { spot: near("Mitte ", "Plan"), lost: true, typed: "Mitte NEUPlan hier." },
} satisfies Record<string, Way>;
/** What the person does next, and whether that is a press of its own. */
const NEXT: Record<string, { press?: "line" | "field"; act: (page: Page) => Promise<void> }> = {
  "a click into another line": {
    press: "line",
    act: async (page) => {
      await clickBefore(page, "Letzte ", "Zeile");
      await page.keyboard.type("NEU");
    },
  },
  "a click into a field outside": {
    press: "field",
    act: async (page) => {
      await page.click(OUTSIDE);
      await page.keyboard.type("NEU");
    },
  },
  "a key": { act: (page) => page.keyboard.type("NEU") },
  "a paste": { act: (page) => paste(page, "NEU") },
};
type Ended = { way: keyof typeof WAYS; next: keyof typeof NEXT; saved: keyof typeof CHANGES; over?: boolean; early?: boolean };
const [SAME, ABOVE, WITHIN] = ["unchanged", "with a new line above", "with more in the pressed line"] as const;
const ENDED: Ended[] = [
  ...Object.keys(WAYS).flatMap((way) =>
    Object.keys(NEXT).flatMap((next) => [SAME, ABOVE].map((saved) => ({ way: way as Ended["way"], next, saved }))),
  ),
  ...(["a double click", "a drag"] as const).flatMap((way, index) =>
    ["a click into another line", "a click into a field outside"].flatMap((next): Ended[] => [
      { way, next, saved: WITHIN },
      // Typed over the selected text first, or the next press comes before the note does.
      { way, next, saved: SAME, over: true },
      { way, next, saved: ABOVE, over: true },
      { way, next, saved: index ? ABOVE : SAME, early: true },
    ]),
  ),
];
test("a press ends with its button, and nothing goes back to its place", async () => {
  serverState.given = PLAN;
  await each(ENDED, async ({ way, next, saved: state, over = false, early = false }) => {
    const { typed, lost = false, twice = false, spot, drag }: Way = WAYS[way];
    const { press, act } = NEXT[next]!;
    const saved = CHANGES[state];
    const changed = state !== SAME;
    const what = `${way}${over ? ", typed over" : ""}, then ${next}, ${state}${early ? ", before the note arrives" : ""}`;
    const from: Spot = async (page) => {
      await addOutside(page);
      return spot(page);
    };
    const between = async (page: Page) => {
      if (lost) {
        await loseRelease(page);
        await page.mouse.up();
      }
      if (early) await act(page);
    };
    const options = { release: lost ? ("outside the window" as const) : MOMENTS[1], letters: over ? "ERS" : "", twice, next: between };
    await during({ spot: from, drag, saved }, options, async (page) => {
      if (!early) await act(page);
      await settle(page);
      // In a changed note the first press counts for nothing, and what was typed for it has its own paragraph.
      const first = !over ? saved : changed ? saved.replace("Plan hier.", "Plan hier.\n\nERS") : saved.replace("Plan", "ERS");
      const apart = early && changed;
      const line = apart ? first.concat("\n\nNEU") : first.replace("Letzte Zeile", "Letzte NEUZeile");
      const expected = press === "line" ? line : press || changed ? first : first.replace("Mitte Plan hier.", typed);
      expect(await noteText(page), what).toBe(expected);
      expect(await page.inputValue(OUTSIDE), what).toBe(press === "field" ? "NEU" : "");
      const focus = await page.evaluate((outside) => {
        const { activeElement } = document;
        return activeElement?.closest(".cm-content") ? "the note" : activeElement?.matches(outside) ? "the field" : activeElement?.tagName;
      }, OUTSIDE);
      expect(focus, what).toBe(press === "field" ? "the field" : press || !changed ? "the note" : "BODY");
    });
  });
}, 200_000);

test("letters typed in a line while the button is still down go where it went down, or replace the selected word", async () => {
  serverState.given = PLAN;
  serverState.snapshot = snapshot(PLAN);
  await each(
    EVERY_STATE.flatMap((state) => [1, 2].map((clickCount) => ({ state, clickCount }))),
    async ({ state, clickCount }) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.routeWebSocket(/\/ws/, () => {});
        const { takeOver, read } = await openHeld(page, "given&parity");
        const ready = async () => {
          read();
          await page.locator(WRITABLE).waitFor();
          await settle(page);
        };
        if (state !== MOMENTS[0]) await takeOver();
        if (state === FINISHED_EDITOR) await ready();
        await settle(page);
        const { x, y } = await pointAt(page, "Mitte ", "Plan");
        if (clickCount === 2) await page.mouse.click(x, y);
        await page.mouse.move(x, y);
        await page.mouse.down({ clickCount });
        await page.keyboard.type("NEU");
        await page.mouse.up({ clickCount });
        await page.keyboard.type("ES");
        if (state === MOMENTS[0]) await takeOver();
        await ready();
        const line = clickCount === 2 ? "Mitte NEUES hier." : "Mitte NEUESPlan hier.";
        expect(await noteText(page), `${state}, ${clickCount}`).toBe(PLAN.replace("Mitte Plan hier.", line));
      } finally {
        await page.close();
      }
    },
  );
}, 60_000);

test("a change far below in a long note costs the click, and no letter", async () => {
  const long = Array.from({ length: 1200 }, (_, index) => `Absatz ${index + 1}`).join("\n");
  serverState.given = note("Gleiche Zeile.", long);
  const saved = `${serverState.given} Mehr.`;
  await each(EVERY_MOMENT, ({ release, letters }) =>
    during({ spot: near("Gleiche ", "Zeile"), saved }, { release, letters }, async (page) => {
      if (!letters) return nowhere(page, saved, release);
      await settle(page);
      expect(await noteText(page), release).toBe(saved.replace("Gleiche Zeile.", "Gleiche Zeile.\n\nQQ"));
    }),
  );
}, 60_000);

test("a note with the line breaks of Windows is no changed note", async () => {
  serverState.given = "# Kopf\r\nErste Zeile.\r\n- Zweite Zeile.\r\n";
  const saved = serverState.given;
  await each(MOMENTS, (release) =>
    during({ spot: near("Zweite ", "Zeile"), saved }, { release }, async (page) => {
      await page.keyboard.type("NEU");
      await settle(page);
      expect(await noteText(page), release).toBe(saved.replaceAll("\r", "\n").replace("Zweite Zeile", "Zweite NEUZeile"));
    }),
  );
}, 60_000);

/** Where a letter of a line of the note stands on the page. The early view and the editor draw the same rows. */
const spotOf = (line: number, offset: number): Spot => {
  const text = EVERYTHING[line]!;
  const word = [...text.matchAll(/[\p{L}\p{N}]+/gu)].find(({ index, 0: { length } }) => index <= offset && offset < index + length);
  const again = word ? text.slice(0, word.index).split(word[0]).length - 1 : 0;
  return async (page) => {
    const spot = await page.evaluate(
      ({ lines, line, word, again, offset }) => {
        const early = document.querySelector("#notebook-note-preview .notebook-note-preview__rows");
        const drawn = early
          ? [...early.querySelectorAll("[data-line]")]
          : [...document.querySelectorAll(".cm-content > *")].filter((row) => !row.matches(".nb-title-meta"));
        // A table is one row of the page, and so is a block between signs.
        const starts: number[] = [];
        let open = false;
        for (const [index, text] of lines.entries()) {
          const sign = /^(:::.*|\$\$)$/.test(text);
          if (!open && !(text.startsWith("|") && lines[index - 1]?.startsWith("|"))) starts.push(index);
          if (sign) open = !open;
        }
        const at = starts.findLastIndex((start) => start <= line);
        let row: Element = drawn[at]!;
        if (lines[line]!.startsWith("|")) row = row.querySelectorAll("tr")[Math.max(0, line - starts[at]! - 1)]!;
        const box = row.getBoundingClientRect();
        if (!word) return { x: box.left + 2, y: box.top + box.height / 2 };
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(), left = again; node; node = walker.nextNode())
          for (let from = node.textContent!.indexOf(word); from >= 0; from = node.textContent!.indexOf(word, from + 1)) {
            if (left-- > 0) continue;
            const range = document.createRange();
            range.setStart(node, from + offset);
            range.setEnd(node, from + offset + 1);
            const letter = range.getBoundingClientRect();
            return { x: letter.left + 1, y: letter.top + letter.height / 2 };
          }
        return null;
      },
      { lines: EVERYTHING, line, word: word?.[0], again, offset: offset - (word?.index ?? 0) },
    );
    if (!spot) throw new Error(`Line ${line} is not drawn: ${text}`);
    return spot;
  };
};
/** Three in each moment. Raise it for a longer search. 300 rounds without a browser are in `early-typing.behavior.test.ts`. */
const ROUNDS = 15;
test(`in a note that somebody changed, letters stand in a paragraph of their own and nowhere else, in ${ROUNDS} rounds of chance`, async () => {
  serverState.given = EVERYTHING.join("\n");
  const failed: object[] = [];
  const kasten = EVERYTHING.indexOf("im kasten steht etwas.");
  await each(
    Array.from({ length: ROUNDS }, (_, index) => index + 1),
    async (seed) => {
      const random = chance(seed);
      const inside = fenced(EVERYTHING);
      const lines = EVERYTHING.flatMap((text, index) =>
        index === kasten || (index && !inside[index] && !/^\| ---/.test(text)) ? [index] : [],
      );
      const line = lines[Math.floor(random() * lines.length)]!;
      const letters = [...EVERYTHING[line]!.replace(/^(- \[.\]|\d+\.)/, (sign) => " ".repeat(sign.length)).matchAll(/[a-z0-9]/g)];
      const offset = letters[Math.floor(random() * letters.length)]?.index ?? 0;
      const { lines: saved, steps } = secondPerson(EVERYTHING, random);
      const moment = EVERY_MOMENT[seed % EVERY_MOMENT.length]!;
      const spot = spotOf(line, offset);
      const now = await during({ spot, saved: saved.join("\n") }, { ...moment, height: 3000 }, async (page) => {
        if (!moment.letters) await page.keyboard.type("QQ");
        await settle(page);
        return await noteText(page);
      });
      const wrong =
        wrongPlace(EVERYTHING, saved, { line, offset, apart: line === kasten }, now) ??
        (moment.letters && !now.includes("QQ") ? "the letters are lost" : null);
      if (wrong) failed.push({ seed, moment, steps, line, text: EVERYTHING[line], offset, wrong, now });
    },
  );
  expect(failed).toEqual([]);
}, 150_000);

test("nothing typed beside a table, beside a notice or in a column that is gone stands in a cell of somebody else", async () => {
  const table = "| Artikel | Lager | Ort |\n| --- | --- | --- |\n| Grosse Mutter hier | sieben | Halle |";
  const given = note(table, "Dazwischen.", NOTICE, "Danach.");
  const column = given.replace(" Lager |", "").replace(" --- |", "").replace(" sieben |", "");
  const row = given.replace("Halle |", "Halle |\n| Kleine Zange | neun | Keller |");
  serverState.given = given;
  const behind = (text: string) => given.replace(text, `${text}\n\nHallo`);
  const inColumn = near("si", "eben");
  const besideTable = margin("right", "Hal", "le");
  // Without an expected text the click does not count.
  const cases: [what: string, spot: Spot, saved: string, expected?: string, letters?: string][] = [
    ["beside a table", besideTable, given, behind(table)],
    ["before a table", margin("left", "Hal", "le"), given, given.replace(table, `Hallo\n\n${table}`)],
    ["beside a table that got a row", besideTable, row],
    ["in a notice", near("Im Kasten ", "steht"), given, behind(NOTICE)],
    ["beside a notice", margin("right", "Im Kasten ", "steht"), given, behind(NOTICE)],
    ["in a column that is gone", inColumn, column],
    ["in a column that is gone, typed before", inColumn, column, column.replace("| Halle |", "| Halle |\n\nHallo"), "Hallo"],
  ];
  const all = cases.flatMap(([what, spot, saved, expected, letters]) =>
    (letters ? MOMENTS : RELEASES).map((release) => ({ what: `${what}: ${release}`, spot, saved, expected, letters, release })),
  );
  await each(all, ({ what, spot, saved, expected, letters, release }) =>
    during({ spot, saved }, { release, letters }, async (page) => {
      if (!expected) return nowhere(page, saved, what);
      if (!letters) await page.keyboard.type("Hallo");
      await settle(page);
      expect(await noteText(page), what).toBe(expected);
      // The first letter made the paragraph, too: one Undo takes back both.
      await page.keyboard.press("ControlOrMeta+z");
      await settle(page);
      expect(await noteText(page), `${what}, after Undo`).toBe(saved);
    }),
  );
}, 90_000);

test("a click into a word counts while the same word is selected somewhere else", async () => {
  // The bar over the selected word must not cover the other one.
  const given = note("Der Plan steht.", "Eins.", "Zwei.", "Drei.", "Vier.", "Noch ein Plan.");
  const act = async (page: Page) => {
    // Before the editor marks the word, which divides the text of its line.
    const first = await pointAt(page, "Der Pl", "an");
    const second = await pointAt(page, "Noch ein ", "Plan");
    await page.mouse.dblclick(second.x + 4, second.y);
    await settle(page);
    await page.mouse.click(first.x, first.y);
    await page.keyboard.type("AAA");
    await settle(page);
  };
  const expected = given.replace("Der Plan", "Der PlAAAan");
  for (const [state, text] of Object.entries(await inEveryState(given, act))) expect(text, state).toBe(expected);
}, 60_000);

test("a click counts when the editor becomes ready while the button is down", async () => {
  for (const [spot, expected] of [
    [behindBread, SHORT.replace("Brot.", "Brot. Hallo du")],
    [white, `${SHORT} Hallo du`],
  ] as const) {
    serverState.given = SHORT;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { takeOver, read } = await openHeld(page, "given&parity");
      serverState.snapshot = snapshot(SHORT);
      await takeOver();
      const { x, y } = await spot(page);
      await page.mouse.move(x, y);
      await page.mouse.down();
      read();
      await page.locator(WRITABLE).waitFor();
      await page.mouse.up();
      await settle(page);
      await page.keyboard.type(" Hallo du");
      await settle(page);
      expect(await page.locator(FIELD).count()).toBe(0);
      expect(await markdownOf(page)).toBe(expected);
    } finally {
      await page.close();
    }
  }
}, 30_000);

test("a press on what stands under the title is no place for letters, and those typed after it do not land in the text", async () => {
  const given = note("## Eins", "## Zwei", "## Drei");
  serverState.given = given;
  serverState.snapshot = snapshot(given);
  const cases = [".nb-title-meta .nb-part", ".nb-title-meta", ".nb-contents-head", ".nb-contents"].flatMap((part) =>
    MOMENTS.flatMap((moment) => ["", "VOR"].map((first) => ({ part, moment, first }))),
  );
  await each(cases, async ({ part, moment, first }) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.routeWebSocket(/\/ws/, () => {});
      const { takeOver, read } = await openHeld(page, "given&parity&head");
      if (moment !== MOMENTS[0]) await takeOver();
      await settle(page);
      if (first) await clickBefore(page, "Letzte ", "Zeile");
      await page.keyboard.type(first);
      // settled: the page has settled before the click, and the letters typed since stand only in the hidden field.
      const at = await page.evaluate((part) => {
        const { left, top, right, bottom, height } = document.querySelector(part)!.getBoundingClientRect();
        if (/part|head/.test(part)) return { x: left + 20, y: top + height / 2 };
        // In the room beside the buttons.
        for (let y = top + 1; y < bottom + 12; y += 2)
          for (const x of [right - 4, right + 4, left + 2]) {
            const there = document.elementFromPoint(x, y);
            if (there?.closest(".nb-head, .nb-title-meta-block") && !there.closest("button")) return { x, y };
          }
        return null;
      }, part);
      expect(at, part).not.toBeNull();
      await page.mouse.click(at!.x, at!.y);
      await page.keyboard.type("WEG");
      if (moment === MOMENTS[0]) await takeOver();
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      expect(await noteText(page), `${part}, ${first}, ${moment}`).toBe(given.replace("Letzte ", `Letzte ${first}`));
    } finally {
      await page.close();
    }
  });
}, 60_000);
