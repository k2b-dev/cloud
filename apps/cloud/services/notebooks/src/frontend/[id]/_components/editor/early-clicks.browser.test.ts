import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { clickBefore, FIELD, MOMENTS, markdownOf, NOTICE, note, noteText, openHeld, pointAt, WRITABLE } from "./early-typing.fixture";
import { collectErrors, serverState, settle, snapshot, startNoteServer } from "./note-preview.browser-fixture";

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

/** What can be pressed in a note without a new place for the letters. */
const LEADS = [
  ["an entry of the contents", "a[href^='#']"],
  ["the icon behind a web link", ".cm-link-icon"],
] as const;
for (const [what, selector] of LEADS)
  test(`the letters go on in the line after a press on ${what}`, async () => {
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
    const expected = given.replace("der Ware", "der AAA BBB Ware");
    for (const [state, text] of Object.entries(await inEveryState(given, act, MOMENTS))) expect(text, state).toBe(expected);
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
    const goes = (what: string, one: string, other: string): Held => ({
      what: `${kind}, ${what}`,
      spot,
      saved: HELD_NOTE.replace(line, one + other),
      expected: HELD_NOTE.replace(line, `${one}Hallo${other}`),
    });
    const all = [goes("and nothing changes", before, after), goes("and there is more above", above + before, after)];
    if (empty) return all;
    const gone = /^[-|]/.test(line) ? "\n\nHallo" : "\nHallo\n\n";
    return [
      ...all,
      goes("and there is more before the place", before.replace("gute", "ganz gute"), after),
      goes("and there is more behind the place", before, after.replace("hier", "hier mehr")),
      {
        what: `${kind}, and it is gone`,
        spot,
        saved: HELD_NOTE.replace(gone.startsWith("\n\n") ? `\n${line}` : `${line}\n\n`, ""),
        expected: HELD_NOTE.replace(gone.startsWith("\n\n") ? `\n${line}` : `\n${line}\n\n`, gone),
      },
    ];
  }),
  // The release reads nothing from what stands under the pointer by then.
  ...[
    ["a notice, and there is more above", near("Im Kasten ", "steht"), "Ganz neu.\n\nUnten gute", NOTICE, `${NOTICE}\n\nHallo`] as const,
    [
      "a line, and a task takes its place",
      near("U", "nten gute"),
      "- [ ] Ganz neu\n\nUnten gute",
      "Unten gute",
      "UHallonten gute",
    ] as const,
  ].map(([what, spot, above, line, typed]): Held => {
    const saved = HELD_NOTE.replace("Unten gute", above);
    return { what, spot, saved, expected: saved.replace(line, typed) };
  }),
  {
    what: "a selected word, and there is more before it",
    spot: near("Unten gute ", "neue"),
    drag: near("neue ", "Plan"),
    saved: HELD_NOTE.replace("Unten gute", "Unten ganz gute"),
    expected: HELD_NOTE.replace("Unten gute neue ", "Unten ganz gute Hallo"),
  },
];
const holds = async ({ what, spot, saved, drag }: Held, width: number) => {
  const page = await browser.newPage({ viewport: { width, height: 1200 } });
  try {
    await page.routeWebSocket(/\/ws/, () => {});
    const document = { generation: "0", mode: "current", historyIncomplete: false, locked: false };
    const { takeOver, read } = await openHeld(page, "given&parity", (route) =>
      route.fulfill({ json: { ...document, durable: { state: snapshot(saved), cursor: null } } }),
    );
    await takeOver();
    await settle(page);
    const from = await spot(page);
    const to = await drag?.(page);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    if (to) await page.mouse.move(to.x, to.y, { steps: 4 });
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    await page.mouse.up();
    await settle(page);
    // The click alone changes nothing, also where a line is gone.
    expect(await noteText(page), what).toBe(saved);
    await page.keyboard.type("Hallo");
    await settle(page);
    return await noteText(page);
  } finally {
    await page.close();
  }
};
for (const width of [1440, 390])
  test(`the letters go where the button went down, although another person's change arrives before it is up: ${width} px`, async () => {
    serverState.given = HELD_NOTE;
    const waiting = width === 1440 ? [...HELD] : HELD.filter(({ what }) => what.endsWith("more above"));
    const said: Record<string, string> = {};
    const cases = [...waiting];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) said[next.what] = await holds(next, width);
      }),
    );
    for (const { what, expected } of cases) expect(said[what], what).toBe(expected);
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
