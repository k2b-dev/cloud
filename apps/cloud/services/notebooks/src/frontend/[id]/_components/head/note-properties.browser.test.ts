import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { NoteProperty } from "../../../../lib/note-properties";
import type { PublicNotebookWorkspaceEvent } from "../../../../lib/workspace-events";
import { NOW, type NotePage, pinPageClock, startNotePage } from "./note-page.browser-fixture";

setDefaultTimeout(60_000);

// The properties of a note on its own page: read and written in place, by mouse, finger and keyboard, by one and by two.
let site: Awaited<ReturnType<typeof startNotePage>>;
let browser: Browser;
beforeAll(async () => {
  site = await startNotePage();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  site?.stop();
});

const PROPERTIES: NoteProperty[] = [
  { key: "status", name: "Status", kind: "text" },
  { key: "price", name: "Price", kind: "euro" },
  { key: "share", name: "Share", kind: "percent" },
  { key: "due", name: "Due", kind: "date" },
  { key: "done", name: "Done", kind: "checkbox" },
  { key: "seats", name: "Seats", kind: "number" },
];
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const BODY =
  "# Harbour festival\n\nThe crew keeps the paths free.\n\n## Site\n\nStages\n\n## Crew\n\nTwelve people\n\n## Food\n\nSix stands\n";
const FULL = block("status: open", "price: 1234.5", "share: 12", "due: 2027-01-15", "done: true");
const festival: NotePage = { text: FULL + BODY, properties: PROPERTIES };

/** The fonts of a page that still loads: WebKit paints no frame before they are there, so `settled` would wait for ever. */
const fontsLoaded = (tab: Page) =>
  tab.evaluate(async () => {
    const text = document.body.innerText;
    await Promise.all(["16px Onest", "500 16px Onest", "600 16px Onest", "700 16px Onest"].map((font) => document.fonts.load(font, text)));
    await document.fonts.load("16px tabler-icons");
  });
const contextOf = (width: number) =>
  browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: "light",
  });
type Options = { held?: boolean };
const openTab = async (width: number, address: string, { held }: Options = {}) => {
  const context = await contextOf(width);
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  const errors = pageErrors(tab);
  await tab.addInitScript(pinPageClock, Date.parse(NOW));
  let release = () => {};
  if (held) {
    const gate = new Promise<void>((done) => {
      release = done;
    });
    await tab.route("**/harness.js", async (route) => {
      await gate;
      await route.continue();
    });
  }
  await tab.goto(address, { waitUntil: held ? "commit" : "load" });
  const ready = async () => {
    await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
    await settled(tab);
  };
  if (!held) await ready();
  return { tab, errors, release, ready, close: () => context.close() };
};
const open = (width: number, page: NotePage = festival, options?: Options) => openTab(width, site.serve(page), options);

const row = (tab: Page, key: string) => tab.locator(`.nb-head [data-nb-key="p:${key}"]`);
const value = (tab: Page, key: string) => tab.locator(`.nb-head [data-nb-value="${key}"]`);
const name = (tab: Page, key: string) => tab.locator(`.nb-head [data-nb-property="${key}"]`);
const field = (tab: Page) => tab.locator(".nb-prop-field");
const rows = (tab: Page) =>
  tab.locator(".nb-head .nb-prop[data-kind]").evaluateAll((all) => all.map((one) => one.getAttribute("data-nb-key")));
const values = () => Object.fromEntries(readProperties(site.text()).map((property) => [property.key, property.value]));
const until = async (holds: () => boolean) => {
  const deadline = performance.now() + 15_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error(`The note never got there: ${site.text().slice(0, 300)}`);
    await Bun.sleep(20);
  }
};
/** Opens the field of a property that the note has no value for: from its row, or as the toolbar's menu does it. */
const openEmpty = async (tab: Page, key: string, label: string) => {
  if ((await row(tab, key).count()) > 0) await value(tab, key).click();
  else {
    await tab.evaluate(() => window.dispatchEvent(new CustomEvent("notebooks.head.addProperty", { detail: {}, cancelable: true })));
    await tab.getByRole("button", { name: label, exact: true }).click();
  }
  await field(tab).waitFor();
};
const undo = (tab: Page) => tab.keyboard.press("ControlOrMeta+z");
const caret = (tab: Page) =>
  tab.evaluate(() => {
    const selection = getSelection();
    const line = selection?.anchorNode instanceof Element ? selection.anchorNode : selection?.anchorNode?.parentElement;
    return line?.closest(".cm-line")?.textContent ?? null;
  });
/** As the live message of the notebook does, after someone else changed its properties. */
const workspaceChanged = (tab: Page) =>
  tab.evaluate(() => {
    const event: PublicNotebookWorkspaceEvent = {
      v: 1,
      type: "workspace.invalidated",
      notebookId: "book01",
      reason: "bulk",
      scopes: ["properties"],
    };
    window.dispatchEvent(new CustomEvent("notebooks.workspace.event", { detail: { cursor: null, event, cover: () => {} } }));
  });

for (const width of [1440, 390])
  test(`${width}: the rows stand in the first HTML, and nothing moves when the editor takes over`, async () => {
    const { tab, errors, release, ready, close } = await open(width, festival, { held: true });
    try {
      await tab.locator("#notebook-note-preview .nb-head .nb-prop").first().waitFor();
      await fontsLoaded(tab);
      const boxes = () =>
        tab.evaluate(() => {
          const box = (text: string | null, { left, top, width, height }: DOMRect) => ({ text, box: [left, top, width, height] });
          const head = [...document.querySelectorAll(".nb-head .nb-prop, .nb-prop-name, .nb-prop-value, .nb-prop-add, .nb-contents")];
          // The words of the text around the rows: the preview and the editor draw them with other elements.
          const words = ["Harbour festival", "The crew keeps the paths free.", "Twelve people", "Six stands"];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const found = new Map<string, DOMRect>();
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent!.trim();
            if (!words.includes(text) || !node.parentElement?.closest("#notebook-note-preview, .cm-content")) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            found.set(text, range.getBoundingClientRect());
          }
          return [
            ...head.map((element) => box(element.textContent, element.getBoundingClientRect())),
            ...words.flatMap((text) => (found.has(text) ? [box(text, found.get(text)!)] : [])),
          ];
        });
      const before = await boxes();
      // The bar names the line of the caret, which starts in the title; a phone shows it only while someone writes.
      const style = tab
        .locator(".nb-room-words > :first-child, .nb-pill .k2-btn-label[data-reserve] > span:not([aria-hidden], .k2-hidden-text)")
        .first();
      if (width === 1440) expect(await style.innerText()).toBe("Heading 1");
      release();
      await ready();
      if (width === 1440) expect(await style.innerText()).toBe("Heading 1");
      const after = await boxes();
      expect(before.map(({ text }) => text)).toEqual(expect.arrayContaining(["Harbour festival", "Six stands"]));
      expect(after.map(({ text }) => text)).toEqual(before.map(({ text }) => text));
      after.forEach(({ text, box }, index) =>
        box.forEach((side, at) => expect(Math.abs(side - before[index]!.box[at]!), text ?? "").toBeLessThanOrEqual(1)),
      );
      expect(await tab.locator(".nb-head .nb-prop[data-kind]").allInnerTexts()).toEqual([
        expect.stringMatching(/Status\s+open/),
        expect.stringMatching(/Price\s+€1,234.50/),
        expect.stringMatching(/Share\s+12\s?%/),
        expect.stringMatching(/Due\s+\S/),
        expect.stringMatching(/Done/),
      ]);
      // The names have one width, and the formatted text says nothing of the block.
      expect(await name(tab, "status").evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBe(
        width === 390 ? 132 : 184,
      );
      expect(await tab.locator(".cm-content").innerText()).not.toMatch(/_properties|:::/);
      const contents = tab.locator(".nb-contents");
      if (width === 1440) {
        const [left, right] = [await tab.locator(".nb-props").boundingBox(), await contents.boundingBox()];
        expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
      }
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // Opening a note writes nothing.
      expect(site.text()).toBe(FULL + BODY);
      expect(errors).toEqual([]);
    } finally {
      release();
      await close();
    }
  });

test("a note without properties has no row and no block, and opens without a change", async () => {
  const { tab, close } = await open(1440, { text: BODY, properties: PROPERTIES });
  try {
    expect(await tab.locator(".nb-props").count()).toBe(0);
    expect(site.text()).toBe(BODY);
  } finally {
    await close();
  }
});

test("a click opens the value with its text, every kind is entered as people write it, and nothing moves", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    const line = () => tab.locator(".cm-line").nth(2).boundingBox();
    const before = await line();
    await value(tab, "status").click();
    // Typed at once after the click: the value is selected, so the word replaces it.
    await tab.keyboard.type("in progress");
    await settled(tab);
    expect(await line()).toEqual(before);
    await tab.keyboard.press("Enter");
    await until(() => values().status === "in progress");
    expect(await value(tab, "status").evaluate((element) => element === document.activeElement)).toBe(true);

    for (const [key, typed, stored, shown] of [
      ["price", "1,999.9", 1999.9, /€1,999.90/],
      ["share", "7.5 %", 7.5, /7.5\s?%/],
    ] as const) {
      await value(tab, key).click();
      await tab.keyboard.type(typed);
      // A press elsewhere keeps what was typed.
      await tab.locator(".cm-line").filter({ hasText: "Twelve people" }).click();
      await until(() => values()[key] === stored);
      expect(await value(tab, key).innerText()).toMatch(shown);
    }
    await value(tab, "done").click();
    await until(() => values().done === false);
    expect(await value(tab, "done").getAttribute("aria-checked")).toBe("false");

    // A date: typed in its panel, and picked in its calendar.
    await value(tab, "due").click();
    await tab.getByRole("textbox", { name: "Due" }).waitFor();
    await tab.keyboard.type("2027-02-03");
    await tab.keyboard.press("Enter");
    await until(() => values().due === "2027-02-03");

    // What does not fit stays as it was typed, and is marked.
    await value(tab, "price").click();
    await tab.keyboard.type("soon");
    await tab.keyboard.press("Enter");
    await until(() => values().price === "soon");
    expect(await row(tab, "price").getAttribute("data-unfit")).toBe("");
    expect(await value(tab, "price").getAttribute("aria-label")).toBe("Change Price: soon · Does not fit the kind Euro");

    // Escape leaves the value as it was.
    await value(tab, "status").click();
    await tab.keyboard.type("nonsense");
    await tab.keyboard.press("Escape");
    expect(await field(tab).count()).toBe(0);
    expect(values().status).toBe("in progress");
    expect(site.text().endsWith(BODY)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("undo takes back one value after the other and leads to the start, and redo brings them again", async () => {
  const { tab, close } = await open(1440);
  try {
    const start = site.text();
    await value(tab, "done").click();
    await until(() => values().done === false);
    await value(tab, "status").click();
    await tab.keyboard.type("closed");
    await tab.keyboard.press("Enter");
    await until(() => values().status === "closed");
    await tab.locator(".cm-line").filter({ hasText: "Six stands" }).click();
    await tab.keyboard.press("End");
    // At once, so that it is one step for undo.
    await tab.keyboard.insertText(" and a bar");
    await until(() => site.text().includes("Six stands and a bar"));
    const end = site.text();
    await undo(tab);
    await until(() => !site.text().includes("and a bar"));
    expect(values()).toMatchObject({ status: "closed", done: false });
    await undo(tab);
    await until(() => values().status === "open");
    await undo(tab);
    await until(() => site.text() === start);
    for (let step = 0; step < 3; step++) await tab.keyboard.press("ControlOrMeta+Shift+Z");
    await until(() => site.text() === end);
  } finally {
    await close();
  }
});

test("two people: both changes stay, one value ends the same for both, and undo leaves the other's alone", async () => {
  const first = await open(1440);
  const second = await openTab(1440, first.tab.url());
  try {
    const [one, two] = [first.tab, second.tab];
    await value(one, "status").click();
    await one.keyboard.type("from one");
    await value(two, "price").click();
    await two.keyboard.type("7");
    // Both let go in the same moment.
    await Promise.all([one.keyboard.press("Enter"), two.keyboard.press("Enter")]);
    await until(() => values().status === "from one" && values().price === 7);
    for (const tab of [one, two]) {
      await value(tab, "status").filter({ hasText: "from one" }).waitFor();
      await value(tab, "price").filter({ hasText: "7.00" }).waitFor();
    }

    // The same property at once: one value, the same on both sides, in one line.
    await value(one, "status").click();
    await one.keyboard.type("mine");
    await value(two, "status").click();
    await two.keyboard.type("yours");
    await Promise.all([one.keyboard.press("Enter"), two.keyboard.press("Enter")]);
    await until(() => ["mine", "yours"].includes(String(values().status)) && site.text().match(/^status:/gm)?.length === 1);
    await settled(one);
    await settled(two);
    await until(() => site.text().match(/^status:/gm)?.length === 1);
    const won = String(values().status);
    for (const tab of [one, two]) await value(tab, "status").filter({ hasText: won }).waitFor();

    // Undo takes back one's own price, and never the other person's word.
    await value(one, "status").click();
    await one.keyboard.type("last word");
    await one.keyboard.press("Enter");
    await value(two, "status").filter({ hasText: "last word" }).waitFor();
    await value(two, "price").focus();
    for (let step = 0; step < 3; step++) await undo(two);
    await until(() => values().price === 1234.5);
    expect(values().status).toBe("last word");
    expect(site.text().endsWith(BODY)).toBe(true);
    expect([...first.errors, ...second.errors]).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

test("the last value takes the block with it, and the first one brings it, also for two people at once", async () => {
  const first = await open(1440, { text: block("status: open") + BODY, properties: PROPERTIES });
  const second = await openTab(1440, first.tab.url());
  try {
    const [one, two] = [first.tab, second.tab];
    // One empties the only value while the other gives the note another one.
    await two.locator("[data-nb-add-property]").click();
    await two.getByRole("button", { name: "Seats", exact: true }).click();
    await field(two).waitFor();
    await two.keyboard.type("40");
    await value(one, "status").click();
    await one.keyboard.press("Backspace");
    await Promise.all([one.keyboard.press("Enter"), two.keyboard.press("Enter")]);
    await until(() => site.text() === block("seats: 40") + BODY);
    await value(one, "seats").click();
    await one.keyboard.press("Backspace");
    await one.keyboard.press("Enter");
    await until(() => site.text() === BODY);
    expect([...first.errors, ...second.errors]).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

test("a property renamed or deleted elsewhere shows at once, and what somebody types meanwhile is not lost", async () => {
  const { tab, close } = await open(1440);
  try {
    await value(tab, "status").click();
    await tab.keyboard.type("half a wo");
    site.define(PROPERTIES.map((property) => (property.key === "status" ? { ...property, name: "State" } : property)));
    await workspaceChanged(tab);
    await name(tab, "status").filter({ hasText: "State" }).waitFor();
    expect(site.text()).toBe(FULL + BODY);
    await tab.keyboard.type("rd");
    expect(await field(tab).inputValue()).toBe("half a word");

    site.define(PROPERTIES.filter(({ key }) => key !== "status"));
    await workspaceChanged(tab);
    await row(tab, "status").waitFor({ state: "detached" });
    // The words went where the note keeps them, and the page says so.
    await until(() => values().status === "half a word");
    await tab.getByText("Your value is still saved in the text of the note.").waitFor();
    expect(await rows(tab)).toEqual(["p:price", "p:share", "p:due", "p:done"]);
  } finally {
    await close();
  }
});

test("“+ Property” offers what this note does not show, then a new one, which every note can have", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    await tab.locator("[data-nb-add-property]").click();
    const offered = tab.locator(".nb-prop-panel .nb-prop-choices button");
    await offered.first().waitFor();
    expect(await offered.allInnerTexts()).toEqual([expect.stringContaining("Seats")]);
    await tab.getByRole("button", { name: "New property" }).click();
    const given = tab.getByRole("textbox", { name: "Name" });
    await given.waitFor();
    await tab.keyboard.type("STATUS");
    await tab.getByRole("button", { name: "Number", exact: true }).click();
    await tab.getByText("This notebook already has a property “STATUS”. Choose another name.").waitFor();
    await given.fill("Contact");
    await tab.getByRole("button", { name: "Text", exact: true }).click();
    // The new row takes what is typed right away; no note has changed so far.
    await field(tab).waitFor();
    expect(site.text()).toBe(FULL + BODY);
    expect(site.properties().at(-1)).toEqual({ key: "contact", name: "Contact", kind: "text" });
    await tab.keyboard.type("Ada Renz");
    await tab.keyboard.press("Enter");
    await until(() => values().contact === "Ada Renz");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("the menu of a name renames for every note, and asks with the number of notes before a kind or the property goes", async () => {
  const { tab, close } = await open(1440);
  try {
    await name(tab, "status").click();
    await tab.getByText("Name and kind apply in every note of this notebook.").waitFor();
    await tab.getByRole("textbox", { name: "Name" }).fill("State");
    await tab.keyboard.press("Enter");
    await name(tab, "status").filter({ hasText: "State" }).waitFor();
    expect(site.properties()[0]).toEqual({ key: "status", name: "State", kind: "text" });
    expect(site.text()).toBe(FULL + BODY);

    // The server counts the other notes, and the open one counts as it stands here.
    site.counts({ notes: 6, unfit: 1 });
    await name(tab, "status").click();
    await tab.getByRole("button", { name: "Number", exact: true }).click();
    await tab.getByText("2 notes have a value that does not fit the kind Number.").waitFor();
    await tab.getByRole("button", { name: "Change kind" }).click();
    await row(tab, "status").and(tab.locator("[data-unfit]")).waitFor();
    expect(await value(tab, "status").innerText()).toContain("open");

    await name(tab, "status").click();
    await tab.getByRole("button", { name: "Delete property" }).click();
    await tab.getByText("7 notes have a value in it.").waitFor();
    await tab.getByRole("button", { name: "Delete", exact: true }).click();
    await row(tab, "status").waitFor({ state: "detached" });
    // The value stays in the text, and shows again with the property.
    expect(site.text()).toBe(FULL + BODY);
    site.define(PROPERTIES);
    await workspaceChanged(tab);
    await value(tab, "status").filter({ hasText: "open" }).waitFor();
  } finally {
    await close();
  }
});

test("a value counts in both questions from the moment it is set, and one just taken away does not", async () => {
  const { tab, close } = await open(1440, { text: BODY, properties: PROPERTIES });
  try {
    const ask = async (button: string, text: string) => {
      await name(tab, "status").click();
      await tab.getByRole("button", { name: button, exact: true }).click();
      await tab.getByText(text).waitFor();
      await tab.getByRole("button", { name: "Cancel", exact: true }).click();
      await tab.getByText(text).waitFor({ state: "detached" });
    };
    await openEmpty(tab, "status", "Status");
    await tab.keyboard.type("soon");
    await tab.keyboard.press("Enter");
    await ask("Delete property", "1 note has a value in it.");
    await ask("Number", "1 note has a value that does not fit the kind Number.");
    // Whoever counts on the server leaves this note out, so that it never counts twice.
    const asked = site.calls.filter((call) => call.includes("/usage"));
    expect(asked).toHaveLength(2);
    for (const call of asked) expect(call).toContain("without=note01");
    await value(tab, "status").click();
    await tab.keyboard.press("Backspace");
    await tab.keyboard.press("Enter");
    await ask("Delete property", "No note has a value in it.");
  } finally {
    await close();
  }
});

test("undo leads to exactly the text from before: a value emptied, removed or given another kind, and a list", async () => {
  const text = `@_properties\n:::data\nstatus: open\nprice:\n  - 7\n  - 8\n\nshare:  12\ndone: true\n:::\n${BODY}`;
  const { tab, errors, close } = await open(1440, { text, properties: PROPERTIES });
  try {
    const empty = async (key: string) => {
      await value(tab, key).click();
      await tab.keyboard.press("ControlOrMeta+a");
      await tab.keyboard.press("Backspace");
      await tab.keyboard.press("Enter");
    };
    const removeHere = async (key: string) => {
      await name(tab, key).click();
      await tab.getByRole("button", { name: "Remove from this note", exact: true }).click();
    };
    const write = async (key: string) => {
      await value(tab, key).click();
      await tab.keyboard.press("ControlOrMeta+a");
      await tab.keyboard.type("5");
      await tab.keyboard.press("Enter");
    };
    for (const act of [empty, removeHere, write])
      for (const key of ["status", "price", "share"]) {
        await act(key);
        await until(() => site.text() !== text);
        const changed = site.text();
        await tab.locator(".cm-line").filter({ hasText: "Six stands" }).click();
        await undo(tab);
        await until(() => site.text() !== changed);
        expect(site.text()).toBe(text);
      }
    // All of them after each other, the last one with the whole block, and back.
    for (const key of ["status", "price", "share", "done"]) {
      await removeHere(key);
      await until(() => !(key in values()));
    }
    expect(site.text()).toBe(BODY);
    await tab.locator(".cm-line").filter({ hasText: "Six stands" }).click();
    for (const key of ["done", "share", "price", "status"]) {
      await undo(tab);
      await until(() => key in values());
    }
    expect(site.text()).toBe(text);

    // Another kind for the property changes no text, and undo still knows the value before.
    await write("status");
    await until(() => values().status === "5");
    await name(tab, "status").click();
    await tab.getByRole("button", { name: "Number", exact: true }).click();
    await until(() => site.properties()[0]!.kind === "number");
    await tab.locator(".cm-line").filter({ hasText: "Six stands" }).click();
    await undo(tab);
    await until(() => values().status === "open");
    expect(site.text()).toBe(text);
    await row(tab, "status").and(tab.locator("[data-unfit]")).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("the keyboard leads from the title through the rows into the text and back", async () => {
  const { tab, close } = await open(1440);
  try {
    await tab.locator(".cm-line").filter({ hasText: "Harbour festival" }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.press("ArrowDown");
    const focused = () =>
      tab.evaluate(() => document.activeElement?.getAttribute("data-nb-value") ?? document.activeElement?.className ?? "");
    expect(await focused()).toBe("status");
    await tab.keyboard.press("ArrowDown");
    expect(await focused()).toBe("price");
    // A letter starts a new value.
    await tab.keyboard.type("5");
    await tab.keyboard.press("Enter");
    await until(() => values().price === 5);
    expect(await focused()).toBe("price");
    for (let step = 0; step < 3; step++) await tab.keyboard.press("ArrowDown");
    expect(await focused()).toBe("done");
    await tab.keyboard.press("Space");
    await until(() => values().done === false);
    await tab.keyboard.press("ArrowDown");
    expect(await focused()).toContain("nb-prop-add");
    await tab.keyboard.press("ArrowDown");
    await tab.keyboard.press("ArrowDown");
    await tab.keyboard.type("Hello. ");
    await until(() => site.text().includes("Hello. "));
    expect(site.text()).toContain("# Harbour festival\n");
    await tab.keyboard.press("ArrowUp");
    await tab.keyboard.press("ArrowUp");
    expect(await focused()).toContain("nb-prop-add");
    for (let step = 0; step < 5; step++) await tab.keyboard.press("ArrowUp");
    await tab.keyboard.press("ArrowUp");
    expect(await caret(tab)).toContain("Harbour festival");
  } finally {
    await close();
  }
});

test("the caret and the keys never reach the block; the Markdown view shows it as it is stored", async () => {
  const { tab, close } = await open(1440);
  try {
    await tab.locator(".cm-line").filter({ hasText: "Harbour festival" }).click();
    await tab.keyboard.press("ControlOrMeta+Home");
    for (let step = 0; step < 4; step++) await tab.keyboard.press("Backspace");
    await tab.keyboard.press("ArrowUp");
    await tab.keyboard.press("ArrowLeft");
    await tab.keyboard.type("x");
    await until(() => site.text().startsWith(`${FULL}`) && site.text().includes("x"));
    expect(Object.keys(values())).toHaveLength(5);
    await tab.keyboard.press("ControlOrMeta+a");
    await tab.keyboard.type("Gone");
    await until(() => !site.text().includes("Stages"));
    expect(site.text()).toBe(`${FULL}Gone`);
  } finally {
    await close();
  }
  const source = await open(1440, { ...festival, mode: "source" });
  try {
    expect(await source.tab.locator(".cm-content").innerText()).toContain("status: open");
  } finally {
    await source.close();
  }
});

test("whoever comes to the text by keyboard from elsewhere on the page types into the title", async () => {
  const { tab, release, ready, close } = await open(1440, festival, { held: true });
  try {
    // A focus that is somewhere already stays there, so the editor sets no caret by itself.
    const elsewhere = tab.locator(".nb-book-link").first();
    await elsewhere.focus();
    release();
    await ready();
    await tab.locator(".cm-content").focus();
    await tab.keyboard.type("x");
    await until(() => site.text() !== FULL + BODY);
    expect(site.text().slice(0, FULL.length)).toBe(FULL);
    expect(site.text().slice(FULL.length).replace("x", "")).toBe(BODY);
  } finally {
    release();
    await close();
  }
});

test("a value set before the editor can write shows at once and reaches the text", async () => {
  const { tab, close } = await open(1440);
  try {
    site.connect(false);
    await value(tab, "done").click();
    expect(await value(tab, "done").getAttribute("aria-checked")).toBe("false");
    site.connect(true);
    await until(() => values().done === false);
  } finally {
    site.connect(true);
    await close();
  }
});

test("a reader sees the values and no button for writing", async () => {
  const context = await contextOf(1440);
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  try {
    await tab.goto(site.serve({ ...festival, as: "reader" }));
    await tab.locator(".cm-content .nb-prop").first().waitFor();
    expect(await tab.locator(".nb-head .nb-prop[data-kind]").allInnerTexts()).toHaveLength(5);
    expect(await tab.locator("[data-nb-value], [data-nb-property], [data-nb-add-property]").count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("390: a value is entered by finger, and the page stays as wide as the phone", async () => {
  const long = { key: "permit", name: "Permit of the harbour office", kind: "checkbox" } as const;
  const { tab, errors, close } = await open(390, {
    text: block("status: open", "price: 1234.5", "permit: true") + BODY,
    properties: [...PROPERTIES, long],
  });
  try {
    // A long name is cut off, and the values stand below each other.
    const lefts = await tab
      .locator(".nb-prop[data-kind] .nb-prop-value")
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().left));
    expect(lefts).toHaveLength(3);
    expect(new Set(lefts).size).toBe(1);
    await value(tab, "status").tap();
    await tab.keyboard.type("a longer status that needs more than one line of a phone");
    expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await tab.keyboard.press("Enter");
    await until(() => String(values().status).startsWith("a longer status"));
    await name(tab, "price").tap();
    await tab.getByText("Name and kind apply in every note of this notebook.").waitFor();
    await settled(tab);
    const room = await tab.locator(".nb-prop-panel input").evaluate((input) => {
      const { left, right } = input.getBoundingClientRect();
      return Math.min(left, innerWidth - right);
    });
    expect(room).toBeGreaterThanOrEqual(8);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

for (const delay of [50, 200, 1000])
  test(`${delay} ms under way: what one person writes at the very start stays, and the other's first value stays above it`, async () => {
    let body = "Harbour festival\n\nThe crew keeps the paths free.\n";
    const first = await open(1440, { text: body, properties: PROPERTIES });
    const second = await openTab(1440, first.tab.url());
    try {
      const [one, two] = [first.tab, second.tab];
      site.delay(delay);
      /** The words of the text as a tab draws them, without the other person's caret and its name. */
      const shown = (tab: Page) =>
        tab.locator(".cm-content > .cm-line").evaluateAll((lines) =>
          lines
            .map((line) => {
              const words = line.cloneNode(true) as Element;
              for (const extra of words.querySelectorAll('[contenteditable="false"], [class*="cursor" i], [class*="caret" i]'))
                extra.remove();
              return words.textContent!.replace(/^# |[\u200b\u2060\ufeff]/g, "").trim();
            })
            .join("\n")
            .trim(),
        );
      const toStart = async () => {
        await two.locator(".cm-content > .cm-line").first().click();
        await two.keyboard.press("ControlOrMeta+Home");
      };
      const paste = (text: string) =>
        two.evaluate((text) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", text);
          document
            .querySelector(".cm-content")!
            .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
        }, text);
      let seed = 7822 + delay;
      const random = (below: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % below;
      };
      // What the second person does at the top of the note, and what the note says then.
      const acts: (() => Promise<{ act: () => Promise<void>; after: string; give?: () => void }>)[] = [
        async () => ({ act: () => two.keyboard.type("ab "), after: `ab ${body}` }),
        async () => ({ act: () => paste("Two lines\nfrom elsewhere "), after: `Two lines\nfrom elsewhere ${body}` }),
        async () => ({
          act: async () => {
            await two.keyboard.type("New title");
            await two.keyboard.press("Enter");
          },
          after: `New title\n${body}`,
        }),
        async () => {
          const word = /^\S+ /.exec(body)![0];
          // A step of its own for undo, apart from what came before.
          await two.waitForTimeout(600);
          for (let index = 0; index < word.length; index++) await two.keyboard.press("Shift+ArrowRight");
          await two.keyboard.press("Delete");
          await until(() => site.text() === body.slice(word.length));
          await one.waitForTimeout(delay + 50);
          return { act: () => undo(two), after: body };
        },
        async () => {
          // As a page template: it comes into a note without any text.
          await two.keyboard.press("ControlOrMeta+a");
          await two.keyboard.press("Delete");
          await until(() => site.text() === "");
          await one.waitForTimeout(delay + 50);
          const template = "# Plan\n\nWho brings what\n\nWhen we meet\n";
          // A note without any text offers no property, so the value comes from elsewhere, such as the command line.
          const give = () => site.write((content) => content.insert(0, block(`status: round ${rounds.length - 1}`)));
          return { act: () => paste(template), after: template, give };
        },
      ];
      const rounds = delay < 1000 ? [0, 1, 2, 3, 0, 1, 2, 3, 4] : [0, 1, 2, 3, 4];
      for (const [round, kind] of rounds.entries()) {
        await toStart();
        const { act, after, give } = await acts[kind]!();
        if (!give) {
          await openEmpty(one, "status", "Status");
          await one.keyboard.type(`round ${round}`);
        }
        // Both in the time in which neither sees the other, in either order.
        const [early, late] = [random(delay), random(delay)];
        await Promise.all([
          one.waitForTimeout(early).then(() => (give ? give() : one.keyboard.press("Enter"))),
          two.waitForTimeout(late).then(act),
        ]);
        const wanted = block(`status: round ${round}`) + after;
        await until(() => site.text() === wanted);
        for (const tab of [one, two])
          await value(tab, "status")
            .filter({ hasText: `round ${round}` })
            .waitFor();
        // Nobody has anything left to put right.
        await one.waitForTimeout(2 * delay + 100);
        expect(site.text()).toBe(wanted);
        for (const tab of [one, two]) expect(await shown(tab)).toBe(after.replace(/^# /, "").trim());
        body = after;
        await value(one, "status").click();
        await one.keyboard.press("Backspace");
        await one.keyboard.press("Enter");
        await until(() => site.text() === body);
        await row(two, "status").waitFor({ state: "detached" });
      }
      expect([...first.errors, ...second.errors]).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
  }, 150_000);

test("a block below somebody's letters goes back to the top also when whoever gave the value has left", async () => {
  const text = "Harbour festival\n\nTwelve people!\n";
  const first = await open(1440, { text: text.replace("!", ""), properties: PROPERTIES });
  const second = await openTab(1440, first.tab.url());
  try {
    // Who writes anywhere in the note is connected, and sees what the others write.
    await second.tab.locator(".cm-line").filter({ hasText: "Twelve people" }).click();
    await second.tab.keyboard.press("End");
    await second.tab.keyboard.type("!");
    await until(() => site.text() === text);
    // A value from elsewhere, such as the command line, that comes in behind the first letters of both.
    await first.tab.locator(".cm-content > .cm-line").first().click();
    await first.tab.keyboard.press("ControlOrMeta+Home");
    await first.tab.keyboard.type("ab ");
    await until(() => site.text() === `ab ${text}`);
    site.write((content) => content.insert(3, block("status: open")));
    const wanted = `${block("status: open")}ab ${text}`;
    const deadline = performance.now() + 15_000;
    while (site.text() !== wanted && performance.now() < deadline)
      for (const { tab } of [first, second]) {
        expect(await tab.locator(".cm-content").innerText()).not.toContain("_properties");
        await tab.waitForTimeout(50);
      }
    expect(site.text()).toBe(wanted);
    for (const { tab } of [first, second]) await value(tab, "status").filter({ hasText: "open" }).waitFor();
    expect([...first.errors, ...second.errors]).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

test("random edits by mouse and keyboard, in the rows and in the text, end at the start with undo", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    const start = site.text();
    // A fixed series, so a run that fails can be repeated.
    let seed = 7822;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let step = 0; step < 40; step++) {
      const before = site.text();
      const act = random(6);
      if (act === 0) await value(tab, "done").click();
      else if (act === 1) {
        const key = ["status", "price", "share"][random(3)]!;
        if ((await row(tab, key).count()) === 0) continue;
        await value(tab, key).click();
        await tab.keyboard.type(["11", "x y", "soon", "4.5"][random(4)]!);
        await tab.keyboard.press("Enter");
      } else if (act === 2) {
        const key = ["status", "price", "share"][random(3)]!;
        if (!(key in values())) continue;
        await value(tab, key).click();
        await tab.keyboard.press("ControlOrMeta+a");
        await tab.keyboard.press("Backspace");
        await tab.keyboard.press("Enter");
      } else if (act === 3) {
        const key = ["due", "price", "share"][random(3)]!;
        if (!(key in values())) continue;
        await name(tab, key).click();
        await tab.getByRole("button", { name: "Remove from this note", exact: true }).click();
      } else {
        await tab
          .locator(".cm-line")
          .filter({ hasText: ["Twelve people", "Stages"][random(2)]! })
          .first()
          .click();
        await tab.keyboard.press("End");
        await tab.keyboard.type(` ${step}`);
      }
      if (act !== 1) await until(() => site.text() !== before);
      // Each step is its own for undo, as for somebody who looks up in between.
      await tab.waitForTimeout(20);
    }
    expect(site.text()).not.toBe(start);
    await tab.locator(".cm-line").filter({ hasText: "Six stands" }).click();
    for (let step = 0; step < 80 && site.text() !== start; step++) {
      await undo(tab);
      await tab.waitForTimeout(30);
    }
    await until(() => site.text() === start);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("in a note of 1,000 lines a key shows within a frame, and a value opens within 50 ms", async () => {
  const long = Array.from({ length: 1000 }, (_, index) =>
    index % 25 === 0 ? `## Part ${index / 25 + 1}` : `Line ${index + 1} of the plan.`,
  );
  const { tab, close } = await open(1440, { text: `${FULL}# Plan\n\n${long.join("\n")}\n`, properties: PROPERTIES });
  try {
    await tab.locator(".cm-line").filter({ hasText: "Line 2 of the plan." }).click();
    await tab.keyboard.press("End");
    await settled(tab);
    // What the page computes for a key, without the browser's own way there and the wait for its frame.
    const spent = await tab.evaluate(async () => {
      const middle = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)]!;
      const keys: number[] = [];
      for (let index = 0; index < 30; index++) {
        const from = performance.now();
        document.execCommand("insertText", false, "x");
        keys.push(performance.now() - from);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const opens: number[] = [];
      for (let index = 0; index < 10; index++) {
        const from = performance.now();
        document.querySelector<HTMLElement>('.nb-head [data-nb-value="status"]')!.click();
        if (!document.querySelector(".nb-prop-field")) throw new Error("The value did not open with the press");
        document.querySelector(".nb-prop-field")!.getBoundingClientRect();
        opens.push(performance.now() - from);
        document.querySelector(".nb-prop-field")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { key: middle(keys), open: middle(opens) };
    });
    console.log(`${browserName}: a key ${spent.key.toFixed(1)} ms, a value ${spent.open.toFixed(1)} ms`);
    expect(spent.key).toBeLessThan(16);
    expect(spent.open).toBeLessThan(50);
  } finally {
    await close();
  }
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the rows, the field and the panels pass the accessibility rules`, async () => {
    const { tab, close } = await open(1440, {
      ...festival,
      text: block("status: open", "price: soon", "due: 2027-01-15", "done: true") + BODY,
    });
    const axe = await Bun.file(
      Bun.resolveSync("axe-core/axe.min.js", new URL("../../../../../../../../../packages/ui/", import.meta.url).pathname),
    ).text();
    const check = async (selector = ".nb-head") => {
      await settled(tab);
      const violations = await tab.evaluate(async (selector) => {
        type Axe = { run: (context: string, options: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
        const result = await (window as Window & { axe?: Axe }).axe!.run(selector, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return result.violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(" ")}`);
      }, selector);
      expect(violations).toEqual([]);
    };
    try {
      await tab.addScriptTag({ content: axe });
      if (theme === "dark") await tab.evaluate(() => document.documentElement.classList.add("dark"));
      await check();
      await value(tab, "status").click();
      await check();
      await tab.keyboard.press("Escape");
      await name(tab, "status").click();
      await tab.locator(".nb-prop-panel").waitFor();
      await check(".nb-prop-panel");
    } finally {
      await close();
    }
  });
