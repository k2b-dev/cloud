import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { MOMENTS, note, noteText, openHeld, pointAt, WRITABLE } from "./early-typing.fixture";
import { serverState, settle, snapshot, startNoteServer } from "./note-preview.browser-fixture";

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

const HEADER = "| Artikel | Lager |\n| --- | --- |";
const NUT = "| Mutter gross | sieben |";
const SCREW = "| Schraube klein | elf |";
const given = note("Weit oben.", [HEADER, NUT, SCREW].join("\n"));
/** What another person did with the note before it arrives, and the last line of its table. */
const NOTES = {
  "nobody changed": given,
  "with two rows swapped": given.replace(`${NUT}\n${SCREW}`, `${SCREW}\n${NUT}`),
  "with a change far away": given.replace("Weit oben.", "Weit oben, und mehr."),
  "without the row": given.replace(`${NUT}\n`, ""),
};
type Saved = keyof typeof NOTES;
const UNCHANGED: Saved = "nobody changed";

type Point = { x: number; y: number };
type Way = {
  /** From the button's way down until it is about to come up. */
  press: (page: Page, from: Point) => Promise<void>;
  clicks?: number;
  /** What is selected then, and what the cell says once something is typed. */
  selected?: string;
  typed: (letters: string) => string;
  /** The letters come while the button is still down. */
  down?: boolean;
};
const clicks =
  (count: number, wait = 0): Way["press"] =>
  async (page, { x, y }) => {
    await page.mouse.move(x, y);
    for (let clickCount = 1; clickCount <= count; clickCount++) {
      await page.mouse.down({ clickCount });
      if (clickCount === count) return;
      await page.waitForTimeout(wait);
      await page.mouse.up({ clickCount });
      await page.waitForTimeout(wait);
    }
  };
const dragTo =
  (before: string, after: string, right = 0): Way["press"] =>
  async (page, from) => {
    const to = await pointAt(page, before, after);
    await clicks(1)(page, from);
    await page.mouse.move(to.x + right, to.y, { steps: 4 });
  };
const before = (letters: string) => `Mutter ${letters}gross`;
const word = (letters: string) => `Mutter ${letters}`;
/** The press begins before "gross". A selection beyond the cell ends, and the press is a click. */
const WAYS = {
  "a click": { press: clicks(1), typed: before },
  "a double click": { press: clicks(2), clicks: 2, selected: "gross", typed: word },
  "a slow double click": { press: clicks(2, 120), clicks: 2, selected: "gross", typed: word },
  "a triple click": { press: clicks(3), clicks: 3, selected: "Mutter gross", typed: (letters) => letters },
  "a drag in the cell": { press: dragTo("Mutter gros", "s", 12), selected: "gross", typed: word },
  "a drag into the next cell": { press: dragTo("sie", "ben"), typed: before },
  "a drag out of the table": { press: dragTo("Zei", "le"), typed: before },
  "a click, with a key while the button is down": { press: clicks(1), typed: before, down: true },
  "a double click, with a key while the button is down": { press: clicks(2), clicks: 2, typed: word, down: true },
} satisfies Record<string, Way>;
const HELD = "the button still down when the editor is ready";
const FINISHED = "the finished editor";
type Moment = (typeof MOMENTS)[number] | typeof HELD | typeof FINISHED;
/**
 * Letters typed in the last line before, and after the press: at once, or once the editor stands there and takes no input
 * yet. More of them follow in every case once it is ready.
 */
type Letters = { first?: boolean; soon?: "at once" | "in between" };
type Case = { way: keyof typeof WAYS; moment: Moment; saved: Saved; width: number } & Letters;

/** What the server says about the document beside its text. */
const ANSWER = { generation: "0", mode: "current", historyIncomplete: false, locked: false };
const run = async ({ way, moment, saved, first, soon, width }: Case) => {
  const { press, clicks: clickCount = 1, selected = "", typed, down = false }: Way = WAYS[way];
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  try {
    await page.routeWebSocket(/\/ws/, () => {});
    const { takeOver, read } = await openHeld(page, "given&parity", (route) =>
      route.fulfill({ json: { ...ANSWER, durable: { state: snapshot(NOTES[saved]), cursor: null } } }),
    );
    const ready = async () => {
      if (moment === MOMENTS[0]) await takeOver();
      if (soon === "in between") {
        await settle(page);
        await page.keyboard.type("QQ");
      }
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
    };
    if (moment !== MOMENTS[0]) await takeOver();
    if (moment === FINISHED) await ready();
    await settle(page);
    if (first) {
      const { x, y } = await pointAt(page, "Letzte ", "Zeile");
      await page.mouse.click(x, y);
      await page.keyboard.type("VOR");
    }
    const from = await pointAt(page, "Mutter ", "gross");
    await press(page, { x: from.x, y: from.y });
    if (moment === HELD) await ready();
    if (down) await page.keyboard.type("QQ");
    await page.mouse.up({ clickCount });
    if (soon === "at once") await page.keyboard.type("QQ");
    if (moment === MOMENTS[0] || moment === MOMENTS[1]) await ready();
    await settle(page);

    const look = () =>
      page.evaluate(() => ({
        focus: document.activeElement?.closest(".k2b-ste-cell, .cm-content, body")?.className.match(/k2b-ste-cell|cm-content/)?.[0],
        selected: document.getSelection()!.toString().trim(),
      }));
    const counts = saved === UNCHANGED;
    const early = soon || (down && (counts || moment !== HELD));
    const between = await look();
    await page.keyboard.type("RR");
    await settle(page);
    const text = await noteText(page);
    const after = await look();

    const last = "Letzte Zeile.";
    const was = NOTES[saved];
    const said = !counts
      ? was.replace(`\n\n${last}`, `${early ? "\n\nQQRR" : ""}\n\n${last}`).concat(first ? "\n\nVOR" : "")
      : was.replace("Mutter gross", typed(early ? "QQRR" : "RR")).replace("Letzte ", first ? "Letzte VOR" : "Letzte ");
    // One cell without its last blank.
    const plain = (note: string) => note.replace(/ +\|/g, " |").replace(/\| +/g, "| ");
    if (moment === FINISHED && clickCount === 1) {
      // For the first press the browsers put the caret at different places of the cell, and a drag can select in it.
      const pressed = /\| [^|]*RR[^|]*\| sieben \|/;
      expect(text).toMatch(pressed);
      expect(plain(text.replace(pressed, NUT))).toBe(plain(was.replace("Letzte ", "Letzte VOR")));
      return;
    }
    const focus = counts ? "k2b-ste-cell" : early ? "cm-content" : undefined;
    expect({ text: plain(text), between, after }).toEqual({
      text: plain(said),
      between: { focus, selected: counts && !early ? selected : "" },
      after: { focus, selected: "" },
    });
  } finally {
    await page.close();
  }
};

const BEFORE: Moment[] = [...MOMENTS, HELD];
/** Each way in each moment, in every note. Letters before and the narrow window take turns with the other cases. */
const CASES = (Object.keys(WAYS) as Case["way"][]).flatMap((way) => [
  { way, moment: FINISHED, saved: UNCHANGED, first: true, width: 1440 } as Case,
  ...BEFORE.flatMap((moment) =>
    (Object.keys(NOTES) as Saved[]).flatMap((saved, index) => {
      const times: Letters["soon"][] = [undefined];
      if (index < 2 && moment !== HELD && !(WAYS[way] as Way).down) times.push("at once");
      if (index < 2 && moment === MOMENTS[0] && !(WAYS[way] as Way).down) times.push("in between");
      return times.map((soon) => ({ way, moment, saved, soon }));
    }),
  ).map((one, index) => ({ ...one, first: index % 5 < 2, width: index % 5 === 1 || index % 5 === 3 ? 390 : 1440 })),
]);

for (const moment of [...BEFORE, FINISHED])
  test(`a press or a selection in a table cell counts as in the finished editor, or not at all in a changed note: ${moment}`, async () => {
    serverState.given = given;
    const wrong: string[] = [];
    const waiting = CASES.filter((one) => one.moment === moment);
    // Four at a time.
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const { way, saved, first, soon, width } = next;
          const what = `${way}${first ? ", letters before" : ""}${soon ? `, letters ${soon}` : ""}, ${saved}, ${width} px`;
          await run(next).catch((error) => wrong.push(`${what}: ${error}`));
        }
      }),
    );
    expect(wrong.sort()).toEqual([]);
  }, 300_000);

test("a table that begins the note keeps its places below the line about the last change", async () => {
  serverState.given = [HEADER, NUT].join("\n");
  await Promise.all(
    MOMENTS.flatMap((moment) =>
      [true, false].map(async (soon) => {
        const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
        try {
          const { takeOver, read } = await openHeld(page, "given&parity&head");
          if (moment !== MOMENTS[0]) await takeOver();
          await settle(page);
          expect(await page.locator(".nb-title-meta-block[data-above]").count()).toBe(1);
          const { x, y } = await pointAt(page, "Mutter ", "gross");
          await page.mouse.dblclick(x, y);
          if (soon) await page.keyboard.type("klein");
          if (moment === MOMENTS[0]) await takeOver();
          read();
          await page.locator(WRITABLE).waitFor();
          await settle(page);
          if (!soon) await page.keyboard.type("klein");
          await settle(page);
          expect(await noteText(page), `${moment}, ${soon}`).toBe(serverState.given.replace("gross", "klein"));
        } finally {
          await page.close();
        }
      }),
    ),
  );
}, 60_000);

test("a field in the editor that is no text of the note keeps its focus and its letters, whatever the note says then", async () => {
  serverState.given = given;
  const FIELDS = {
    "the search": { at: ".cm-search input[name=search]", go: (page: Page) => page.keyboard.press("Control+f") },
  };
  for (const saved of [UNCHANGED, "with a change far away"] as const)
    for (const [name, { at, go }] of Object.entries(FIELDS)) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.routeWebSocket(/\/ws/, () => {});
        const { takeOver, read } = await openHeld(page, "given&parity", (route) =>
          route.fulfill({ json: { ...ANSWER, durable: { state: snapshot(NOTES[saved]), cursor: null } } }),
        );
        await takeOver();
        await settle(page);
        const { x, y } = await pointAt(page, "Mutter ", "gross");
        await page.mouse.click(x + 4, y, { clickCount: 2 });
        await go(page);
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type("such");
        read();
        await page.locator(WRITABLE).waitFor();
        await settle(page);
        await page.keyboard.type("en");
        expect(await page.locator(at).inputValue(), `${name}, ${saved}`).toBe("suchen");
        expect(await noteText(page), `${name}, ${saved}`).toBe(NOTES[saved]);
      } finally {
        await page.close();
      }
    }
}, 60_000);
