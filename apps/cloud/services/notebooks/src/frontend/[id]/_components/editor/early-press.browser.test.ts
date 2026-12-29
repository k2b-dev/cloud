import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { clickBefore, noteText } from "./early-typing.fixture";
import {
  collectErrors,
  comments,
  openEarly,
  parityMarkdown,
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

const FINISHED = '.cm-content input[type="checkbox"]';
for (const moment of ["long before", "while the pointer is down"] as const)
  test(`a task pressed in the early view is done once the person can write: ${moment}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    const errors = collectErrors(page);
    try {
      const { preview, takeOver, release } = await openEarly(page, "parity");
      const task = preview.locator('input[type="checkbox"]').first();
      expect(await task.isChecked()).toBe(false);
      if (moment === "long before") {
        await task.click();
        expect(await task.isChecked()).toBe(false);
        expect(await task.getAttribute("aria-busy")).toBe("true");
        await takeOver();
      } else {
        await task.hover();
        await page.mouse.down();
        release();
        await page.waitForTimeout(1500);
        // The page waits for the release, so the press ends on what it began on.
        expect(await preview.count()).toBe(1);
        await page.mouse.up();
        await preview.waitFor({ state: "detached" });
      }
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
      expect(await page.locator(".cm-content").textContent()).toContain("Offene Aufgabe");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

const boxes = (page: Page) => page.locator(FINISHED).evaluateAll((all) => all.map((box) => box instanceof HTMLInputElement && box.checked));

test("every task pressed in the early view is done, and once for two presses on the same one", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  const errors = collectErrors(page);
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    const tasks = preview.locator('input[type="checkbox"]');
    const before = await tasks.evaluateAll((all) => all.map((box) => box instanceof HTMLInputElement && box.checked));
    expect(before.slice(0, 4)).toEqual([false, true, false, false]);
    // The first task twice: nothing had happened yet when it was pressed again.
    for (const index of [0, 1, 3, 0]) await tasks.nth(index).click();
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    expect(await boxes(page)).toEqual(before.map((done, index) => ([0, 1, 3].includes(index) ? !done : done)));
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a task pressed in the early view is not done in the next note", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, reducedMotion: "reduce" });
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  try {
    // The same task stands on the same line of the next note.
    serverState.agendaMarkdown = `${parityMarkdown}\n\nDie andere Notiz.`;
    await page.route("**/notes/note01/document**", async (route) => {
      await held;
      await route.abort();
    });
    const { preview, takeOver } = await openEarly(page, "parity", "app/notebooks/book01/notes/note01");
    await preview.locator('input[type="checkbox"]').first().click();
    await takeOver();
    expect(await page.locator('.cm-content[contenteditable="true"]').count()).toBe(0);
    await page.locator("#navigation").getByRole("link", { name: "Agenda", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
    await page.waitForURL("**/notes/note02");
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    expect((await boxes(page)).slice(0, 4)).toEqual([false, true, false, false]);
  } finally {
    open();
    serverState.agendaMarkdown = "# Agenda\n\n";
    await page.close();
  }
}, 30_000);

/** Events of a finger, one right after the other, on what stands at this place now. */
const finger = (page: Page, [x, y]: readonly [number, number], ...types: ("pointerdown" | "pointerup" | "click")[]) =>
  // settled: a finger meets what stands there at this moment, also while the view is drawn anew, and that is the subject.
  page.evaluate(
    ({ types, x, y }) => {
      for (const type of types) {
        const place = { clientX: x, clientY: y, pointerType: "touch", isPrimary: true };
        const at = { bubbles: true, cancelable: true, detail: type === "click" ? 1 : 0, ...place };
        document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent(type, at));
      }
    },
    { types, x, y },
  );
const middleOf = async (element: Locator) => {
  // settled: openEarly has waited for the fonts and the first frames, and the page's code that could move the view is still held.
  const box = (await element.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

test("a tap with a finger acts once in the early view", async () => {
  // As high as the first view, so nothing scrolls before the tap.
  const context = await browser.newContext({ viewport: { width: 390, height: 2160 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    let opened = 0;
    await page.exposeFunction("countOpened", () => opened++);
    await page.evaluate(() => {
      window.open = () => {
        Reflect.get(window, "countOpened")();
        return null;
      };
    });
    const arrow = preview.locator(".cm-link-icon").first();
    await arrow.tap();
    // Longer than a click may take.
    await page.waitForTimeout(1000);
    expect(opened).toBe(1);
    // On a slow device the click comes a while after the finger has left.
    const place = await middleOf(arrow);
    await finger(page, place, "pointerdown", "pointerup");
    await page.waitForTimeout(600);
    await finger(page, place, "click");
    await page.waitForTimeout(600);
    expect(opened).toBe(2);
    const task = preview.locator('input[type="checkbox"]').first();
    await task.tap();
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await page.waitForTimeout(1000);
    expect((await boxes(page)).slice(0, 4)).toEqual([true, true, false, false]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const pointer of ["mouse", "finger"] as const)
  test(`a press acts once when the early view is drawn anew under it: ${pointer}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { preview, release } = await openEarly(page, "parity&anew");
      const task = preview.locator('input[type="checkbox"]').first();
      const old = await task.elementHandle();
      const place = await middleOf(task);
      if (pointer === "mouse") {
        await page.mouse.move(...place);
        await page.mouse.down();
      } else await finger(page, place, "pointerdown");
      release();
      await page.waitForFunction((old) => !old?.isConnected, old);
      if (pointer === "mouse") await page.mouse.up();
      else {
        // The click of a finger comes later than its release and lands on what stands there by then.
        await finger(page, place, "pointerup");
        await page.waitForTimeout(100);
        await finger(page, place, "click");
      }
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.waitForTimeout(1000);
      expect((await boxes(page)).slice(0, 4)).toEqual([true, true, false, false]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a link pressed in the early view opens when the view is drawn anew under it", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, release } = await openEarly(page, "parity&anew");
    const link = preview.getByText("Wareneingang");
    const old = await link.elementHandle();
    await link.hover();
    await page.mouse.down();
    release();
    await page.waitForFunction((old) => !old?.isConnected, old);
    await page.mouse.up();
    await page.waitForURL("**/app/notebooks/book01/notes/note02", { waitUntil: "commit" });
  } finally {
    await page.close();
  }
}, 30_000);

/** A link to another page of Cloud, which its shell opens without loading a new document. */
const linkElsewhere = async (page: Page) => {
  await page.locator("#navigation").evaluate((navigation) => {
    const link = document.createElement("a");
    link.href = "/app/notebooks/book01/tags";
    link.textContent = "Tags";
    navigation.append(link);
  });
  return page.locator("#navigation").getByRole("link", { name: "Tags", exact: true });
};

for (const by of ["the early view", "the editor"] as const)
  test(`${by} asks before a page swap leaves a task that still waits`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, reducedMotion: "reduce" });
    const native: string[] = [];
    page.on("dialog", (dialog) => {
      native.push(dialog.type());
      void dialog.accept();
    });
    let open = () => {};
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    try {
      await page.route("**/notes/note01/document**", async (route) => {
        await held;
        await route.continue();
      });
      const early = by === "the early view";
      const { preview, release, takeOver } = await openEarly(
        page,
        `parity&anew${early ? "=alone" : ""}`,
        "app/notebooks/book01/notes/note01",
      );
      const { pathname } = new URL(page.url());
      const other = await linkElsewhere(page);
      const task = preview.locator('input[type="checkbox"]').first();
      const old = await task.elementHandle();
      await task.click();
      if (early) {
        release();
        await page.waitForFunction((old) => !old?.isConnected, old);
      } else await takeOver();
      const question = page.getByRole("dialog");
      await other.click();
      await question.getByRole("button", { name: "Cancel", exact: true }).click();
      await question.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(pathname);
      if (!early) {
        // Who stays gets the task done.
        open();
        await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
      }
      await other.click();
      await question.getByRole("button", { name: "Leave", exact: true }).click();
      await page.waitForURL("**/app/notebooks/book01/tags", { waitUntil: "commit" });
      // One question for one way out, also when the swap loads a new document in the end.
      expect(native).toEqual([]);
    } finally {
      open();
      await page.close();
    }
  }, 30_000);

test("the browser asks when the shell runs and the note's own code does not yet", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, release } = await openEarly(page, "parity&anew=held", "app/notebooks/book01/notes/note01");
    const { pathname } = new URL(page.url());
    const other = await linkElsewhere(page);
    await preview.locator('input[type="checkbox"]').first().click();
    release();
    await page.waitForFunction(() => Reflect.get(window, "shellRuns") === true);
    const asked = page.waitForEvent("dialog");
    const clicked = other.click({ noWaitAfter: true });
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await clicked;
    expect(new URL(page.url()).pathname).toBe(pathname);
  } finally {
    await page.close();
  }
}, 30_000);

test("a button pressed in the early view changes the note once the person can write", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  try {
    await page.route("**/notes/note01/document**", async (route) => {
      await held;
      await route.continue();
    });
    const { preview, takeOver } = await openEarly(page, "parity");
    // The line stands in both views.
    const lines = page.locator(".notebook-note-preview__line, .cm-line").filter({ hasText: "darin und danach" });
    await preview.locator(".cm-tag-remove").first().click();
    await takeOver();
    await settle(page);
    // The editor stands, and nobody can write yet.
    expect(await page.locator('.cm-content[contenteditable="true"]').count()).toBe(0);
    expect(await lines.innerText()).toContain("#lager");
    open();
    await lines.filter({ hasNotText: "#lager" }).waitFor();
  } finally {
    open();
    await page.close();
  }
}, 30_000);

test("the browser asks before it leaves a page with a task that still waits", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, takeOver } = await openEarly(page, "parity", "app/notebooks/book01/notes/note01");
    const { pathname } = new URL(page.url());
    const other = page.locator("#navigation").getByRole("link", { name: "Agenda", exact: true });
    await preview.locator('input[type="checkbox"]').first().click();
    // The page's code has not run, so the link loads a new page.
    const asked = page.waitForEvent("dialog");
    // The click is over only once the question is answered.
    const clicked = other.click({ noWaitAfter: true });
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await clicked;
    expect(new URL(page.url()).pathname).toBe(pathname);
    await takeOver();
    await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
  } finally {
    await page.close();
  }
}, 30_000);

test("a task pressed in the early view is not done when another one stands there by then", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    await preview.locator('input[type="checkbox"]').first().click();
    serverState.snapshot = snapshot(parityMarkdown.replace("- [ ] Offene Aufgabe", "- [ ] Neue Aufgabe"));
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await page.locator(".cm-line").filter({ hasText: "Neue Aufgabe" }).waitFor();
    await settle(page);
    expect((await boxes(page)).slice(0, 4)).toEqual([false, true, false, false]);
    await page.getByText("The note changed here while it was opening.").first().waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

for (const pointer of ["mouse", "finger"] as const)
  test(`links in the early view work at once: ${pointer}`, async () => {
    const phone = pointer === "finger" ? { isMobile: true, hasTouch: true } : {};
    const context = await browser.newContext({ viewport: { width: phone.isMobile ? 390 : 1440, height: 1600 }, ...phone });
    const page = await context.newPage();
    try {
      const { preview } = await openEarly(page, "parity");
      const press = (link: Locator) => (phone.hasTouch ? link.tap() : link.click());
      await context.route("https://example.test/**", (route) => route.fulfill({ body: "Plan", contentType: "text/html" }));
      const opened = context.waitForEvent("page");
      // As in the editor, the arrow behind a web link opens it.
      await press(preview.locator(".cm-link-icon").first());
      expect((await opened).url()).toBe("https://example.test/plan");
      await page.bringToFront();
      await press(preview.getByText("Wareneingang"));
      await page.waitForURL("**/app/notebooks/book01/notes/note02", { waitUntil: "commit" });
    } finally {
      await context.close();
    }
  }, 30_000);

/** How a press on each thing of a note begins, and what stands there once it is done. */
type Pressable = { element: (view: Locator) => Locator; done: (page: Page) => Promise<unknown> };
const openComment = (page: Page, id: string) => page.locator(`[data-annotation-card="${id}"][data-active]`);
const PRESSABLE: Record<string, Pressable> = {
  "a task": {
    element: (view) => view.locator('input[type="checkbox"]').first(),
    done: (page) => page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED),
  },
  "the x of a tag": {
    element: (view) => view.locator('[data-line]:has-text("Ein Satz"), .cm-line:has-text("Ein Satz")').locator(".cm-tag-remove"),
    done: (page) => page.locator(".cm-line").filter({ hasText: "Ein Satz mit darin" }).waitFor(),
  },
  "the x of a tag in a table": {
    element: (view) => view.locator(".k2b-ste-table .cm-tag-remove"),
    done: (page) => page.locator(".cm-content .k2b-ste-table .cm-tag-remove").waitFor({ state: "detached" }),
  },
  "the button for one more tag": {
    element: (view) => view.locator(".cm-tag-add").first(),
    done: (page) => page.locator(".nb-tag-picker").waitFor(),
  },
  "a link to a note": {
    element: (view) => view.getByText("Agenda", { exact: true }),
    done: (page) => page.waitForURL("**/app/notebooks/book01/notes/note02", { waitUntil: "commit" }),
  },
  "a link to the web": {
    element: (view) => view.locator(".cm-link-icon").first(),
    done: (page) => page.waitForFunction(() => Reflect.get(window, "openedLink") === "https://example.test/plan"),
  },
  "a link of the contents": {
    element: (view) => view.locator(".notebook-book-toc a", { hasText: "Ganz unten" }),
    done: async (page) => {
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.waitForTimeout(500);
      await settle(page);
      // With the caret in it, the heading shows its Markdown.
      const heading = page.locator(".cm-line").filter({ hasText: /^(## )?Ganz unten$/ });
      const { top, scrolled } = await heading.evaluate((line) => {
        const port = line.closest(".k2b-scroll-area")!;
        return { top: line.getBoundingClientRect().top - port.getBoundingClientRect().top, scrolled: port.scrollTop };
      });
      expect(scrolled).toBeGreaterThan(1000);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(900);
    },
  },
  "+ Row": {
    element: (view) => view.locator(".k2b-ste-addRow"),
    done: (page) => page.locator(".cm-content .k2b-ste-table tr").nth(3).waitFor(),
  },
  "the button that copies a result": {
    element: (view) => view.locator(".cm-notebook-formula-copy"),
    // The button says how it went.
    done: (page) => page.locator(".cm-content .cm-notebook-formula-copy").filter({ hasText: /cop/i }).waitFor(),
  },
  "the arrow of a section": {
    element: (view) =>
      view.locator('[data-line]:has-text("Ein Abschnitt"), .cm-line:has-text("Ein Abschnitt")').locator(".note-section-arrow"),
    done: (page) => page.locator(".cm-line").filter({ hasText: "Dieser Text gehört dazu." }).waitFor({ state: "detached" }),
  },
  "the button that shows a block's source": {
    element: (view) => view.getByRole("button", { name: "Show source" }),
    done: async (page) => {
      // It stays open when the person can write, too.
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      await page.locator(".cm-line").filter({ hasText: ":::toc" }).waitFor();
    },
  },
  "a passage with a comment": {
    element: (view) => view.locator(".cm-annotation"),
    done: (page) => openComment(page, comments.passage).waitFor(),
  },
  "the dot of a comment whose passage was deleted": {
    element: (view) => view.locator(".cm-annotation-orphan"),
    done: (page) => openComment(page, comments.dot).waitFor(),
  },
};

for (const moment of ["the early view", "an editor whose document is still opening"] as const) {
  /** The note of everything a person can press, in this moment; `open` lets the person write. */
  const openPressable = async (page: Page) => {
    let open = () => {};
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    await page.route("**/notes/note01/document**", async (route) => {
      await held;
      await route.continue();
    });
    await page.addInitScript(() => {
      window.open = (url) => {
        Reflect.set(window, "openedLink", String(url));
        return null;
      };
    });
    const { preview, takeOver } = await openEarly(page, "press&page&comments");
    if (moment === "the early view") return { view: preview, takeOver, open };
    await takeOver();
    await settle(page);
    expect(await page.locator('.cm-content[contenteditable="true"]').count()).toBe(0);
    return { view: page.locator(".cm-content"), takeOver: async () => {}, open };
  };
  for (const [name, { element, done }] of Object.entries(PRESSABLE))
    test(`a press is done and never lost: ${name} in ${moment}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      const errors = collectErrors(page);
      let letWrite = () => {};
      try {
        const { view, takeOver, open } = await openPressable(page);
        letWrite = open;
        await element(view).click();
        if (name !== "a link to a note") {
          await takeOver();
          open();
        }
        await done(page);
        expect(await page.getByText("The note changed here while it was opening.").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        letWrite();
        await page.close();
      }
    }, 30_000);

  const LEADS = { "a link of the contents": "## Ganz unten", "the button that shows a block's source": ":::toc" };
  for (const [name, line] of Object.entries(LEADS))
    test(`letters go where a control in the text led after them: ${name} in ${moment}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      let letWrite = () => {};
      try {
        const { view, takeOver, open } = await openPressable(page);
        letWrite = open;
        await clickBefore(page, "Dieser ", "Text");
        await page.keyboard.type("VOR");
        await PRESSABLE[name]!.element(view).click();
        await page.keyboard.type("MIT");
        await takeOver();
        open();
        await page.locator('.cm-content[contenteditable="true"]').waitFor();
        await settle(page);
        await page.keyboard.type("RR");
        const text = await noteText(page);
        expect(text).toContain("Dieser VORText gehört dazu.");
        expect(text).toContain(`\n\nMITRR${line}\n`);
      } finally {
        letWrite();
        await page.close();
      }
    }, 30_000);

  test(`"+ Column" shows only where it can be pressed: not in ${moment}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    let letWrite = () => {};
    try {
      const { view, open } = await openPressable(page);
      letWrite = open;
      await view.locator(".k2b-ste-table").hover();
      await page.waitForFunction(() => document.querySelector(".k2b-ste-table:hover") !== null);
      const column = view.locator(".k2b-ste-addColumn");
      expect(await column.isDisabled()).toBe(true);
      expect(await column.evaluate((button) => getComputedStyle(button).opacity)).toBe("0");
    } finally {
      letWrite();
      await page.close();
    }
  }, 30_000);
}

for (const width of [1440, 390])
  for (const mode of ["press&page&comments", "press&page&comments&readonly"])
    for (const name of ["a passage with a comment", "the dot of a comment whose passage was deleted"])
      test(`a comment opens after a press in the early view: ${name}, ${mode}, ${width}px`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 1000 }, hasTouch: width === 390 });
        const errors = collectErrors(page);
        try {
          const { preview, takeOver } = await openEarly(page, mode);
          const element = PRESSABLE[name]!.element(preview);
          await (width === 390 ? element.tap() : element.click());
          await takeOver();
          await PRESSABLE[name]!.done(page);
          expect(await page.getByText("Not carried out").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);

/** Neither is a button of the browser: the note it stands in, its element, and what a press does. */
const OWN_BUTTONS: Record<string, [query: string, element: string, done: (page: Page) => Promise<unknown>]> = {
  "the result of a formula in Markdown": [
    "press&page&mode=source",
    ".cm-formula-preview",
    (page) => page.waitForFunction(() => Reflect.get(window, "copied") === "2"),
  ],
  // The picture has no details here, so the editor offers it as a download.
  "an image": ["kinds&page", ".cm-image-widget", (page) => page.getByText("Download “A plan”?").waitFor()],
};
for (const [name, [query, selector, done]] of Object.entries(OWN_BUTTONS))
  for (const by of ["a click", "Enter", "Space"])
    test(`${name} does in the early view what it does in the editor: ${by}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      const errors = collectErrors(page);
      try {
        await page.addInitScript(() => {
          const writeText = async (text: string) => void Reflect.set(window, "copied", text);
          Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
        });
        const { preview, takeOver } = await openEarly(page, query);
        const element = preview.locator(selector).first();
        await (by === "a click" ? element.click() : element.press(by));
        await takeOver();
        await done(page);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

/** What looks like a button in a note's text, and only takes the caret there when it is pressed. */
const CARET_ONLY = ".cm-notice-card-widget, .k2b-ste-cell";
for (const query of ["kinds&page&comments", "press&page&comments", "kinds&page&mode=source", "press&page&mode=source"])
  test(`whatever looks as if it could be pressed is known to the early view: ${query}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      const { preview } = await openEarly(page, query);
      // settled: `openEarly` has waited for the frames after the last change.
      const unknown = await preview.evaluate((view, caretOnly) => {
        const { pressable, passages, pressOf } = window.notebookEarlyInput!;
        return [...view.querySelectorAll<HTMLElement>("[data-line], [data-line] *")].flatMap((element) => {
          const own = getComputedStyle(element).cursor === "pointer" && getComputedStyle(element.parentElement!).cursor !== "pointer";
          if (!own && !element.matches('[role="button"], [role="link"], [tabindex="0"]')) return [];
          const pressed = element.closest(`${pressable}, ${passages}`);
          const place = { note: "note01", line: 1, block: true };
          // The editor looks for the element again by its number among those that are alike in its row.
          const known = pressed ? pressOf(pressed.closest("[data-line]")!, place, pressed).nth >= 0 : element.closest(caretOnly);
          return known ? [] : [element.outerHTML.slice(0, 160)];
        });
      }, CARET_ONLY);
      expect(unknown).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

// Every change draws the contents anew, and the server says a little later what stands in them.
for (const name of ["a task", "the x of a tag", "the x of a tag in a table", "+ Row"])
  test(`a jump through the contents still comes after a change before it: ${name}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      const { preview, takeOver } = await openEarly(page, "press&page");
      await PRESSABLE[name]!.element(preview).click();
      await PRESSABLE["a link of the contents"]!.element(preview).click();
      await takeOver();
      await PRESSABLE["a link of the contents"]!.done(page);
      expect(await page.getByText("The note changed here while it was opening.").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

test("several presses are all done: in one row, above a new row of a table, and before a jump far away", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    const { preview, takeOver } = await openEarly(page, "press&page");
    await preview.locator(".k2b-ste-addRow").click();
    await preview.locator(".k2b-ste-table .cm-tag-remove").click();
    const group = preview.locator("[data-line]", { hasText: "#eins" }).locator(".cm-tag-remove");
    await group.first().click();
    await group.last().click();
    await preview.locator('input[type="checkbox"]').first().click();
    await preview.locator(".notebook-book-toc a", { hasText: "Ganz unten" }).click();
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await PRESSABLE["a link of the contents"]!.done(page);
    // The rows above are drawn again on the way back.
    await page.locator(".notebook-comments-host").evaluate((host) => host.closest(".k2b-scroll-area")!.scrollTo(0, 0));
    for (const name of ["+ Row", "the x of a tag in a table", "a task"]) await PRESSABLE[name]!.done(page);
    expect(await page.locator(".cm-content").innerText()).not.toMatch(/#eins|#zwei/);
    expect(await page.getByText("The note changed here while it was opening.").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

/** The ways in which a press in the text ends without a release that the page hears of. */
type PressEvent = { type: string; init?: Pick<PointerEventInit, "button" | "buttons" | "isPrimary">; onWindow?: boolean };
const press: PressEvent = { type: "pointerdown", init: { buttons: 1 } };
const UNHEARD: Record<string, PressEvent[]> = {
  "the right button opens the browser's menu": [{ type: "pointerdown", init: { button: 2, buttons: 2 } }, { type: "contextmenu" }],
  "a long press opens the browser's menu": [press, { type: "contextmenu" }],
  "the browser takes the pointer to scroll": [press, { type: "pointercancel" }],
  "a text or a link is dragged": [press, { type: "dragstart" }],
  "the person changes to another window": [press, { type: "blur", onWindow: true }],
  "a second finger comes": [press, { type: "pointerdown", init: { isPrimary: false, buttons: 1 } }],
  "the mouse lets go outside the window": [press, { type: "pointermove", init: { buttons: 0 } }],
  "nothing is heard of it for ten seconds": [press],
};
for (const [name, events] of Object.entries(UNHEARD))
  test(`the editor comes without another press: ${name}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      const { preview, release } = await openEarly(page, "press&page");
      await preview.locator("[data-line]", { hasText: "Ein Satz mit" }).evaluate((line, events) => {
        for (const { type, init, onWindow } of events)
          (onWindow ? window : line).dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerType: "mouse", ...init }),
          );
      }, events);
      release();
      await page.locator('.cm-content[contenteditable="true"]').waitFor({ timeout: 20_000 });
      expect(await preview.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 40_000);

test("a right click with a real mouse does not keep the editor away", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    const { preview, release } = await openEarly(page, "press&page");
    await preview.locator("[data-line]", { hasText: "Ein Satz mit" }).hover();
    // The button stays down, as it does for the page when the browser's menu takes the release.
    await page.mouse.down({ button: "right" });
    release();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
  } finally {
    await page.close();
  }
}, 30_000);
