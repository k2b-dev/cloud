import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { DatabaseRow } from "../../../../lib/database-block";
import type { NoteProperty } from "../../../../lib/note-properties";
import type { PublicNotebookWorkspaceEvent } from "../../../../lib/workspace-events";
import { NOW, type NotePage, pinPageClock, startNotePage } from "../head/note-page.browser-fixture";

setDefaultTimeout(60_000);

// The notes below a note as a table in its text, on the note's own page: by mouse, finger and keyboard.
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
  { key: "due", name: "Due", kind: "date" },
  { key: "done", name: "Done", kind: "checkbox" },
  { key: "seats", name: "Seats", kind: "number" },
  { key: "owner", name: "Owner", kind: "text" },
];
const row = (id: string, title: string, values: Record<string, string | number | boolean> = {}): DatabaseRow => ({
  id,
  title,
  icon: null,
  locked: false,
  values: Object.entries(values).map(([key, value]) => ({ key, value })),
});
const ROWS: DatabaseRow[] = [
  { ...row("boat01", "Boat", { status: "open", price: 12.5, due: "2027-01-15", done: true }), icon: "emoji:⛵" },
  row("sail01", "Sail", { status: "sent", price: 1234.5 }),
  row("rope01", "Rope", { price: 3 }),
  { ...row("oars01", "Oars", { status: "paid" }), locked: true },
  row("flag01", "Flag"),
];
const blockOf = (...columns: string[]) => `:::database\ncolumns: ${columns.join(", ")}\n:::`;
const textWith = (...columns: string[]) => `# Harbour orders\n\nWhat we still need.\n\n${blockOf(...columns)}\n\nAsk the crew first.\n`;
const ALL = ["status", "price", "due", "done"];
const orders: NotePage = { text: textWith(...ALL), properties: PROPERTIES, rows: ROWS };
const many = (count: number): NotePage => ({
  ...orders,
  rows: Array.from({ length: count }, (_, index) =>
    row(`r${String(index).padStart(5, "0")}`, `Order ${index + 1}`, { status: "open", price: index + 0.5, done: index % 2 === 0 }),
  ),
});

const open = async (width = 1440, page: NotePage = orders, held = false) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: "light",
  });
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
  await tab.goto(site.serve(page), { waitUntil: held ? "commit" : "load" });
  const ready = async () => {
    await tab.locator(page.as ? ".cm-content .nb-db" : '.cm-content[contenteditable="true"] .nb-db').waitFor();
    if (!page.as) await tab.locator(".nb-db-field").waitFor({ state: "attached" });
    await settled(tab);
  };
  if (!held) await ready();
  return { tab, errors, release, ready, close: () => context.close() };
};

const cell = (tab: Page, note: string, key: string) => tab.locator(`.cm-content .nb-db [data-note="${note}"] > [data-k="${key}"]`);
const TITLE = "$title";
const field = (tab: Page) => tab.locator(".nb-db-field");
/** Beside the words, where a press chooses and does not follow a link. */
const press = async (tab: Page, note: string, key: string) => {
  // settled: a person presses what stands there at this moment, also while an answer is on its way, and that is the subject.
  const box = (await cell(tab, note, key).boundingBox())!;
  await tab.mouse.click(box.x + box.width - (key === TITLE ? 45 : 8), box.y + box.height / 2);
};
const chosen = (tab: Page) =>
  tab.evaluate(() => {
    const at = document.querySelector<HTMLElement>(".nb-db [data-cur]");
    return at && [at.parentElement!.dataset.note, at.dataset.k];
  });
const editing = (tab: Page) => field(tab).evaluate((element) => element.hasAttribute("data-open"));
const stored = (id: string): Record<string, unknown> | undefined => {
  const found = site.rows().find((other) => other.id === id);
  return found && { title: found.title, ...Object.fromEntries(found.values.map(({ key, value }) => [key, value])) };
};
const until = async (holds: () => boolean | Promise<boolean>, what = "It") => {
  const deadline = performance.now() + 10_000;
  while (!(await holds())) {
    if (performance.now() > deadline) throw new Error(`${what} never came: ${JSON.stringify(site.rows().slice(0, 6))}\n${site.text()}`);
    await Bun.sleep(20);
  }
};
const titles = (tab: Page) => tab.locator(".cm-content .nb-db .nb-db-link").allInnerTexts();
const heads = (tab: Page) => tab.locator(".cm-content .nb-db th").allInnerTexts();
const undo = (tab: Page) => tab.keyboard.press("ControlOrMeta+z");
const redo = (tab: Page) => tab.keyboard.press("ControlOrMeta+Shift+z");
/** As the live message of the notebook does after someone else changed a note. */
const changedElsewhere = (tab: Page) =>
  tab.evaluate(() => {
    const event: PublicNotebookWorkspaceEvent = {
      v: 1,
      type: "workspace.invalidated",
      notebookId: "book01",
      reason: "bulk",
      scopes: ["tree"],
    };
    window.dispatchEvent(new CustomEvent("notebooks.workspace.event", { detail: { cursor: null, event, cover: () => {} } }));
  });

for (const width of [1440, 390])
  test(`${width}: the table stands in the first HTML, and nothing moves when the editor takes over`, async () => {
    const { tab, errors, release, ready, close } = await open(width, orders, true);
    try {
      await tab.locator("#notebook-note-preview .nb-db tbody tr").nth(4).waitFor();
      await tab.evaluate(async () => {
        const text = document.body.innerText;
        await Promise.all(["16px Onest", "500 16px Onest", "600 16px Onest"].map((font) => document.fonts.load(font, text)));
        await document.fonts.load("16px tabler-icons");
      });
      const boxes = () =>
        tab.evaluate(() =>
          [...document.querySelectorAll(".nb-db, .nb-db-bar, .nb-db th, .nb-db td[data-k], .nb-db-plus, .nb-db-add")].map((element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            return { text: element.textContent, box: [left, top, width, height] };
          }),
        );
      const before = await boxes();
      release();
      await ready();
      const after = await boxes();
      expect(after.map(({ text }) => text)).toEqual(before.map(({ text }) => text));
      after.forEach(({ text, box }, index) =>
        box.forEach((side, at) => expect(Math.abs(side - before[index]!.box[at]!), text ?? "").toBeLessThanOrEqual(1)),
      );
      const size = await tab.evaluate(() => {
        const table = document.querySelector(".cm-content .nb-db")!;
        const scroll = table.querySelector(".nb-db-scroll")!;
        const box = table.getBoundingClientRect();
        return {
          claimed: Number((table as HTMLElement).dataset.height),
          height: Math.round(box.height),
          right: Math.round(box.right),
          first: Math.round(table.querySelector("th")!.getBoundingClientRect().width),
          rows: [...table.querySelectorAll("tbody tr")].map((one) => one.getBoundingClientRect().height),
          sideways: document.documentElement.scrollWidth > innerWidth,
          down: scroll.scrollHeight > scroll.clientHeight,
        };
      });
      // A scroll bar below the table can add its own height.
      expect(size.height - size.claimed).toBeGreaterThanOrEqual(0);
      expect(size.height - size.claimed).toBeLessThanOrEqual(16);
      expect(new Set(size.rows)).toEqual(new Set([37]));
      if (width === 390) expect(size.first).toBe(196);
      expect(size.sideways).toBe(false);
      expect(size.down).toBe(false);
      expect(await tab.locator(".cm-content .nb-db-what").innerText()).toBe("Database: every row is a note below “Harbour orders”");
      expect(await heads(tab)).toEqual(["Title", "Status", "Price", "Due", "Done"]);
      expect(await titles(tab)).toEqual(["Boat", "Sail", "Rope", "Oars", "Flag"]);
      expect(await cell(tab, "sail01", "price").innerText()).toBe("€1,234.50");
      // Opening a note changes nothing in it.
      expect(site.text()).toBe(orders.text);
      expect(site.calls.filter((call) => !call.startsWith("GET") && call.includes("/database"))).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      release();
      await close();
    }
  });

test("the keys are those of a table in the text", async () => {
  const { tab, errors, close } = await open();
  try {
    await press(tab, "sail01", "status");
    expect(await chosen(tab)).toEqual(["sail01", "status"]);
    expect(await editing(tab)).toBe(false);
    // The letter that is typed at once replaces the value; Enter saves and goes down.
    await tab.keyboard.type("waiting");
    expect(await editing(tab)).toBe(true);
    await tab.keyboard.press("Enter");
    expect(await chosen(tab)).toEqual(["rope01", "status"]);
    expect(await cell(tab, "sail01", "status").innerText()).toBe("waiting");
    await until(() => stored("sail01")?.status === "waiting");

    // Enter opens the cell with its value, Escape leaves it as it was.
    await tab.keyboard.press("ArrowUp");
    await tab.keyboard.press("Enter");
    expect(await field(tab).inputValue()).toBe("waiting");
    await tab.keyboard.type(" long");
    await tab.keyboard.press("Escape");
    expect(await cell(tab, "sail01", "status").innerText()).toBe("waiting");
    expect(await chosen(tab)).toEqual(["sail01", "status"]);

    // Tab goes through the cells and into the next row, Shift+Tab back.
    await tab.keyboard.press("Tab");
    await tab.keyboard.type("7,5");
    await tab.keyboard.press("Tab");
    expect(await chosen(tab)).toEqual(["sail01", "due"]);
    for (const expected of [
      ["sail01", "done"],
      ["rope01", TITLE],
      ["rope01", "status"],
    ]) {
      await tab.keyboard.press("Tab");
      expect(await chosen(tab)).toEqual(expected);
    }
    await tab.keyboard.press("Shift+Tab");
    await tab.keyboard.press("Shift+Tab");
    expect(await chosen(tab)).toEqual(["sail01", "done"]);

    // Space and Enter turn a box; Delete empties a cell.
    await tab.keyboard.press("Space");
    await until(() => stored("sail01")?.done === true);
    await tab.keyboard.press("Enter");
    await until(() => stored("sail01")?.done === false);
    await tab.keyboard.press("Delete");
    await until(() => stored("sail01")?.done === undefined);
    await tab.keyboard.press("Home");
    expect(await chosen(tab)).toEqual(["sail01", TITLE]);
    await tab.keyboard.press("End");
    expect(await chosen(tab)).toEqual(["sail01", "done"]);
    await tab.keyboard.press("ControlOrMeta+ArrowUp");
    expect(await chosen(tab)).toEqual(["boat01", "done"]);

    // A date that is typed is read as people write it.
    await tab.keyboard.press("ArrowLeft");
    await tab.keyboard.type("tomorrow");
    await tab.keyboard.press("Enter");
    await until(() => stored("boat01")?.due === "2026-11-21");

    // A locked note can be chosen and read, and takes nothing.
    await press(tab, "oars01", "status");
    await tab.keyboard.type("x");
    await tab.keyboard.press("Enter");
    expect(await editing(tab)).toBe(false);
    expect(stored("oars01")?.status).toBe("paid");

    // Escape goes from the table to the text below it.
    await tab.keyboard.press("Escape");
    await tab.keyboard.type("Now: ");
    await until(() => site.text().includes("Now: "));
    expect(site.text()).toContain(`${blockOf(...ALL)}\n`);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("a click chooses, a second one opens, a date opens its calendar, a box turns, and a title is a link", async () => {
  const { tab, errors, close } = await open();
  try {
    await press(tab, "boat01", "status");
    await press(tab, "boat01", "status");
    expect(await editing(tab)).toBe(true);
    await tab.keyboard.type("!");
    // A press elsewhere saves.
    await press(tab, "rope01", "price");
    await until(() => stored("boat01")?.status === "open!");

    await cell(tab, "rope01", "done").locator(".nb-db-box").click();
    await until(() => stored("rope01")?.done === true);

    await press(tab, "rope01", "due");
    await press(tab, "rope01", "due");
    const day = tab.getByRole("dialog", { name: "Due" }).getByRole("textbox", { name: "Due" });
    await day.fill("+14");
    await day.press("Enter");
    await until(() => stored("rope01")?.due === "2026-12-04");
    await until(async () => (await chosen(tab))?.join() === "rope01,due", "The chosen cell");
    // The same press that closes the calendar does not open it again, and one in the text keeps the caret there.
    await press(tab, "rope01", "due");
    await day.waitFor();
    await press(tab, "rope01", "due");
    await day.waitFor({ state: "detached" });
    await press(tab, "rope01", "due");
    await day.waitFor();
    await tab.locator(".cm-line", { hasText: "Ask the crew" }).click();
    await day.waitFor({ state: "detached" });
    await until(async () => (await chosen(tab)) === null, "The text");
    expect(stored("rope01")?.due).toBe("2026-12-04");

    // Beside the title it is written, on the title it is opened.
    await press(tab, "sail01", TITLE);
    await press(tab, "sail01", TITLE);
    expect(await field(tab).inputValue()).toBe("Sail");
    await tab.keyboard.type("Main sail");
    await tab.keyboard.press("Enter");
    await until(() => stored("sail01")?.title === "Main sail");
    expect(await cell(tab, "sail01", TITLE).locator("a").getAttribute("href")).toBe("/app/notebooks/book01/notes/sail01?mode=write");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("390: a date, a column and a row open as a sheet by finger, one after the other", async () => {
  const { tab, errors, close } = await open(390, { ...orders, text: textWith("due", "status") });
  try {
    const sheet = (name: string) => tab.getByRole("dialog", { name });
    await cell(tab, "rope01", "due").tap();
    await until(async () => (await chosen(tab))?.join() === "rope01,due", "The chosen cell");
    expect(await sheet("Due").count()).toBe(0);
    await cell(tab, "rope01", "due").tap();
    const day = sheet("Due").getByRole("textbox", { name: "Due" });
    await day.fill("+14");
    await day.press("Enter");
    await until(() => stored("rope01")?.due === "2026-12-04");
    await sheet("Due").waitFor({ state: "detached" });
    await until(async () => (await chosen(tab))?.join() === "rope01,due", "The chosen cell");

    await tab.locator(".cm-content .nb-db th").getByRole("button", { name: "Due" }).tap();
    await tab.getByRole("button", { name: "Move right" }).tap();
    await until(() => site.text().includes(blockOf("status", "due")));
    await tab.getByRole("button", { name: "Move right" }).waitFor({ state: "detached" });

    await tab.locator('.cm-content .nb-db [data-note="sail01"] .nb-db-dots').tap();
    await tab.getByRole("button", { name: "Rename" }).tap();
    await until(() => editing(tab), "The open title");
    expect(await field(tab).inputValue()).toBe("Sail");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
test("New adds one note at the end with its title open, also when it is pressed twice, and undo takes it back", async () => {
  const { tab, errors, close } = await open();
  try {
    const release = site.holdRows();
    const add = tab.locator(".cm-content .nb-db-new");
    await add.click();
    await add.click();
    await tab.locator(".cm-content .nb-db-add").click();
    release();
    await until(() => site.rows().length === 6);
    await until(() => editing(tab), "The open title");
    expect(await chosen(tab)).toEqual(["new005", TITLE]);
    expect(await field(tab).inputValue()).toBe("Untitled note");
    await tab.keyboard.type("Anchor");
    await tab.keyboard.press("Tab");
    await until(() => stored("new005")?.title === "Anchor");
    expect(site.rows()).toHaveLength(6);
    expect(await chosen(tab)).toEqual(["new005", "status"]);

    await undo(tab);
    await until(() => stored("new005")?.title === "Untitled note");
    await undo(tab);
    await until(() => site.rows().length === 5);
    await until(async () => (await titles(tab)).length === 5, "The table without the row");
    // Tab behind the last cell adds a row too.
    await press(tab, "flag01", "done");
    await tab.keyboard.press("Tab");
    await until(() => site.rows().length === 6);
    await until(() => editing(tab), "The open title");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("columns stand in the text by key: one of the notebook, a new one, another order, and one that is removed", async () => {
  const { tab, errors, close } = await open(1440, { ...orders, text: textWith("status") });
  try {
    const plus = tab.locator(".cm-content .nb-db-plus");
    await plus.click();
    await tab.getByRole("button", { name: "Price", exact: true }).click();
    await until(() => site.text().includes(blockOf("status", "price")));
    await until(async () => (await heads(tab)).join() === "Title,Status,Price", "The new column");

    await plus.click();
    await tab.getByRole("button", { name: "New property" }).click();
    await tab.getByRole("textbox", { name: "Name" }).fill("Harbour");
    await tab.getByRole("button", { name: "Date", exact: true }).click();
    await until(() => site.text().includes(blockOf("status", "price", "harbour")));
    expect(site.properties().at(-1)).toEqual({ key: "harbour", name: "Harbour", kind: "date" });
    // No note got a value.
    expect(site.rows()).toEqual(ROWS);

    const head = (name: string) => tab.locator(".cm-content .nb-db th").getByRole("button", { name });
    await head("Harbour").click();
    await tab.getByRole("button", { name: "Move left" }).click();
    await until(() => site.text().includes(blockOf("status", "harbour", "price")));
    await head("Status").click();
    await tab.getByRole("button", { name: "Remove column" }).click();
    await until(() => site.text().includes(blockOf("harbour", "price")));
    await tab.getByText("The values of “Status” stay in the notes.", { exact: true }).waitFor();
    expect(site.rows()).toEqual(ROWS);

    await tab.locator(".cm-line", { hasText: "Ask the crew" }).click();
    await undo(tab);
    await until(() => site.text().includes(blockOf("status", "harbour", "price")));
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("a change that does not arrive shows the old value, says why and can be tried again", async () => {
  const { tab, close } = await open();
  try {
    site.refuseRows({ status: 403, message: "This note is locked." });
    await press(tab, "boat01", "status");
    await tab.keyboard.type("lost");
    await tab.keyboard.press("Enter");
    await tab.getByText("Value not saved").waitFor();
    await tab.getByText("This note is locked.").waitFor();
    expect(await cell(tab, "boat01", "status").innerText()).toBe("open");
    site.refuseRows(undefined);
    await tab.getByRole("button", { name: "Try again" }).click();
    await until(() => stored("boat01")?.status === "lost");
    await until(async () => (await cell(tab, "boat01", "status").innerText()) === "lost", "The value");

    await tab.route("**/database/rows", (route) => route.abort());
    await tab.locator(".cm-content .nb-db-new").click();
    await tab.getByText("Note not created").waitFor();
    await tab.getByText("The server could not be reached.").waitFor();
    await tab.unroute("**/database/rows");
    await tab.getByRole("button", { name: "Try again" }).last().click();
    await until(() => site.rows().length === 6);
  } finally {
    await close();
  }
});

test("what others change shows without a reload, no row moves under somebody who types, and undo leaves their value", async () => {
  const { tab, errors, close } = await open();
  try {
    await press(tab, "rope01", "status");
    await tab.keyboard.type("mine");
    await tab.keyboard.press("Enter");
    await until(() => stored("rope01")?.status === "mine");
    await press(tab, "rope01", "status");
    await press(tab, "rope01", "status");
    await tab.keyboard.type(" and");
    await settled(tab);
    const before = await cell(tab, "rope01", "status").boundingBox();
    // The first row goes, and another one gets a value.
    site.putRows(
      site
        .rows()
        .slice(1)
        .map((one) => (one.id === "flag01" ? row("flag01", "Flag", { status: "theirs" }) : one)),
    );
    await changedElsewhere(tab);
    await until(async () => (await cell(tab, "flag01", "status").innerText()) === "theirs", "The value of the other person");
    await settled(tab);
    expect(await cell(tab, "rope01", "status").boundingBox()).toEqual(before);
    expect(await field(tab).inputValue()).toBe("mine and");
    await tab.keyboard.press("Enter");
    await until(async () => (await titles(tab)).join() === "Sail,Rope,Oars,Flag", "The new order");
    await until(() => stored("rope01")?.status === "mine and");

    site.putRows(site.rows().map((one) => (one.id === "rope01" ? row("rope01", "Rope", { status: "theirs" }) : one)));
    await changedElsewhere(tab);
    await until(async () => (await cell(tab, "rope01", "status").innerText()) === "theirs", "The value of the other person");
    await press(tab, "sail01", "price");
    await undo(tab);
    await Bun.sleep(200); // wait: nothing may be sent in this time
    expect(stored("rope01")?.status).toBe("theirs");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("a reader sees the table without anything to change", async () => {
  const { tab, errors, close } = await open(1440, { ...orders, as: "reader" });
  try {
    expect(await titles(tab)).toEqual(["Boat", "Sail", "Rope", "Oars", "Flag"]);
    expect(await tab.locator(".cm-content .nb-db :is(.nb-db-new, .nb-db-plus, .nb-db-add, .nb-db-dots, .nb-db-field)").count()).toBe(0);
    await press(tab, "boat01", "status");
    expect(await chosen(tab)).toBeNull();
    expect(await cell(tab, "sail01", TITLE).locator("a").getAttribute("href")).toBe("/app/notebooks/book01/notes/sail01?mode=readonly");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("the menu after / adds the table once", async () => {
  const { tab, errors, close } = await open(1440, { ...orders, text: "# Harbour orders\n\nWhat we need.\n\n" }, true).then(async (page) => {
    page.release();
    await page.tab.locator('.cm-content[contenteditable="true"]').waitFor();
    await settled(page.tab);
    return page;
  });
  try {
    const choose = async () => {
      await tab.keyboard.press("ControlOrMeta+End");
      await tab.keyboard.type("/database");
      const entry = tab.locator(".cm-tooltip-autocomplete li", { hasText: "Every row is a note that you can open" });
      await entry.waitFor();
      await entry.click();
    };
    await tab.locator(".cm-line").last().click();
    await choose();
    await until(async () => (await titles(tab)).length === 5, "The table");
    await until(() => site.text().includes(":::database\ncolumns:\n:::\n"));
    await choose();
    await tab.getByText("This note already shows a database. It is in view now.").waitFor();
    expect(site.text().match(/:::database/g)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

for (const width of [1440, 390])
  test(`${width}: 1,000 rows open, scroll and change within the limits, and the title column stays`, async () => {
    const { tab, errors, close } = await open(width, many(1_000));
    try {
      const columns = tab.locator(".cm-content .nb-db-scroll");
      // The whole height stands from the start, and only what is near is drawn.
      expect(await tab.locator(".cm-content .nb-db").evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(37_000);
      expect(await tab.locator(".cm-content .nb-db tbody tr[data-note]").count()).toBeLessThan(120);
      const times = await tab.evaluate(async () => {
        const median = (list: number[]) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]!;
        const frame = () => new Promise<number>(requestAnimationFrame);
        const field = document.querySelector<HTMLTextAreaElement>(".nb-db-field")!;
        const cells = [...document.querySelectorAll<HTMLElement>('.cm-content .nb-db td[data-k="status"]')].slice(0, 12);
        const choose: number[] = [];
        const type: number[] = [];
        for (const cell of cells) {
          const box = cell.getBoundingClientRect();
          const begun = performance.now();
          cell.dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: box.left + 5, clientY: box.top + 5 }),
          );
          void document.body.offsetHeight;
          choose.push(performance.now() - begun);
          for (const letter of "quick") {
            const at = performance.now();
            document.execCommand("insertText", false, letter);
            void document.body.offsetHeight;
            type.push(performance.now() - at);
          }
          field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          await frame();
        }
        return { choose: median(choose), type: median(type), worst: Math.max(...type) };
      });
      console.info(
        `MEASURE ${width} px, 1,000 rows: choose ${times.choose.toFixed(1)} ms, key ${times.type.toFixed(1)} ms, worst ${times.worst.toFixed(1)} ms`,
      );
      expect(times.choose).toBeLessThan(50);
      expect(times.type).toBeLessThan(16);

      // Far down: the rows come, the edited one is the one that was pressed.
      await press(tab, "r00003", "status");
      await tab.keyboard.press("ControlOrMeta+ArrowDown");
      await until(async () => (await chosen(tab))?.[0] === "r00999", "The last row");
      await tab.keyboard.type("late");
      await tab.keyboard.press("Enter");
      await until(() => stored("r00999")?.status === "late");
      await until(async () => (await cell(tab, "r00999", "status").innerText()) === "late", "The value");
      await settled(tab);
      const box = (await cell(tab, "r00999", "status").boundingBox())!;
      expect(box.y).toBeGreaterThan(0);
      expect(box.y + box.height).toBeLessThan(width < 600 ? 844 : 900);

      if (width === 390) {
        await columns.evaluate((element) => {
          element.scrollLeft = 300;
        });
        await settled(tab);
        const at = await tab.evaluate(() => {
          const scroll = document.querySelector(".cm-content .nb-db-scroll")!;
          const title = scroll.querySelector('tr[data-note] > [data-k="$title"]')!;
          return { moved: scroll.scrollLeft, left: title.getBoundingClientRect().left - scroll.getBoundingClientRect().left };
        });
        expect(at.moved).toBeGreaterThan(100);
        expect(Math.abs(at.left)).toBeLessThanOrEqual(1);
        // A cell that a key reaches comes out from under the title.
        await tab.keyboard.press("Home");
        await tab.keyboard.press("ArrowRight");
        await until(async () => (await chosen(tab))?.join() === "r00999,status", "The cell beside the title");
        await settled(tab);
        const [status, title] = [await cell(tab, "r00999", "status").boundingBox(), await cell(tab, "r00999", TITLE).boundingBox()];
        expect(status!.x).toBeGreaterThanOrEqual(title!.x + title!.width - 1);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

test("any order of quick changes can be taken back to the beginning and brought again", async () => {
  // A small generator with a fixed seed, so every run does the same.
  let seed = 7824;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % below;
  };
  const { tab, errors, close } = await open();
  try {
    const start = JSON.stringify(site.rows().map(({ id }) => stored(id)));
    const free = ["boat01", "sail01", "rope01", "flag01"];
    let steps = 0;
    for (let round = 0; round < 30; round++) {
      const note = free[random(free.length)]!;
      const key = [TITLE, "status", "price", "done"][random(4)]!;
      const was = JSON.stringify(stored(note));
      if (key === "done") await cell(tab, note, key).locator(".nb-db-box").click();
      else {
        await press(tab, note, key);
        await tab.keyboard.type(key === "price" ? String(100 + round) : `v${round}`);
        await tab.keyboard.press(random(2) ? "Enter" : "Tab");
      }
      await until(() => JSON.stringify(stored(note)) !== was);
      steps++;
    }
    const end = JSON.stringify(site.rows().map(({ id }) => stored(id)));
    for (let step = 0; step < steps; step++) await undo(tab);
    // An empty box and one that was never touched are the same to read.
    const plain = (state: string) => state.replaceAll(',"done":false', "");
    const now = () => plain(JSON.stringify(site.rows().map(({ id }) => sorted(stored(id)))));
    const sorted = (value: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(value ?? {}).sort());
    const as = (state: string) => plain(JSON.stringify((JSON.parse(state) as Record<string, unknown>[]).map(sorted)));
    await until(() => now() === as(start), "The beginning");
    for (let step = 0; step < steps; step++) await redo(tab);
    await until(() => now() === as(end), "The end");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
