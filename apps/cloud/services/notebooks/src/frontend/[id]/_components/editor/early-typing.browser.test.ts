import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page, Route } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { TOGGLE_RICH_MODE_EVENT } from "../detail/events";
import { NOTE_PREVIEW_ID } from "./note-preview";
import {
  collectErrors,
  comments,
  differences,
  openEarly,
  parityMarkdown,
  rowsOnScreen,
  serverState,
  settle,
  snapshot,
  startNoteServer,
} from "./note-preview.browser-fixture";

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

const FIELD = 'textarea[aria-label="Note editor surface"]';
const WRITABLE = '.cm-content[contenteditable="true"]';
/** Holds the note's document too: without it the editor stands there and takes no input. */
const openHeld = async (page: Page, query: string, answer = (route: Route) => route.continue()) => {
  let read = () => {};
  const held = new Promise<void>((resolve) => {
    read = resolve;
  });
  await page.route("**/notes/note01/document*", async (route) => {
    await held;
    await answer(route);
  });
  return { ...(await openEarly(page, query)), read };
};
/** The point before a letter of a text, in the early view or in the editor. */
const pointAt = async (page: Page, before: string, after: string) => {
  const point = await page.waitForFunction(
    ([before, after]) => {
      const root = document.querySelector("#notebook-note-preview .notebook-note-preview__rows") ?? document.querySelector(".cm-content")!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(before! + after!);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at + before!.length);
        range.setEnd(node, at + before!.length + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 1, y: box.top + box.height / 2 };
      }
      return null;
    },
    [before, after],
  );
  return (await point.jsonValue())!;
};
const clickBefore = async (page: Page, before: string, after: string) => {
  const { x, y } = await pointAt(page, before, after);
  await page.mouse.click(x, y);
};
/** The line or cell with the caret: its whole text and the text before the caret. */
const atCaret = (page: Page) =>
  page.evaluate(() => {
    const { anchorNode, anchorOffset } = document.getSelection()!;
    const element = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
    const row = element?.closest(".k2b-ste-cell, .cm-line");
    if (!row || !anchorNode || !document.querySelector(".cm-content")!.contains(document.activeElement)) return null;
    const range = document.createRange();
    range.selectNodeContents(row);
    range.setEnd(anchorNode, anchorOffset);
    const plain = (text: string) => text.replaceAll("\u00a0", " ").replaceAll("\u200b", "");
    return { text: plain(row.textContent!), before: plain(range.toString()) };
  });
const editorLines = (page: Page) =>
  page
    .locator(".cm-content > .cm-line")
    .evaluateAll((lines) => lines.map((line) => line.textContent!.replaceAll("\u00a0", " ").replaceAll("\u200b", "")));

const FINISHED = '.cm-content input[type="checkbox"]';
const PLACES = [
  ["a line of text", "Nachher ", "steht der Text unter der Tabelle."],
  ["a list", "Erster ", "Punkt"],
  ["a table cell", "Hochregal ", "zuerst prüfen und danach alle Tore im Erdgeschoss"],
] as const;
for (const [place, before, after] of PLACES)
  for (const moment of ["the early view", "an editor that takes no input yet"] as const)
    test(`the first click counts, and every letter typed from then on: ${place}, ${moment}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
      const errors = collectErrors(page);
      try {
        const { release, takeOver, read } = await openHeld(page, "parity&anew");
        if (moment !== "the early view") await takeOver();
        await clickBefore(page, before, after);
        const words = "Morgen wird es GANZ schön, ";
        const typed = (async () => {
          for (const letter of words) await page.keyboard.type(letter, { delay: 90 });
        })();
        await page.waitForTimeout(500);
        release();
        await page.waitForSelector(".cm-content");
        await page.waitForTimeout(300);
        read();
        await typed;
        await page.locator(WRITABLE).waitFor();
        await page.waitForFunction(() => document.querySelector(".cm-content")!.contains(document.activeElement));
        await page.keyboard.type("ja ");
        await settle(page);
        const caret = await atCaret(page);
        expect(caret?.before.endsWith(`${before}${words}ja `), JSON.stringify(caret)).toBe(true);
        expect(caret?.text.endsWith(`${before}${words}ja ${after}`), JSON.stringify(caret)).toBe(true);
        expect(await page.locator(FIELD).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

for (const [place, before, after] of PLACES)
  test(`a tap on a phone keeps the letters typed from then on: ${place}`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 1600 }, hasTouch: true });
    const page = await context.newPage();
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      const early = await pointAt(page, before, after);
      await page.touchscreen.tap(early.x, early.y);
      await page.locator(FIELD).waitFor({ state: "attached" });
      await page.keyboard.type("eins ");
      await takeOver();
      const late = await pointAt(page, before, after);
      await page.touchscreen.tap(late.x, late.y);
      await page.waitForTimeout(100);
      await page.keyboard.type("zwei ");
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      const caret = await atCaret(page);
      expect(caret?.before.endsWith(`${before}eins zwei `), JSON.stringify(caret)).toBe(true);
      expect(caret?.text.endsWith(`${before}eins zwei ${after}`), JSON.stringify(caret)).toBe(true);
    } finally {
      await context.close();
    }
  }, 30_000);

test("a task pressed and letters typed before the editor is ready are both there", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("immer ");
    await preview.locator('input[type="checkbox"]').first().click();
    await clickBefore(page, "Offene ", "Aufgabe");
    await page.keyboard.type("neue ");
    await takeOver();
    await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
    await page.locator(FIELD).waitFor({ state: "detached" });
    await settle(page);
    const lines = await editorLines(page);
    expect(lines).toContain("Nachher immer steht der Text unter der Tabelle.");
    expect(lines).toContain("Offene neue Aufgabe");
  } finally {
    await page.close();
  }
}, 30_000);

test("a click on commented text opens the comment, and the letters are there", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver } = await openEarly(page, "press&comments");
    await clickBefore(page, "Ein ", "Satz");
    await page.keyboard.type("ganzer ");
    await takeOver();
    await page.locator(`[data-annotation-card="${comments.passage}"][data-active]`).waitFor();
    await page.locator(".cm-line").filter({ hasText: "Ein ganzer Satz mit" }).waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

test("formulas follow the title of a column that is typed before the editor is ready", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver } = await openEarly(page, "press");
    await clickBefore(page, "Za", "hl");
    await page.keyboard.type("hlenza");
    await takeOver();
    await page.locator(".cm-content th, .cm-content td").filter({ hasText: "Zahlenzahl" }).waitFor();
    await settle(page);
    // The drawn table shows a result, and an error once a formula names no column.
    expect(await page.locator(".cm-content .md-formula-ok").allTextContents()).toEqual(["2"]);
    expect(await page.locator(".cm-content .md-formula-error").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

/** What a person types at a place, and the same in the finished editor, which says what is right. */
const typedEarlyAndLate = async (type: (page: Page) => Promise<void>, look: (page: Page) => Promise<unknown>) => {
  const open = async (moment: "early" | "editor" | "late") => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      const ready = async () => {
        read();
        await page.locator(WRITABLE).waitFor();
        await settle(page);
      };
      if (moment !== "early") await takeOver();
      if (moment === "late") await ready();
      await settle(page);
      await type(page);
      if (moment === "early") await takeOver();
      if (moment !== "late") await ready();
      await settle(page);
      return await look(page);
    } finally {
      await page.close();
    }
  };
  const [early, editor, late] = await Promise.all([open("early"), open("editor"), open("late")]);
  return { early, editor, late };
};
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};

test("letters, signs and Enter make a new list entry as in the editor, and Undo takes them back", async () => {
  const { early, late } = await typedEarlyAndLate(
    async (page) => {
      await clickBefore(page, "Erster ", "Punkt");
      await page.keyboard.type("(neu) und [so");
      await press(page, "Enter");
      await page.keyboard.type("Zwei ");
    },
    async (page) => ({ caret: await atCaret(page), lines: await editorLines(page) }),
  );
  expect(early).toEqual(late);
  expect(JSON.stringify(early)).toContain("Erster (neu) und [so");

  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await clickBefore(page, "Erster ", "Punkt");
    await page.keyboard.type("neuer ");
    await press(page, "Enter");
    await page.keyboard.type("Zwei");
    await takeOver();
    const before = await editorLines(page);
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    expect(await editorLines(page)).not.toEqual(before);
    for (let index = 0; index < 5; index++) await press(page, "ControlOrMeta+z");
    await settle(page);
    expect(await editorLines(page)).toEqual(before);
  } finally {
    await page.close();
  }
}, 60_000);

test("Enter in a table cell goes to the cell below, and after the last row into a new one", async () => {
  const { early, late } = await typedEarlyAndLate(
    async (page) => {
      // The finished editor puts the caret at the end of a cell, wherever the click on its text was.
      const { x, y } = await pointAt(page, "Monta", "g");
      await page.mouse.click(x + 12, y);
      await page.keyboard.type("|x ");
      await press(page, "Enter");
      await page.keyboard.type(" früh");
      await press(page, "Enter");
      await page.keyboard.type("Neu");
    },
    async (page) => ({ caret: await atCaret(page), cells: await page.locator(".cm-content .k2b-ste-cell").allTextContents() }),
  );
  expect(early).toEqual(late);
  expect(early).toMatchObject({ caret: { text: "Neu", before: "Neu" } });
}, 60_000);

const MOMENTS = ["the early view", "an editor that takes no input yet"] as const;
const WARE = `# Kopf Wort

Eingang der Ware am Montag.

| Artikel | Lager | Preis |
| --- | --- | --- |
| Schraube | 12 | 20 |
| Mutter | 12 | 1 |
| Dübel | 7 | 3 |

Zweite Zeile hier.

- Erste Arbeit
- Zweite Arbeit
    - Innen zwei

:::info
Im Kasten steht etwas.
:::

:::data
budget: 5000
:::

Letzte Zeile.`;
/** The note's Markdown. */
const markdownOf = async (page: Page) => {
  await page.evaluate((type) => window.dispatchEvent(new CustomEvent(type)), TOGGLE_RICH_MODE_EVENT);
  await page.locator(".cm-lineNumbers").waitFor();
  await settle(page);
  return (await editorLines(page)).join("\n");
};
/** What the note says after a person did something in it before it took input, while another person saved `saved`. */
const written = async (moment: (typeof MOMENTS)[number], act: (page: Page) => Promise<void>, saved?: string, given = WARE) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  const errors = collectErrors(page);
  try {
    serverState.given = given;
    const { takeOver, read } = await openHeld(page, "given&parity");
    serverState.snapshot = snapshot(saved ?? given);
    if (moment !== MOMENTS[0]) await takeOver();
    await settle(page);
    await act(page);
    expect(await page.locator(FIELD).count()).toBe(1);
    if (moment === MOMENTS[0]) await takeOver();
    read();
    await page.locator(WRITABLE).waitFor();
    await page.locator(FIELD).waitFor({ state: "detached" });
    await settle(page);
    expect(errors).toEqual([]);
    return await markdownOf(page);
  } finally {
    await page.close();
  }
};
const clickBehind = async (page: Page, before: string, last: string) => {
  const { x, y } = await pointAt(page, before, last);
  await page.mouse.click(x + 40, y);
};
const times = (count: number, key: string) => Array<string>(count).fill(key);
const swap = (from: string, to: string) => {
  expect(WARE).toContain(from);
  return WARE.replace(from, to);
};

type Case = [what: string, act: (page: Page) => Promise<void>, expected: () => string, saved?: () => string];
const inWare =
  (...keys: string[]) =>
  async (page: Page) => {
    await clickBefore(page, "Eingang der Ware am ", "Montag.");
    await press(page, ...keys);
  };
const MONDAY = "Eingang der Ware am Montag.\n\n";
const SCREW = "| Schraube | 12 | 20 |\n";
const TABLE = WARE.slice(WARE.indexOf("| Artikel"), WARE.indexOf("Zweite Zeile"));
const CASES: Case[] = [
  [
    "arrow keys down stay within the typed text",
    async (page) => {
      await inWare("ArrowDown", "ArrowDown")(page);
      await page.keyboard.type("Hallo du ");
    },
    () => swap("am Montag", "am Hallo du Montag"),
  ],
  [
    "arrow keys up stay within the typed text",
    async (page) => {
      await clickBefore(page, "Zweite ", "Zeile hier");
      await press(page, "ArrowUp", "ArrowUp");
      await page.keyboard.type("Hallo du ");
    },
    () => swap("Zweite Zeile", "Zweite Hallo du Zeile"),
  ],
  [
    "Delete in a line that is gone",
    async (page) => {
      await inWare(...times(4, "Delete"))(page);
      await page.keyboard.type("Post");
    },
    () => swap(MONDAY, "Post\n\n"),
    () => swap(MONDAY, ""),
  ],
  [
    "Backspace in a line that is gone",
    async (page) => {
      await inWare(...times(7, "Backspace"))(page);
      await page.keyboard.type("Freitag.");
    },
    () => swap(MONDAY, "Freitag.\n\n"),
    () => swap(MONDAY, ""),
  ],
  [
    "Backspace in a list entry that is gone",
    async (page) => {
      await clickBefore(page, "Zweite ", "Arbeit");
      await press(page, ...times(6, "Backspace"));
      await page.keyboard.type("Post");
    },
    () => swap("- Zweite Arbeit\n    - Innen zwei\n\n", "    - Innen zwei\n\nPost\n\n"),
    () => swap("- Zweite Arbeit\n", ""),
  ],
  [
    "Control and A stays within the typed text, and there is a new paragraph since",
    async (page) => {
      await inWare("x", "ControlOrMeta+a")(page);
      await page.keyboard.type("NEU");
    },
    () => swap(MONDAY, "Eingang der Ware am NEUMontag.\n\nWichtiger Satz eines anderen.\n\n"),
    () => swap(MONDAY, `${MONDAY}Wichtiger Satz eines anderen.\n\n`),
  ],
  [
    "lines selected, and a new paragraph between them since",
    async (page) => {
      const from = await pointAt(page, "Zweite ", "Zeile hier");
      const to = await pointAt(page, "Zweite ", "Arbeit");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.type("NEU");
    },
    () => swap("Zweite Zeile hier.\n\n", "Zweite NEUZeile hier.\n\nWichtiger Satz.\n\n"),
    () => swap("Zweite Zeile hier.\n\n", "Zweite Zeile hier.\n\nWichtiger Satz.\n\n"),
  ],
  [
    "a selected word that says something else since",
    async (page) => {
      const { x, y } = await pointAt(page, "Eingang der Ware am ", "Montag");
      await page.mouse.dblclick(x + 5, y);
      await page.keyboard.type("NEU");
    },
    () => swap("Montag", "NEUDienstag und Mittwoch"),
    () => swap("Montag", "Dienstag und Mittwoch"),
  ],
  ...(
    [
      ["a list entry", "Erste", "- Erste", "- NEU"],
      ["an inner list entry", "Innen", "- Innen", "- NEU"],
    ] as const
  ).map(
    ([where, word, before, after]): Case => [
      `the first word of ${where} selected`,
      async (page) => {
        const { x, y } = await pointAt(page, "", word);
        await page.mouse.dblclick(x + 5, y);
        await page.keyboard.type("NEU");
      },
      () => swap(before, after),
    ],
  ),
  [
    "a table row that is gone",
    async (page) => {
      await clickBehind(page, "2", "0");
      await page.keyboard.type("5");
    },
    () => swap(SCREW, "").replace("Zweite Zeile", "5\n\nZweite Zeile"),
    () => swap(SCREW, ""),
  ],
  [
    "Enter in a table row that is gone",
    async (page) => {
      await clickBehind(page, "Schraub", "e");
      await page.keyboard.type("NEU");
      await press(page, "Enter");
      await page.keyboard.type("ZWEI");
    },
    () => swap(SCREW, "").replace("Zweite Zeile", "NEU\nZWEI\n\nZweite Zeile"),
    () => swap(SCREW, ""),
  ],
  [
    "a table that is gone",
    async (page) => {
      await clickBehind(page, "Schraub", "e");
      await page.keyboard.type("NEU");
    },
    () => swap(TABLE, "NEU\n\n"),
    () => swap(TABLE, ""),
  ],
  [
    "a notice",
    async (page) => {
      await clickBefore(page, "Im Kasten ", "steht");
      await page.keyboard.type("Hallo du");
    },
    () => swap("etwas.\n:::\n\n", "etwas.\n:::\n\nHallo du\n\n"),
  ],
  [
    "a data block",
    async (page) => {
      await clickBefore(page, "B", "udget");
      await page.keyboard.type("Hallo du");
    },
    () => swap("Letzte Zeile.", "Hallo du\n\nLetzte Zeile."),
  ],
  ...(
    [
      ["Shift and Enter", "abc", ["Shift+Enter"], "def", "abcdef"],
      ["letters selected with Shift and an arrow key", "abc", ["Shift+ArrowLeft", "Shift+ArrowLeft"], "Z", "aZ"],
      ["Shift and Home", "abc", ["Shift+Home"], "Z", "Z"],
      ["Control and Backspace", "abc", ["Control+Backspace"], "Z", "Z"],
      ["a blank at the end", "ab ", ["ArrowRight", "Backspace"], "c", "abc"],
      ["blanks and arrow keys", "1. ä. ", ["Shift+ArrowLeft", "Backspace", "ArrowRight", "Backspace", "Backspace"], "Rest", "1. Rest"],
    ] as const
  ).map(
    ([what, first, keys, then, left]): Case => [
      `${what}, in a table cell`,
      async (page) => {
        await clickBehind(page, "Dübe", "l");
        await page.keyboard.type(first);
        await press(page, ...keys);
        await page.keyboard.type(then);
      },
      () => swap("Dübel", `Dübel${left}`),
    ],
  ),
  [
    "Home in an indented list entry",
    async (page) => {
      await clickBefore(page, "Innen ", "zwei");
      await press(page, "Home");
      await page.keyboard.type("A");
    },
    () => swap("Innen zwei", "Innen Azwei"),
  ],
];
for (const [what, act, expected, saved] of CASES)
  test(`what a person typed is there once, and nothing else changed: ${what}`, async () => {
    const [early, editor] = await Promise.all(MOMENTS.map((moment) => written(moment, act, saved?.())));
    expect(early).toBe(expected());
    expect(editor).toBe(expected());
  }, 30_000);

/** Copies a text on another page and pastes it here, with the browser's own keys. */
const paste = async (page: Page, text: string) => {
  const other = await browser.newPage();
  try {
    await other.setContent("<textarea></textarea>");
    await other.locator("textarea").fill(text);
    await press(other, "ControlOrMeta+a", "ControlOrMeta+c");
  } finally {
    await other.close();
  }
  await page.keyboard.press("ControlOrMeta+v");
};
const NOTICE = ":::info\nIm Kasten steht etwas.\n:::";
const DATA = ":::data\nbudget: 5000\n\nlimit: 3\n:::";
const CODE = "```js\nconst a = 1;\n\nconst b = 2;\n```";
const PLAIN = "```\neins\n\ndrei\n```";
const inNotice = (before: string, after: string, text: string) => async (page: Page) => {
  await clickBefore(page, before, after);
  await page.keyboard.type(text);
};
const HEAD = "# Kopf\n\nEingang der Ware am Montag.";
const note = (...blocks: string[]) => [HEAD, ...blocks, "Letzte Zeile."].join("\n\n");
const IN_BLOCKS: [what: string, given: string, act: (page: Page) => Promise<void>, expected: string, saved?: string][] = [
  ...(
    [
      ["a data block with an empty line", DATA],
      ["a code block with an empty line", CODE],
      ["a named data block", `@zahlen\n${DATA}`],
      ["a list", "- Eins\n\n- Zwei"],
    ] as const
  ).flatMap(([what, block]) =>
    (["\n", "\n\n"] as const).map((gap): (typeof IN_BLOCKS)[number] => [
      `a notice ${gap === "\n" ? "directly " : ""}before ${what}`,
      note(`${NOTICE}${gap}${block}`),
      inNotice("Im Kasten ", "steht", "Hallo du"),
      note(NOTICE, "Hallo du", block),
    ]),
  ),
  [
    "a data block at the end of the note",
    `${HEAD}\n\n${NOTICE}\n\n${DATA}`,
    inNotice("B", "udget", "Hallo du"),
    `${HEAD}\n\n${NOTICE}\n\n${DATA}\n\nHallo du`,
  ],
  [
    "the name of a table",
    note(NOTICE, "@preise", "| A | B |\n| --- | --- |\n| 1 | 2 |"),
    inNotice("pre", "ise", "Hallo du"),
    note(NOTICE, "@preise", "| A | B |\n| --- | --- |\n| 1 | 2 |", "Hallo du"),
  ],
  [
    "a line of code that is gone",
    note(NOTICE, PLAIN.replace("eins\n", "eins\nzwei\n")),
    inNotice("zw", "ei", "Hallo du"),
    note(NOTICE, PLAIN, "Hallo du"),
    note(NOTICE, PLAIN),
  ],
  [
    "two clicks into one notice",
    note(NOTICE),
    async (page) => {
      await inNotice("Im Kasten ", "steht", "Hallo")(page);
      await inNotice("Im ", "Kasten", "Welt")(page);
    },
    note(NOTICE, "Hallo", "Welt"),
  ],
  [
    "two clicks into one notice, and one into a line between them",
    note(NOTICE, DATA),
    async (page) => {
      await inNotice("Im Kasten ", "steht", "Hallo")(page);
      await inNotice("Eingang der ", "Ware", "neuen ")(page);
      await inNotice("Im ", "Kasten", "Welt")(page);
    },
    note(NOTICE, "Hallo", "Welt", DATA).replace("der Ware", "der neuen Ware"),
  ],
  [
    "two rows of a table that are gone, and the end of the line above it",
    note(NOTICE, "| A | B |\n| --- | --- |\n| eins | 1 |\n| zwei | 2 |\n| drei | 3 |"),
    async (page) => {
      await inNotice("zw", "ei", "Hallo")(page);
      await inNotice("ei", "ns", "Welt")(page);
      await clickBehind(page, "Letzte Zeile", ".");
      await page.keyboard.type(" Ja.");
    },
    note(NOTICE, "| A | B |\n| --- | --- |\n| drei | 3 |", "Hallo", "Welt").replace("Letzte Zeile.", "Letzte Zeile. Ja."),
    note(NOTICE, "| A | B |\n| --- | --- |\n| drei | 3 |"),
  ],
  [
    "the last line, and the notice before it that is gone",
    `${HEAD}\n\nLetzte Zeile.\n\n${NOTICE}\n\n- Eins\n- Zwei`,
    async (page) => {
      await inNotice("Zw", "ei", "Hallo")(page);
      await clickBehind(page, "Ein", "s");
      await page.keyboard.type(" Ja");
    },
    `${HEAD}\n\nLetzte Zeile.\n\n${NOTICE}\n\n- Eins Ja\n\nHallo`,
    `${HEAD}\n\nLetzte Zeile.\n\n${NOTICE}\n\n- Eins`,
  ],
  [
    "a second Enter in the last row of a table",
    note(NOTICE, "| A | B |\n| --- | --- |\n| eins | 1 |\n# Kapitel"),
    async (page) => {
      await clickBehind(page, "ein", "s");
      await press(page, "Enter", "Enter");
      await page.keyboard.type("Hallo du");
    },
    note(NOTICE, "| A | B |\n| --- | --- |\n| eins | 1 |\n|   |   |", "Hallo du", "# Kapitel"),
  ],
];
for (const [what, given, act, expected, saved] of IN_BLOCKS)
  test(`a paragraph of its own stands behind the block, and the next block stays whole: ${what}`, async () => {
    expect(await Promise.all(MOMENTS.map((moment) => written(moment, act, saved, given)))).toEqual([expected, expected]);
  }, 30_000);

const BLOCK_KINDS: [what: string, block: string, above?: string][] = [
  ["a formula with an empty line", "$$\na_1\n\n+ b\n$$"],
  ["a formula in brackets", "\\[\na_1\n\n+ b\n\\]"],
  ["a formula below a list", "$$\na_1\n\n+ b\n$$", "- Oben\n- Weg hier"],
  ["a formula below a quote", "$$\na_1\n\n+ b\n$$", "> Oben\n> Weg hier"],
  ["code with an empty line", PLAIN],
  ["a table", "| A | B |\n| --- | --- |\n| 1 | 2 |"],
  ["a quote", "> eins\n>\n> zwei"],
  ["a list", "- eins\n\n- zwei\n    - drei"],
  ["a notice", ":::info\nIm Kasten steht etwas.\n\nUnd mehr.\n:::"],
  ["a data block", DATA],
  ["a named table", "@preise\n| A | B |\n| --- | --- |\n| 1 | 2 |"],
];
for (const [what, block, above = "Satz oben.\nWeg hier"] of BLOCK_KINDS)
  test(`letters for a line that is gone never stand inside the block beside it: ${what}`, async () => {
    // One line directly above the block, and one directly below it.
    const given = note(`${above}\n${block}\nUnd dort`);
    const saved = given.replace(/\n.*Weg hier/, "").replace("\nUnd dort", "");
    const rows = (text: string) => text.split("\n").filter((line) => line);
    // The lower line first: beside the caret a block shows its source, and that moves only what stands below it.
    const act = async (page: Page) => {
      await inNotice("Und ", "dort", "Zweites Wort.")(page);
      await inNotice("Weg ", "hier", "Erstes Wort.")(page);
    };
    for (const now of await Promise.all(MOMENTS.map((moment) => written(moment, act, saved, given)))) {
      expect(now).toContain(`\n${block}\n`);
      expect(now).toContain("\n\nErstes Wort.\n\n");
      expect(now).toContain("\n\nZweites Wort.\n\n");
      expect(rows(now.replace("Erstes Wort.", "").replace("Zweites Wort.", ""))).toEqual(rows(saved));
    }
  }, 30_000);

const COPIED: [what: string, text: string][] = [
  ["a list", "- eins\n- zwei\n- drei"],
  ["a numbered list", "1. eins\n2. zwei"],
  ["indented code", "```js\nif (a) {\n    b();\n    c();\n}\n```"],
  ["a table", "| A | B |\n| --- | --- |\n| 1 | 2 |"],
  ["signs that the editor closes", 'f("a", [b, {'],
];
for (const [what, text] of COPIED)
  test(`pasted text is there exactly as copied, as in the finished editor: ${what}`, async () => {
    const { early, editor, late } = await typedEarlyAndLate(
      async (page) => {
        await clickBehind(page, "Nachher steht der Text unter der Tabelle", ".");
        await press(page, "Enter", "Enter");
        await paste(page, text);
        // The finished editor draws a table first, and keys that come sooner go astray there.
        if (what === "a table") return;
        await press(page, "Enter");
        await page.keyboard.type("Danach");
      },
      async (page) => {
        await page.evaluate((type) => window.dispatchEvent(new CustomEvent(type)), TOGGLE_RICH_MODE_EVENT);
        await page.locator(".cm-line").filter({ hasText: ":::" }).first().waitFor();
        await settle(page);
        return (await editorLines(page)).join("\n");
      },
    );
    expect(late).toContain(`Nachher steht der Text unter der Tabelle.\n\n${text}\n`);
    expect(early).toBe(late);
    expect(editor).toBe(late);
  }, 60_000);

test("only what is pasted is taken as copied, also when it is changed afterwards", async () => {
  const act = async (page: Page) => {
    await clickBehind(page, "Innen zwe", "i");
    await press(page, "Enter");
    await page.keyboard.type("Drei");
    await press(page, "Enter");
    await paste(page, "vier\n  fünf");
    await press(page, "Backspace", "ArrowUp", "End");
    await page.keyboard.type("!");
  };
  const expected = swap("    - Innen zwei\n", "    - Innen zwei\n    - Drei\n    - vier!\n  fün\n");
  expect(await Promise.all(MOMENTS.map((moment) => written(moment, act)))).toEqual([expected, expected]);
}, 30_000);

test("text pasted into a table cell stays in the cell", async () => {
  const act = async (page: Page) => {
    await clickBehind(page, "Dübe", "l");
    await paste(page, " eins\nzwei | drei");
  };
  const expected = swap("Dübel", "Dübel eins zwei \\| drei");
  expect(await Promise.all(MOMENTS.map((moment) => written(moment, act)))).toEqual([expected, expected]);
}, 30_000);

for (const [from, to] of [
  [844, 390],
  [390, 844],
] as const)
  test(`letters stay at the clicked word when the width changes: ${from} to ${to} px`, async () => {
    const text = await written("the early view", async (page) => {
      await page.setViewportSize({ width: from, height: 1600 });
      await clickBefore(page, "Eingang der Ware am ", "Montag");
      await page.keyboard.type("NEU ");
      await page.setViewportSize({ width: to, height: 1600 });
    });
    expect(text).toBe(swap("Montag", "NEU Montag"));
  }, 30_000);

for (const moment of MOMENTS)
  test(`the page says so when access ended before the typed text could be added: ${moment}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity", (route) => route.fulfill({ status: 403, json: { message: "Forbidden" } }));
      if (moment !== MOMENTS[0]) await takeOver();
      await clickBefore(page, "Nachher ", "steht");
      await page.keyboard.type("immer ");
      if (moment === MOMENTS[0]) await takeOver();
      read();
      await page.getByText("The text you typed before could not be added.").first().waitFor();
      expect(await page.locator(FIELD).count()).toBe(0);
      expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
      await clickBefore(page, "Nachher ", "steht");
      await page.keyboard.type("mehr");
      expect(await page.locator(FIELD).count()).toBe(0);
      expect(await page.locator(".cm-content").textContent()).toContain("Nachher steht");
    } finally {
      await page.close();
    }
  }, 30_000);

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
    expect(await Promise.all(MOMENTS.map((moment) => written(moment, act, undefined, given)))).toEqual([expected, expected]);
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
/** What the editor of the page holds. What differs from a given text is taken back first. */
const noteText = (page: Page, given?: string) =>
  page.evaluate((given) => {
    const { view } = (document.querySelector(".cm-content") as Element & { cmTile: { view: import("@codemirror/view").EditorView } })
      .cmTile;
    const now = view.state.doc.toString();
    if (given === undefined || now === given) return now;
    const shorter = Math.min(now.length, given.length);
    let from = 0;
    while (from < shorter && now[from] === given[from]) from++;
    let same = 0;
    while (same < shorter - from && now.at(-1 - same) === given.at(-1 - same)) same++;
    view.dispatch({ changes: { from, to: now.length - same, insert: given.slice(from, given.length - same) } });
    return view.state.doc.toString();
  }, given);
/** What every row of the note shows, and where. */
const rowsOf = (page: Page) =>
  page.evaluate(() => {
    const rows = document.querySelectorAll(".cm-content > *, #notebook-note-preview [data-line]");
    return [...rows].map((row) => `${Math.round(row.getBoundingClientRect().top)} ${row.textContent}`).join("\n");
  });
for (const selected of [false, true])
  for (const width of [1440, 390])
    test(`a click anywhere on the note goes to the same letter in every state of the page: ${width} px${selected ? ", with a word selected before" : ""}`, async () => {
      serverState.given = EVERY_BLOCK;
      serverState.snapshot = snapshot(EVERY_BLOCK);
      const open = async (state: string) => {
        const page = await browser.newPage({ viewport: { width, height: 2400 } });
        try {
          const { takeOver, read } = await openHeld(page, "given&parity");
          const points = await gridOf(page);
          if (state !== MOMENTS[0]) await takeOver();
          if (state === FINISHED_EDITOR) {
            read();
            await page.locator(WRITABLE).waitFor();
          }
          await settle(page);
          let drawn = "";
          // The clicked block may show its source: the next point counts from the page at rest.
          const rest = async (after: string) => {
            const { x, y } = await pointAt(page, "Letzter ", "Absatz");
            await page.mouse.click(x, y);
            for (let tries = 0; tries < 200 && drawn && (await rowsOf(page)) !== drawn; tries++) await page.waitForTimeout(20);
            if (drawn) expect(await rowsOf(page), `at rest after ${after}`).toBe(drawn);
            if (selected) await page.mouse.dblclick(x + 4, y);
          };
          await rest("nothing");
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
            await rest(`${x}, ${y}`);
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
        // and in some places moves no caret. The letters are kept there.
        const kept =
          one === two &&
          one !== "nowhere" &&
          (block
            ? one!.endsWith(", alone")
            : ["nowhere", "where the caret was"].includes(three!) || (one!.includes("cell") && !three!.includes("cell")));
        return kept || (one === two && one === three)
          ? []
          : [`${Math.round(x)},${Math.round(y * 10) / 10}${block ? " block" : ""}: ${one} | ${two} | ${three}`];
      });
      expect(early!.points.length).toBeGreaterThan(30);
      expect(differ).toEqual([]);
    }, 150_000);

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

/** The same numbers in every run. */
const chance = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
};
// The note has only small letters, so every typed sign can be found again.
const BLOCKS = [":::data\nbudget: zzzz\n\nab: z\n:::", "```js\nlet ab = z;\n\nlet bc = z;\n```"];
const SMALL = WARE.replace(":::\n\n:::data\nbudget: 5000\n:::", [":::", ...BLOCKS].join("\n"))
  .toLowerCase()
  .replaceAll(/[0-9]/g, "z");
/** The words of the notice: nothing can be typed there, so each text gets a paragraph behind it. */
const NOTICE_WORDS = ["kasten", "steht", "etwas"];
const WORDS = [...new Set(SMALL.match(/[a-zäöü]{4,}/g))].filter(
  (word) => SMALL.split(word).length === 2 && !["info", "data", "budget"].includes(word),
);
/** One person clicks, types and presses keys before the editor is ready, and another one changes the note. */
const round = async (seed: number) => {
  const random = chance(seed);
  const one = <T>(all: readonly T[]) => all[Math.floor(random() * all.length)]!;
  const lines = SMALL.split("\n");
  const signs = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"];
  const steps: string[] = [];
  let saved = [...lines];
  const number = one([2, 6, 7, 8, 10, 12, 13, 14]);
  const change = one(["nothing", "add", "delete", "word", "table"]);
  if (change === "add") saved.splice(one([4, 10, 12, 16]), 0, "ganz neuer satz.", "");
  if (change === "delete") saved.splice(number, 1);
  if (change === "word") saved[number] = lines[number]!.replace(/[a-zäöü]{4,}/, "anderes");
  if (change === "table") saved = saved.filter((line) => !line.startsWith("|"));
  steps.push(change === "delete" || change === "word" ? `${change} "${lines[number]}"` : change);

  const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
  const errors = pageErrors(page);
  const problems: string[] = [];
  // What the same keys leave in a plain text field of the browser: the page itself is not asked what was typed.
  const plain = await browser.newPage();
  await plain.setContent("<body></body>");
  const texts: { word: string; text: string }[] = [];
  const newText = async (word: string) => {
    await endText();
    texts.push({ word, text: "" });
    await plain.evaluate(() => {
      const field = document.createElement("textarea");
      field.wrap = "off";
      document.body.replaceChildren(field);
      field.focus();
    });
  };
  const endText = async () => {
    const last = texts.at(-1);
    if (last) last.text = await plain.locator("textarea").inputValue();
  };
  // The rounds run side by side, and each has its own other person.
  await page.routeWebSocket(/\/ws/, () => {});
  let selected = "";
  const act = async () => {
    for (let left = 2 + Math.floor(random() * 6); left > 0; left--) {
      let step = one(["click", "type", "type", "type", "key", "key", "Enter", "select"]);
      if (step === "select" && selected) step = "click";
      const focused = await page.evaluate((field) => !!document.activeElement?.matches(field), FIELD);
      if (step === "select" || step === "click" || !focused) {
        const word = one(WORDS);
        const inside = Math.floor(random() * word.length);
        const { x, y } = await pointAt(page, word.slice(0, inside), word.slice(inside));
        steps.push(`${step === "select" ? step : "click"} "${word}" at ${inside}`);
        if (step === "select") await page.mouse.dblclick(x, y);
        else await page.mouse.click(x, y);
        await newText(word);
        if (step === "click") continue;
        // The editor shows the sign of a heading once it is clicked, and WebKit then selects that sign.
        if (step === "select") selected = await page.evaluate(() => document.getSelection()!.toString().trim());
      }
      if (step === "key" || step === "Enter") {
        const keys = ["Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Shift+ArrowLeft"];
        const key = step === "Enter" ? step : one(keys);
        steps.push(key);
        await page.keyboard.press(key);
        await plain.keyboard.press(key);
      } else {
        const text = signs.splice(0, 1 + Math.floor(random() * 4)).join("") + one(["", " "]);
        steps.push(`type "${text}"`);
        await page.keyboard.type(text);
        await plain.keyboard.type(text);
      }
    }
  };
  let held: string[] = [];
  let now = "";
  try {
    const { takeOver, read } = await openHeld(page, "given&parity", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, durable: { ...body.durable, state: snapshot(saved.join("\n")) } } });
    });
    if (random() < 0.7) await act();
    await takeOver();
    await settle(page);
    steps.push("the editor stands there");
    if (random() < 0.6) await act();
    await endText();
    held = texts.map(({ text }) => text);
    read();
    await page.locator(WRITABLE).waitFor();
    await page.locator(FIELD).waitFor({ state: "detached", timeout: 5_000 });
    await settle(page);
    now = await markdownOf(page);
    problems.push(...errors);
    const typed = [...held.join("").replaceAll(/\s/g, "")].sort().join("");
    if ([...now.replaceAll(/[^A-Z0-9]/g, "")].sort().join("") !== typed) problems.push("letters are lost or doubled");
    for (const line of held.join("\n").split("\n")) if (!now.includes(line.trim())) problems.push(`not together: "${line}"`);
    for (const block of BLOCKS) if (!now.includes(block)) problems.push(`not whole any more: "${block}"`);
    const behind = texts.filter(({ word, text }) => NOTICE_WORDS.includes(word) && text.trim()).map(({ text }) => now.indexOf(text.trim()));
    if (behind.some((at, index) => at < (behind[index - 1] ?? 0))) problems.push("two texts for one notice are in another order");
    const small = (text: string) => text.replaceAll(/[^a-zäöü#]/g, "");
    const all = small(saved.join("\n"));
    if (small(now) !== all && !(selected && small(now) === all.replace(selected, ""))) problems.push("text of the note is gone");
    const rows = now.split("\n");
    const changed = saved.filter((line) => line.trim() && !rows.includes(line));
    // An Enter goes on in the next line, or in the cell below.
    const typedLines = held.filter((text) => text).flatMap((text) => text.split("\n"));
    if (changed.length > typedLines.length) problems.push(`too many lines changed: ${changed.join(" / ")}`);
  } catch (error) {
    problems.push(String(error));
  } finally {
    await Promise.all([page.close(), plain.close()]);
  }
  return problems.length ? [{ seed, steps, held, problems, now }] : [];
};
/** Raise it for a longer search. */
const ROUNDS = 24;
/** The seeds that found something before, and the first ones. */
const SEEDS = [...new Set([34, 66, 159, ...Array.from({ length: ROUNDS }, (_, index) => index + 1)])];
test(`every typed letter is in the note once and no text of others is gone, in ${SEEDS.length} rounds of chance`, async () => {
  serverState.given = SMALL;
  const seeds = SEEDS.values();
  const failed: object[] = [];
  const work = async () => {
    for (const seed of seeds) failed.push(...(await round(seed)));
  };
  await Promise.all([work(), work(), work(), work()]);
  expect(failed).toEqual([]);
}, 300_000);

test("nothing is kept in a note that the person may only read", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver } = await openEarly(page, "parity&readonly");
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("Unsinn");
    expect(await page.locator("textarea").count()).toBe(0);
    await takeOver();
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("Unsinn");
    await settle(page);
    expect(await page.locator(FIELD).count()).toBe(0);
    expect(await page.locator(".cm-content").textContent()).not.toContain("Unsinn");
    expect(await page.evaluate(() => document.activeElement!.closest(".cm-content") === null)).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

/**
 * What an input method does. Chromium takes the calls of a real one. WebKit offers no way to run one from outside, so
 * its field gets the same events in Safari's order.
 */
const inputMethod = async (page: Page) => {
  if (browser.browserType().name() === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    return {
      compose: (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }),
      commit: (text: string) => cdp.send("Input.insertText", { text }),
    };
  }
  let composed = "";
  const put = (text: string, end: boolean) => {
    const start = composed === "";
    const length = composed.length;
    composed = end ? "" : text;
    return page.evaluate(
      ({ text, start, length, end }) => {
        const field = document.activeElement;
        if (!(field instanceof HTMLTextAreaElement)) throw new Error("No field takes the composition");
        if (start) field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        field.setRangeText(text, field.selectionEnd - length, field.selectionEnd, "end");
        const inputType = end ? "insertFromComposition" : "insertCompositionText";
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, isComposing: true, data: text }));
        if (!end) return;
        field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
        // The key that ends a composition comes after it in Safari.
        field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", keyCode: 229 }));
      },
      { text, start, length, end },
    );
  };
  return { compose: (text: string) => put(text, false), commit: (text: string) => put(text, true) };
};

for (const [place, before, after] of PLACES)
  test(`a composition that begins in the early view goes on when the editor is ready: ${place}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity&anew");
      const { compose, commit } = await inputMethod(page);
      await clickBefore(page, before, after);
      await page.keyboard.type("a ");
      await compose("に");
      await takeOver();
      await compose("にほ");
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      // The text shows while it is composed, and the input method keeps its field.
      const seen = () => page.locator(".cm-content").evaluate((content) => (content as HTMLElement).innerText.replaceAll("\u00a0", " "));
      expect(await seen()).toContain(`${before}a にほ${after}`);
      await compose("にほんご");
      await settle(page);
      expect(await seen()).toContain(`${before}a にほんご${after}`);
      await commit("日本語");
      await page.locator(FIELD).waitFor({ state: "detached" });
      await page.keyboard.type("! ");
      await settle(page);
      const caret = await atCaret(page);
      expect(caret?.before.endsWith(`${before}a 日本語! `), JSON.stringify(caret)).toBe(true);
      expect(caret?.text.endsWith(`${before}a 日本語! ${after}`), JSON.stringify(caret)).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

/** What another person does to "Wir kaufen Brot am Markt." while a word is composed behind "Brot". */
type Edit = (text: Parameters<Parameters<typeof serverState.someoneEdits>[0]>[0], at: number) => void;
/** Two texts at one place: the one with the lower number stands first. */
const insertAs =
  (client: number, words: string, further = 0): Edit =>
  (text, at) => {
    text.doc!.clientID = client;
    text.insert(at + further, words);
  };
const FIRST = 1;
const LAST = 2 ** 32 - 1;
const BESIDE: [what: string, edits: Edit[], expected: string][] = [
  ["directly before it", [insertAs(FIRST, ", Milch"), insertAs(FIRST, " und Tee", 7)], "Brot, Milch und Tee日本 am Markt."],
  ["directly behind it", [insertAs(LAST, ", Milch"), insertAs(LAST, " und Tee", 7)], "Brot日本, Milch und Tee am Markt."],
  ["on both sides", [insertAs(LAST, " heute"), insertAs(FIRST, ", Milch")], "Brot, Milch日本 heute am Markt."],
  ["further up in the line", [insertAs(FIRST, "frisches ", -4)], "frisches Brot日本 am Markt."],
  ["and deletes the word before it", [(text, at) => text.delete(at - 4, 4)], "日本 am Markt."],
  ["and deletes the word behind it", [(text, at) => text.delete(at, 3)], "Brot日本 Markt."],
];
for (const [what, edits, expected] of BESIDE)
  test(`a composition leaves alone what another person writes meanwhile: ${what}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const line = "Wir kaufen Brot am Markt.";
      serverState.given = note(line);
      const { takeOver, read } = await openHeld(page, "given&parity");
      serverState.snapshot = snapshot(serverState.given);
      const { compose, commit } = await inputMethod(page);
      const nobody = () => {};
      serverState.someoneEdits = nobody;
      await clickBefore(page, "Wir kaufen Brot", " am");
      await compose("に");
      await takeOver();
      read();
      await page.locator(WRITABLE).waitFor();
      await page.locator(".cm-line").filter({ hasText: "Brotに am" }).waitFor();
      // The composed text is the first edit, and the page connects with it.
      while (serverState.someoneEdits === nobody) await page.waitForTimeout(20);
      for (const [index, edit] of edits.entries()) {
        const before = await noteText(page);
        serverState.someoneEdits((text) => edit(text, serverState.given.indexOf(" am Markt")));
        for (let tries = 0; tries < 100 && (await noteText(page)) === before; tries++) await page.waitForTimeout(20);
        await compose(["にほ", "にほん"][index]!);
        await settle(page);
      }
      await commit("日本");
      await page.locator(FIELD).waitFor({ state: "detached" });
      await settle(page);
      expect(await noteText(page)).toBe(note(`Wir kaufen ${expected}`));
    } finally {
      await page.close();
    }
  }, 30_000);

test("a dead key waits for its letter while the editor takes over", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("Caf");
    await page.evaluate(() =>
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Dead", code: "Equal" })),
    );
    await takeOver();
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    // The letters before it are there already, and the accent has not lost its field.
    expect((await editorLines(page)).some((line) => line.startsWith("Nachher Cafsteht"))).toBe(true);
    expect(await page.evaluate((field) => document.activeElement!.matches(field), FIELD)).toBe(true);
    await page.keyboard.insertText("é");
    await page.locator(FIELD).waitFor({ state: "detached" });
    await page.keyboard.type(" ");
    await settle(page);
    expect(await atCaret(page)).toEqual({ text: "Nachher Café steht der Text unter der Tabelle.", before: "Nachher Café " });
  } finally {
    await page.close();
  }
}, 30_000);

const SELECTIONS: Record<string, [select: (page: Page) => Promise<void>, expected: string]> = {
  "a double click": [
    async (page) => {
      const { x, y } = await pointAt(page, "Nachher steht der ", "Text");
      await page.mouse.dblclick(x + 5, y);
    },
    "Nachher steht der neu unter der Tabelle.",
  ],
  "a double click in a table cell": [
    async (page) => {
      const { x, y } = await pointAt(page, "Hochregal ", "zuerst");
      await page.mouse.dblclick(x + 5, y);
    },
    "Hochregal neu prüfen",
  ],
  "a triple click": [
    async (page) => {
      const { x, y } = await pointAt(page, "Nachher ", "steht der Text");
      await page.mouse.click(x, y, { clickCount: 3 });
    },
    "neu",
  ],
  "a triple click in a list": [
    async (page) => {
      const { x, y } = await pointAt(page, "Letzter ", "Punkt");
      await page.mouse.click(x, y, { clickCount: 3 });
    },
    "neu",
  ],
  "a drag": [
    async (page) => {
      const from = await pointAt(page, "Erster ", "Punkt");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 300, from.y, { steps: 5 });
      await page.mouse.up();
    },
    "Erster neu",
  ],
};
for (const [how, [select, expected]] of Object.entries(SELECTIONS))
  test(`typing replaces what was selected, as in the finished editor: ${how}`, async () => {
    const { early, editor, late } = await typedEarlyAndLate(
      async (page) => {
        await select(page);
        await page.keyboard.type("neu");
      },
      async (page) => ({
        caret: await atCaret(page),
        lines: await editorLines(page),
        cells: await page.locator(".cm-content .k2b-ste-cell").allTextContents(),
      }),
    );
    expect(JSON.stringify(late)).toContain(expected);
    expect(early).toEqual(late);
    expect(editor).toEqual(late);
  }, 60_000);

test("typing replaces a table cell selected with a triple click", async () => {
  const { early, editor } = await typedEarlyAndLate(
    async (page) => {
      const { x, y } = await pointAt(page, "Früh", "schicht");
      await page.mouse.click(x, y, { clickCount: 3 });
      await page.keyboard.type("neu");
    },
    (page) => page.locator(".cm-content .k2b-ste-cell").allTextContents(),
  );
  // Not compared with the finished editor: in WebKit that one puts the letters before the cell's text.
  expect(early).toContain("neu");
  expect(early).not.toContain("Frühschicht");
  expect(editor).toEqual(early);
}, 60_000);

for (const early of [true, false])
  test(`text selected after typing stays selected, and the letters are there: ${early ? "the early view" : "the editor"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      if (!early) await takeOver();
      await settle(page);
      await clickBefore(page, "Nachher ", "steht");
      await page.keyboard.type("immer ");
      const { x, y } = await pointAt(page, "Erster ", "Punkt");
      await page.mouse.dblclick(x + 5, y);
      const selected = () => page.evaluate(() => document.getSelection()!.toString().trim());
      expect(await selected()).toBe("Punkt");
      if (early) await takeOver();
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      expect(await editorLines(page)).toContain("Nachher immer steht der Text unter der Tabelle.");
      expect(await selected()).toBe("Punkt");
    } finally {
      await page.close();
    }
  }, 30_000);

test("letters stay at the place that was clicked when they were typed", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await clickBefore(page, "Zweite Zeile", " im Zitat");
    await page.keyboard.type("n");
    await clickBefore(page, "Früh", "schicht");
    await page.keyboard.type("jahrs");
    await clickBefore(page, "Quel", "le: ");
    await page.keyboard.type("lenangabe | Quel");
    await takeOver();
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("immer ");
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    const text = await page.locator(".cm-content").evaluate((content) => (content as HTMLElement).innerText);
    expect(text).toContain("Zweite Zeilen im Zitat");
    expect(text).toContain("Frühjahrsschicht");
    expect(text).toContain("Quellenangabe | Quelle: ");
    expect(await atCaret(page)).toEqual({ text: "Nachher immer steht der Text unter der Tabelle.", before: "Nachher immer " });
  } finally {
    await page.close();
  }
}, 30_000);

for (const [change, saved, expected] of [
  [
    "text above and in the clicked line",
    parityMarkdown
      .replace("Vorher ein Absatz", "Ein neuer Absatz.\n\nNoch einer.\n\nVorher ein Absatz")
      .replace("Nachher steht", "Danach und nachher steht"),
    /^Danach und nachher steht immer der Text unter der Tabelle\.$/,
  ],
  ["the clicked line is gone", parityMarkdown.replace("Nachher steht der Text unter der Tabelle.\n\n", ""), /^immer $/],
] as const)
  test(`letters keep their place when another person changed the note since: ${change}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      serverState.snapshot = snapshot(saved);
      await clickBefore(page, "Nachher steht ", "der Text");
      await page.keyboard.type("im");
      await takeOver();
      const entry = (await editorLines(page)).find((line) => line.includes("Erster Punkt"));
      await page.keyboard.type("mer ");
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      const lines = await editorLines(page);
      expect(lines.filter((line) => line.includes("immer"))).toEqual([expect.stringMatching(expected)]);
      expect((await atCaret(page))?.before.endsWith("immer ")).toBe(true);
      expect(entry).toContain("Erster Punkt");
      expect(lines).toContain(entry!);
    } finally {
      await page.close();
    }
  }, 30_000);

test("the editor leaves the focus in a field chosen since, and nothing typed there lands in the note", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.id = "other";
      field.style.cssText = "position:fixed;top:0;left:0";
      document.body.append(field);
    });
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("immer ");
    await page.locator("#other").click();
    await page.keyboard.type("suche");
    await takeOver();
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    await page.keyboard.type("n");
    expect(await page.locator("#other").inputValue()).toBe("suchen");
    const text = await page.locator(".cm-content").textContent();
    expect(text).toContain("Nachher immer steht");
    expect(text).not.toContain("suche");
  } finally {
    await page.close();
  }
}, 30_000);

test("Tab goes on from the clicked place, and shortcuts reach the page", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    await openEarly(page, "parity");
    await page.evaluate(() => {
      document.addEventListener("keydown", (event) => {
        if (event.key === "k" && event.ctrlKey && !event.defaultPrevented) document.body.dataset.shortcut = "";
      });
    });
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.press("Control+k");
    expect(await page.evaluate(() => document.body.dataset.shortcut)).toBe("");
    // Not to the tag above it, which is the first thing in the note that Tab reaches.
    await page.keyboard.press("Tab");
    const next = await page.evaluate(() => {
      const row = [...document.querySelectorAll("[data-line]")].find((line) => line.textContent!.startsWith("Nachher"))!;
      const { activeElement } = document;
      return !!activeElement?.closest("[data-line]") && row.compareDocumentPosition(activeElement) === Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(next).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`nothing moves with a click, typed letters and pasted text, also far down the note: ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const { takeOver, read } = await openHeld(page, "long&parity");
      await clickBefore(page, "Zeile 5: Wir ", "sammeln");
      await page.keyboard.type("x");
      await paste(page, "y");
      await page.locator(FIELD).waitFor({ state: "attached" });
      await page.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port) => {
        port.scrollTop = 1500;
      });
      await settle(page);
      const before = await rowsOnScreen(page);
      await takeOver();
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      const after = await rowsOnScreen(page);
      expect(before.length).toBeGreaterThan(3);
      expect(differences(before, after)).toEqual([]);
      await page.locator(".cm-content").evaluate((content) => {
        content.closest(".k2b-scroll-area")!.scrollTop = 0;
      });
      await settle(page);
      expect((await editorLines(page))[4]).toStartWith("Zeile 5: Wir xysammeln");
    } finally {
      await page.close();
    }
  }, 30_000);

for (const leaves of [false, true])
  test(`the page asks before it opens another note while letters still wait: ${leaves ? "leave" : "stay"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, reducedMotion: "reduce" });
    try {
      let read = () => {};
      const held = new Promise<void>((resolve) => {
        read = resolve;
      });
      await page.route("**/notes/note01/document*", async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(`${server.url.origin}/app/notebooks/book01/notes/note01`);
      await page.locator(".cm-content").waitFor();
      await settle(page);
      await clickBefore(page, "Wir halten ", "die Ergebnisse");
      await page.keyboard.type("immer ");
      await page.getByRole("link", { name: "Agenda" }).click();
      const dialog = page.getByRole("dialog");
      // The letters get a moment to arrive first.
      await dialog.waitFor({ timeout: 15_000 });
      if (leaves) {
        await dialog.getByRole("button", { name: "Leave", exact: true }).click();
        await page.waitForURL("**/note02");
        await page.locator(WRITABLE).waitFor();
        read();
        await settle(page);
        expect(await page.locator(".cm-content").textContent()).toContain("Agenda");
        expect(await page.locator(".cm-content").textContent()).not.toContain("immer");
        expect(await page.locator(FIELD).count()).toBe(0);
      } else {
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(new URL(page.url()).pathname).toEndWith("/note01");
        read();
        await page.locator(".cm-line").filter({ hasText: "Wir halten immer die Ergebnisse" }).waitFor();
      }
    } finally {
      await page.close();
    }
  }, 45_000);

for (const early of [true, false])
  test(`the browser asks before it reloads a note while letters still wait: ${early ? "the early view" : "the editor"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      await clickBefore(page, "Nachher ", "steht");
      await page.keyboard.type("immer ");
      if (!early) await takeOver();
      const asked = page.waitForEvent("dialog");
      // Playwright's WebKit closes a tab without the question.
      await page.evaluate(() => {
        setTimeout(() => location.reload());
      });
      const dialog = await asked;
      expect(dialog.type()).toBe("beforeunload");
      await dialog.dismiss();
      if (early) await takeOver();
      read();
      await page.locator(".cm-line").filter({ hasText: "Nachher immer steht" }).waitFor();
    } finally {
      await page.close();
    }
  }, 30_000);
