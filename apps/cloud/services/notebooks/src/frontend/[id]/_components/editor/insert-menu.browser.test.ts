/** The menu after "/" and the plus in the bar: one list, in a long note, by keys, pointer and finger. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, type BrowserContextOptions, devices, type Locator, type Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const { defaultBrowserType: _, ...phone } = devices[browserName === "webkit" ? "iPhone 15" : "Pixel 7"];
const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const LONG = Array.from({ length: 400 }, (_, part) => `## Part ${part + 1}\n\nA paragraph about the plan for part ${part + 1}.`).join(
  "\n\n",
);

const open = async (note: string, options: { device?: BrowserContextOptions; locale?: string; drawings?: Record<string, string> } = {}) => {
  const context = await browser.newContext(options.device ?? desktop);
  const page = await context.newPage();
  const errors = pageErrors(page);
  await page.addInitScript(
    ({ note, drawings }) => {
      window.noteText = note;
      window.noteDrawings = drawings;
    },
    { note, drawings: options.drawings ?? {} },
  );
  await page.goto(new URL(`?locale=${options.locale ?? "en"}`, server.url).href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  return {
    page,
    done: async () => {
      await context.close();
      expect(errors).toEqual([]);
    },
  };
};
const text = (page: Page) => page.evaluate(() => window.noteHarness.text());
const caret = (page: Page, line: string) => page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), line);
/** An empty line of its own below `line`. */
const newLine = async (page: Page, line: string) => {
  await caret(page, line);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
};
const undo = (page: Page) => page.evaluate(() => window.noteHarness.undo());
const menu = (page: Page) => page.locator(".cm-slash-menu");
const chosen = (page: Page) => menu(page).locator("[aria-selected] .cm-completionLabel");

test("the menu stands within 50 ms of the key / in a long note, and nothing typed meanwhile is lost", async () => {
  const { page, done } = await open(LONG);
  try {
    await page.evaluate(() => {
      const times: number[] = [];
      Object.assign(window, { slashTimes: times });
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "/") return;
          const start = performance.now();
          const look = () => {
            if (document.querySelector(".cm-slash-menu li")?.getClientRects().length) times.push(performance.now() - start);
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        },
        true,
      );
    });
    for (let round = 0; round < 7; round++) {
      await newLine(page, `A paragraph about the plan for part ${round + 150}.`);
      await settled(page);
      await page.keyboard.press("/");
      await menu(page).waitFor();
      await page.keyboard.press("Escape");
      await menu(page).waitFor({ state: "detached" });
    }
    const times = await page.evaluate(() => (window as unknown as { slashTimes: number[] }).slashTimes);
    expect(times).toHaveLength(7);
    // The fastest round is what the menu itself needs: other work on the machine only adds to a round.
    expect(Math.min(...times)).toBeLessThanOrEqual(50);

    // The keys of somebody who does not wait for the menu.
    await newLine(page, "A paragraph about the plan for part 200.");
    await page.keyboard.type("/divider");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Next");
    expect(await text(page)).toContain("for part 200.\n\n---\nNext");
  } finally {
    await done();
  }
}, 90_000);

test("the menu opens upward without room below and stays in the page", async () => {
  const { page, done } = await open(LONG);
  try {
    await page.evaluate(() => window.noteHarness.caret(window.noteHarness.text().length));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await settled(page);
    await page.keyboard.press("/");
    await menu(page).waitFor();
    await settled(page);
    const place = await menu(page).evaluate((element) => {
      const box = element.getBoundingClientRect();
      const line = document.querySelector(".cm-cursor-primary")!.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, caret: line.top, height: innerHeight };
    });
    expect(place.top).toBeGreaterThanOrEqual(0);
    expect(place.bottom).toBeLessThanOrEqual(place.height);
    if (place.height - place.caret < 300) expect(place.bottom).toBeLessThanOrEqual(place.caret + 1);
    // A shorter list stays on the side where the long one opened.
    await page.keyboard.type("tab");
    await settled(page);
    const shorter = await menu(page).evaluate((element) => element.classList.contains("cm-tooltip-above"));
    expect(shorter).toBe(place.bottom <= place.caret + 1);
  } finally {
    await done();
  }
}, 60_000);

test("the languages of a code block are a second step that keys and the pointer enter and leave", async () => {
  const { page, done } = await open("Intro");
  try {
    await newLine(page, "Intro");
    await page.keyboard.type("/code");
    await page.keyboard.press("Enter");
    await menu(page).getByRole("button", { name: "Back to all entries" }).waitFor();
    expect(await chosen(page).textContent()).toBe("No language");
    await page.keyboard.press("Escape");
    expect(await chosen(page).textContent()).toBe("Code block");
    await chosen(page).click();
    await menu(page).getByText("Python", { exact: true }).click();
    await page.keyboard.type("print(1)");
    expect(await text(page)).toBe("Intro\n\n```python\nprint(1)\n```\n");

    await page.evaluate(() => window.noteHarness.undo());
    await page.evaluate(() => window.noteHarness.undo());
    expect(await text(page)).toBe("Intro\n\n");
  } finally {
    await done();
  }
}, 60_000);

test("back from the languages after a search there, all entries stand with the code block chosen", async () => {
  for (const locale of ["en", "de"]) {
    const { page, done } = await open("Intro", { locale });
    try {
      await newLine(page, "Intro");
      await page.keyboard.press("/");
      const all = await menu(page).locator(".cm-completionLabel").allTextContents();
      await page.keyboard.press("Backspace");
      for (const letters of ["py", "ru", "js", "xyz"])
        for (const back of ["Escape", "ArrowLeft", "button"]) {
          await page.keyboard.type("/code");
          await page.keyboard.press("Enter");
          await page.keyboard.type(letters);
          if (back === "button") await menu(page).getByRole("button").click();
          else await page.keyboard.press(back);
          expect(await menu(page).locator(".cm-completionLabel").allTextContents()).toEqual(all);
          expect(await chosen(page).textContent()).toBe(locale === "en" ? "Code block" : "Codeblock");
          expect(await text(page)).toBe("Intro\n\n/");
          await page.keyboard.press("Backspace");
        }
    } finally {
      await done();
    }
  }
}, 90_000);

test("a language chosen from the plus leaves the caret in the note and a phone's keyboard open", async () => {
  for (const device of [undefined, { ...phone, viewport: { width: 390, height: 844 } }]) {
    const { page, done } = await open("Intro", device && { device });
    try {
      await newLine(page, "Intro");
      await page.evaluate(() => {
        document.querySelector(".cm-content")!.addEventListener("blur", () => document.documentElement.setAttribute("data-left", ""));
      });
      const press = async (target: Locator) => (device ? target.tap() : target.click());
      await press(page.getByRole("button", { name: "Insert", exact: true }));
      await press(page.getByRole("menuitem", { name: /^Code block/ }));
      const python = page.getByRole("menuitem", { name: /^Python/ });
      await python.waitFor();
      await settled(page);
      const box = (await python.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      // The entry stays in reach and leads back.
      await press(page.getByRole("menuitem", { name: /^Code block/ }));
      await python.waitFor({ state: "hidden" });
      await press(page.getByRole("menuitem", { name: /^Code block/ }));
      await press(python);
      await python.waitFor({ state: "hidden" });
      await page.keyboard.type("print(1)");
      expect(await text(page)).toBe("Intro\n\n```python\nprint(1)\n```\n");
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-left"))).toBe(false);
    } finally {
      await done();
    }
  }
}, 60_000);

test("the plus shows the entries of the menu after / in the same order, and both insert the same", async () => {
  for (const locale of ["en", "de"]) {
    const { page, done } = await open("Intro", { locale });
    try {
      await newLine(page, "Intro");
      await page.keyboard.press("/");
      const names = await menu(page).locator(".cm-completionLabel").allTextContents();
      const sentences = await menu(page).locator(".cm-completion-detail").allTextContents();
      expect(names.length).toBeGreaterThan(30);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Backspace");
      await page.getByRole("button", { name: locale === "en" ? "Insert" : "Einfügen", exact: true }).click();
      const items = page.getByRole("menuitem");
      await items.first().waitFor();
      const shown = await items.allTextContents();
      for (const [index, name] of names.entries()) {
        expect(shown[index]).toStartWith(name);
        expect(shown[index]).toContain(sentences[index]!);
      }
      await items.filter({ hasText: locale === "en" ? "All headings of this note" : "Alle Überschriften dieser Notiz" }).click();
      await page.keyboard.type("Next");
      expect(await text(page)).toBe("Intro\n\n:::toc\n:::\nNext");
    } finally {
      await done();
    }
  }
}, 90_000);

test("an entry, a second person who writes, and undo leave what each of them wrote", async () => {
  const { page, done } = await open("Intro\n\nOutro");
  try {
    await newLine(page, "Intro");
    const before = await text(page);
    await page.keyboard.type("/ch");
    await page.evaluate(() => window.noteHarness.peerType("Outro", " from Ada"));
    await page.keyboard.type("art");
    await page.keyboard.press("Enter");
    const inserted = await text(page);
    expect(inserted).toContain('title: "Example: replace these numbers"');
    expect(inserted).toContain("Outro from Ada");
    expect(inserted).not.toContain("/chart");
    await undo(page);
    expect(await text(page)).toBe(before.replace("Outro", "Outro from Ada"));
    // Every further undo takes back something: what was typed to find the entry is no step of its own.
    await undo(page);
    expect(await text(page)).toBe("Intro\n\n\nOutro from Ada");
    await undo(page);
    expect(await text(page)).toBe("Intro\n\nOutro from Ada");
  } finally {
    await done();
  }
}, 60_000);

test("whatever a person does in both menus, undo leads back to the start", async () => {
  const { page, done } = await open("Intro\n\nOutro");
  const back = ["Escape", "ArrowLeft", "Backspace"];
  const inMenu = ["ArrowDown", "ArrowUp", "Enter", "Tab", ...back, "py", "co", "x"];
  const searches = ["", "code", "chart", "contents", "subnotes", "info", "python", "nothing", "today"];
  try {
    const start = await text(page);
    for (let seed = 1; seed <= 8; seed++) {
      let state = seed * 7919;
      const any = <T>(of: readonly T[]) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return of[Math.floor((state / 2147483648) * of.length)]!;
      };
      const did: string[] = [];
      await newLine(page, "Intro");
      for (let step = 0; step < 30; step++) {
        const open = await menu(page).count();
        let what = open ? any(inMenu) : any(["/", "/", "/", "plus", "words ", "- item", "Backspace", "Enter", "ArrowUp"]);
        // Entries that ask for something first, or that draw with a large library, are not for this test.
        if (
          open &&
          (what === "Enter" || what === "Tab") &&
          /^(Table|Upload|File|Link|Web|Tag|Map|Flow|Formula|Template|Switch)/.test((await chosen(page).allTextContents()).join())
        )
          what = "ArrowDown";
        did.push(what);
        // Somebody who reads the menu types with pauses, and each pause starts an undo step.
        if (any([true, false])) await page.evaluate(() => window.noteHarness.pause());
        if (what === "/") await page.keyboard.type(`${any(["", " "])}/${any(searches)}`);
        else if (what === "plus") {
          await page.getByRole("button", { name: "Insert", exact: true }).click();
          await page.getByRole("menuitem", { name: any([/^Code block/, /^Checklist/, /^Contents/, /^Chart/]) }).click();
          const python = page.getByRole("menuitem", { name: /^Python/ });
          if (await python.count()) await python.click();
        } else if (/^[A-Z]/.test(what)) await page.keyboard.press(what);
        else await page.keyboard.type(what);
      }
      for (let steps = 0; steps < 200 && (await text(page)) !== start; steps++) await undo(page);
      expect({ did, text: await text(page) }).toEqual({ did, text: start });
      if (await menu(page).count()) await page.keyboard.press("Escape");
    }
  } finally {
    await done();
  }
}, 120_000);

test("a finger picks an entry of the plus and of the menu, and the rows are tall enough for it", async () => {
  const { page, done } = await open("Intro", { device: { ...phone, viewport: { width: 390, height: 844 } } });
  try {
    await newLine(page, "Intro");
    await page.keyboard.type("/");
    await menu(page).waitFor();
    await settled(page);
    const row = menu(page).getByRole("option").first();
    const box = await row.evaluate((element) => {
      const { left, right, height } = element.getBoundingClientRect();
      return { left, right, height };
    });
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(390);
    await menu(page).getByRole("option").nth(1).tap();
    await page.keyboard.type("Milk");
    expect(await text(page)).toBe("Intro\n\n- [ ] Milk");
  } finally {
    await done();
  }
}, 60_000);
