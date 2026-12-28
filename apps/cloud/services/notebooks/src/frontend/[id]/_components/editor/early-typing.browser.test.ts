import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { NOTE_PREVIEW_ID } from "./note-preview";
import {
  collectErrors,
  comments,
  differences,
  openEarly,
  parityMarkdown,
  rowsOnScreen,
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
const openHeld = async (page: Page, query: string, saved?: string) => {
  let read = () => {};
  const held = new Promise<void>((resolve) => {
    read = resolve;
  });
  await page.route("**/notes/note01/document*", async (route) => {
    await held;
    if (saved === undefined) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, durable: { ...body.durable, state: snapshot(saved) } } });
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

test("a click beside, below and between the words goes where the editor puts it", async () => {
  // Beside the end of a line, an empty line, below the last line.
  const places = async (page: Page) => {
    const text = await pointAt(page, "", "Unter dem Kasten");
    const last = await pointAt(page, "", "Ende der Notiz.");
    return [
      { x: text.x + 500, y: text.y },
      { x: text.x + 200, y: text.y + 26 },
      { x: last.x + 300, y: last.y + 120 },
    ];
  };
  const open = async (index: number, early: boolean) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1800 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      if (!early) {
        await takeOver();
        read();
        await page.locator(WRITABLE).waitFor();
        await settle(page);
      }
      const { x, y } = (await places(page))[index]!;
      await page.mouse.click(x, y);
      await page.keyboard.type("so");
      if (early) {
        await takeOver();
        read();
        await page.locator(WRITABLE).waitFor();
      }
      await settle(page);
      return { caret: await atCaret(page), lines: await editorLines(page) };
    } finally {
      await page.close();
    }
  };
  for (const index of [0, 1, 2]) {
    const finished = await open(index, false);
    expect(finished.caret?.before.endsWith("so")).toBe(true);
    expect(await open(index, true)).toEqual(finished);
  }
}, 60_000);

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

test("Enter, Backspace and signs do in a list what they do in the editor, and Undo takes them back", async () => {
  const { early, late } = await typedEarlyAndLate(
    async (page) => {
      await clickBefore(page, "Erster ", "Punkt");
      await press(page, "Backspace", "Backspace", "End");
      await page.keyboard.type(" (neu) und [so");
      await press(page, "Enter");
      await page.keyboard.type("Zwei  ");
      await press(page, "Backspace", "Backspace", "Backspace", "Enter");
      await page.keyboard.type("Weg");
      // An empty entry gives up its sign, then its line. Escape and F keys write nothing.
      await press(page, "Enter", "Backspace", "Escape", "F9", "ArrowUp");
      await page.keyboard.type("!");
    },
    async (page) => ({ caret: await atCaret(page), lines: await editorLines(page) }),
  );
  expect(early).toEqual(late);
  expect(JSON.stringify(early)).toContain("ErstePunkt (neu) und [so");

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
      // The finished editor puts the caret at the end of a cell, wherever the click was.
      const { x, y } = await pointAt(page, "Monta", "g");
      await page.mouse.click(x + 12, y);
      await press(page, "Backspace");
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
  "a click with Shift": [
    async (page) => {
      await clickBefore(page, "Nachher ", "steht");
      await page.keyboard.down("Shift");
      await clickBefore(page, "Text ", "unter der Tabelle");
      await page.keyboard.up("Shift");
    },
    "Nachher neuunter der Tabelle.",
  ],
  "select all": [
    async (page) => {
      await clickBefore(page, "Nachher ", "steht");
      await press(page, "ControlOrMeta+a");
    },
    "neu",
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
      const { takeOver, read } = await openHeld(page, "parity", saved);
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
  test(`nothing moves with a click and typed letters, also far down the note: ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const { takeOver, read } = await openHeld(page, "long&parity");
      await clickBefore(page, "Zeile 5: Wir ", "sammeln");
      await page.keyboard.type("x");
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
      expect((await editorLines(page))[4]).toStartWith("Zeile 5: Wir xsammeln");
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
