import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type { Container, Part } from "../../test/escape-topmost.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// Escape closes only the topmost thing: what was typed below it stays, and the focus goes back to where it was (#6741,
// #6742). Every key and press comes from the browser driver, because the browser itself closes a popover on a real Escape
// only, and that is half of what went wrong.

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "src/v2/v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const timeout = 30_000;

let browser: Browser;
let script: string;
beforeAll(async () => {
  [script, browser] = await Promise.all([bundleV2Entry("escape-topmost.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const containers: Record<Container, string> = {
  window: ".k2b-floating-window",
  dialog: '[data-k2-part="Dialog"]',
  classic: 'dialog[aria-label="The classic"]',
};
const typed = (container: Container) => `Typed in the ${container}`;
const subject = (page: Page, container: Container) => page.getByLabel(`Subject of the ${container}`);

/** The calendars show the day after `at`; free time that is over takes no keys. Only `Date` stands still, timers run. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(at);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return at;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

/** One page for all scenes, because each one ends with everything closed; a scene that failed leaves none behind. */
let shared: { page: Page; errors: string[] } | undefined;
const freshPage = async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
  );
  await page.evaluate(pinPageClock, Date.parse("2026-10-05T08:00:00Z"));
  await page.addScriptTag({ content: script });
  return { page, errors };
};
/** The page with `stack` open, the last one on top with `part` in it, and something typed in each. `run` closes them. */
const scene = async (stack: Container[], part: Part, run: (page: Page, inPart: Locator) => Promise<void>) => {
  const current = shared ?? (await freshPage());
  shared = undefined;
  const { page, errors } = current;
  try {
    // Beside everything, so no scene starts with the pointer over a surface.
    await page.mouse.move(5, 890);
    for (const [index, container] of stack.entries()) {
      const top = index === stack.length - 1;
      if (index === 0) await page.evaluate(([open, own]) => window.scene.open(open, own), [container, top ? part : "none"] as const);
      else {
        await page.evaluate((own) => (window.scene.next = own), top ? part : "none");
        // With the keyboard: Safari gives a pressed button no focus, so there would be none to come back to.
        await page.getByRole("button", { name: `Next ${container}` }).focus();
        await page.keyboard.press("Enter");
      }
      await subject(page, container).fill(typed(container));
      await settled(page);
    }
    const top = stack.at(-1);
    if (!top) throw new Error("a scene needs a container");
    await run(page, page.locator(containers[top]).locator(".part"));
    await expectOpen(page, []);
    expect(errors).toEqual([]);
    shared = current;
  } finally {
    if (!shared) await page.context().close();
  }
};

/** Exactly these are open, and each still holds what was typed in it. */
const expectOpen = async (page: Page, stack: Container[]) => {
  await settled(page);
  const open: Partial<Record<Container, string>> = {};
  for (const container of ["window", "dialog", "classic"] as const)
    if (await subject(page, container).count()) open[container] = await subject(page, container).inputValue();
  expect(open).toEqual(Object.fromEntries(stack.map((container) => [container, typed(container)])));
};
const expectFocus = async (place: Locator) => {
  expect(
    await place.evaluate((element) =>
      element === document.activeElement ? "focused" : `the focus is on ${document.activeElement?.outerHTML.slice(0, 200)}`,
    ),
  ).toBe("focused");
};
const escape = async (page: Page) => {
  await page.keyboard.press("Escape");
  await settled(page);
};
/** Escape until nothing is left: each press closes one, and the focus goes back to the button that opened it. */
const closeOneByOne = async (page: Page, stack: Container[]) => {
  for (let left = stack.length - 1; left >= 0; left--) {
    const next = stack[left];
    await escape(page);
    await expectOpen(page, stack.slice(0, left));
    if (left > 0) await expectFocus(page.getByRole("button", { name: `Next ${next}` }));
  }
};

/** What opens above the page from a part, not the containers themselves. */
const popups = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll(":popover-open")]
        .filter(
          (popup) => popup.checkVisibility() && popup.getClientRects().length > 0 && !popup.querySelector('[aria-label^="Subject of"]'),
        )
        .filter((popup) => !popup.matches(".k2-backdrop, .k2b-toast-viewport")).length,
  );

type Press = "nothing" | "its edge" | "a disabled entry";
const surfaces: { part: Part; presses: Press[] }[] = [
  { part: "panel", presses: ["nothing", "its edge"] },
  { part: "people", presses: ["nothing", "its edge"] },
  { part: "menu", presses: ["nothing", "its edge", "a disabled entry"] },
  { part: "searchMenu", presses: ["nothing", "its edge", "a disabled entry"] },
  { part: "period", presses: ["nothing", "its edge"] },
  { part: "emoji", presses: ["nothing", "its edge"] },
  { part: "contextMenu", presses: ["nothing", "its edge", "a disabled entry"] },
  { part: "select", presses: ["nothing", "its edge", "a disabled entry"] },
  { part: "date", presses: ["nothing", "its edge"] },
  { part: "v2Menu", presses: ["nothing", "its edge", "a disabled entry"] },
];
/** Opens the part's surface and presses in it with the mouse; returns the control that opened it. */
const openSurface = async (page: Page, inPart: Locator, part: Part, press: Press) => {
  const opener = inPart.locator("button:visible, input:visible").first();
  if (part === "contextMenu") {
    await opener.focus();
    await opener.click({ button: "right" });
  } else if (part === "date") await opener.click();
  else {
    await opener.focus();
    await page.keyboard.press("Enter");
  }
  await page.waitForFunction(() => document.querySelector(":popover-open:not(:has([aria-label^='Subject of']), .k2-backdrop)"));
  await settled(page);
  expect(await popups(page)).toBe(1);
  const surface = page
    .locator(":popover-open:not(.k2-backdrop)")
    .filter({ hasNot: page.getByLabel(/^Subject of/) })
    .last();
  const box = await (press === "a disabled entry" ? surface.getByText("Locked") : surface).boundingBox();
  if (!box) throw new Error("the surface shows nothing to press");
  if (press === "its edge") await page.mouse.click(box.x + 3, box.y + 3);
  if (press === "a disabled entry") await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await settled(page);
  expect(await popups(page)).toBe(1);
  if (press === "its edge") {
    // A key makes the browser draw its ring around what has the focus; the surface itself never gets one.
    await page.keyboard.press("Shift");
    await settled(page);
    expect(await surface.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
  }
  return opener;
};

const stacks: Container[][] = [["window"], ["dialog", "window"], ["window", "dialog"], ["classic"]];
for (const stack of stacks)
  describe(`in ${stack.map((container) => `a ${container}`).join(" with ")}${stack.length > 1 ? " above it" : ""}`, () => {
    for (const { part, presses } of surfaces)
      test(
        `Escape closes ${part} first, after a press on nothing, its edge, or a disabled entry`,
        async () => {
          for (const press of presses)
            await scene(stack, part, async (page, inPart) => {
              const opener = await openSurface(page, inPart, part, press);
              await escape(page);
              expect(`${press}: ${await popups(page)} open`).toBe(`${press}: 0 open`);
              await expectOpen(page, stack);
              await expectFocus(opener);
              await closeOneByOne(page, stack);
            });
        },
        timeout,
      );

    test(
      "Escape puts back a row lifted by keyboard or mouse and leaves the rest",
      async () => {
        for (const by of ["keyboard", "mouse"])
          await scene(stack, "rows", async (page, inPart) => {
            const grip = inPart.locator('[data-sortable-handle="Alder"]');
            const order = () => inPart.locator("[data-row]").allTextContents();
            await grip.focus();
            if (by === "keyboard") {
              await page.keyboard.press("Space");
              await inPart.locator("[data-sortable-dragging]").waitFor();
              await page.keyboard.press("ArrowDown");
            } else {
              await settled(page);
              const box = await grip.boundingBox();
              if (!box) throw new Error("the grip shows nothing to press");
              await page.mouse.move(box.x + 5, box.y + 5);
              await page.mouse.down();
              for (const y of [15, 30, 45]) await page.mouse.move(box.x + 5, box.y + y);
              await inPart.locator("[data-sortable-dragging]").waitFor();
            }
            await escape(page);
            expect(await inPart.locator("[data-sortable-dragging]").count()).toBe(0);
            if (by === "mouse") await page.mouse.up();
            expect(await order()).toEqual(["Alder", "Birch", "Cedar"]);
            await expectOpen(page, stack);
            if (by === "keyboard") await expectFocus(grip);
            await closeOneByOne(page, stack);
          });
      },
      timeout,
    );
  });

for (const container of ["window", "dialog"] as const)
  test(
    `a lifted row in a popover in a ${container}: Escape puts back the row, closes the popover, then the ${container}`,
    async () => {
      await scene([container], "rowsInPopover", async (page, inPart) => {
        const opener = inPart.getByRole("button", { name: "Open" });
        await opener.focus();
        await page.keyboard.press("Enter");
        const grip = page.locator('[data-sortable-handle="Alder"]');
        await grip.focus();
        await page.keyboard.press("Space");
        await page.locator("[data-sortable-dragging]").waitFor();
        await escape(page);
        expect(await page.locator("[data-sortable-dragging]").count()).toBe(0);
        expect(await popups(page)).toBe(1);
        await expectOpen(page, [container]);
        await expectFocus(grip);
        await escape(page);
        expect(await popups(page)).toBe(0);
        await expectOpen(page, [container]);
        await expectFocus(opener);
        await closeOneByOne(page, [container]);
      });
    },
    timeout,
  );

for (const { part, unfold, unfolded } of [
  { part: "table", unfold: "button[aria-expanded]:visible", unfolded: ".k2-row-detail" },
  { part: "digest", unfold: ".k2-event-toggle", unfolded: '.k2-event-toggle[aria-expanded="true"]' },
] as const)
  test(
    `a list in an unfolded entry of a ${part}: Escape closes the list, folds the entry, then closes the dialog`,
    async () => {
      await scene(["dialog"], part, async (page, inPart) => {
        const toggle = inPart.locator(unfold).first();
        await toggle.focus();
        await page.keyboard.press("Enter");
        const list = inPart
          .getByRole("combobox", { name: "Tree" })
          .or(inPart.getByRole("button", { name: "Tree" }))
          .first();
        await list.focus();
        await page.keyboard.press("Enter");
        await settled(page);
        expect(await popups(page)).toBe(1);
        await escape(page);
        expect(await popups(page)).toBe(0);
        expect(await inPart.locator(unfolded).count()).toBe(1);
        await expectFocus(list);
        await escape(page);
        expect(await inPart.locator(unfolded).count()).toBe(0);
        await expectFocus(toggle);
        await expectOpen(page, ["dialog"]);
        await closeOneByOne(page, ["dialog"]);
      });
    },
    timeout,
  );

test(
  "a menu opened with the mouse closes alone, and the next Escape closes the window",
  async () => {
    await scene(["window"], "menu", async (page, inPart) => {
      await inPart.getByRole("button", { name: "Open" }).click();
      await page.getByRole("menuitem", { name: "Locked" }).click({ force: true });
      await escape(page);
      expect(await popups(page)).toBe(0);
      await expectOpen(page, ["window"]);
      await expectFocus(inPart.getByRole("button", { name: "Open" }));
      await closeOneByOne(page, ["window"]);
    });
  },
  timeout,
);

/** A part that uses Escape itself without opening anything: what makes it do so, and what shows that it still does. */
type Own = { part: Part; start: (page: Page, inPart: Locator) => Promise<void>; shows: (inPart: Locator) => Promise<boolean> };
const field = (inPart: Locator) => inPart.locator("input:visible, textarea:visible").first();
const type = (text: string) => async (page: Page, inPart: Locator) => {
  await field(inPart).focus();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
};
const holds = (text: string) => async (inPart: Locator) => (await field(inPart).inputValue()) === text;
const has = (selector: string) => async (inPart: Locator) => (await inPart.locator(selector).count()) > 0;
const own: Own[] = [
  { part: "time", start: type("9"), shows: holds("9") },
  { part: "number", start: type("9"), shows: holds("39") },
  { part: "search", start: type("abc"), shows: holds("abc") },
  { part: "text", start: type("abc"), shows: holds("abc") },
  { part: "emojiPanel", start: type("cat"), shows: holds("cat") },
  { part: "markdown", start: type("hi @ad"), shows: has(".k2b-completion-ghost") },
  { part: "editor", start: type("hi @ad"), shows: has(".k2b-completion-ghost") },
  { part: "suggestion", start: type(""), shows: has("[data-suggestion]") },
  {
    part: "rename",
    start: async (page, inPart) => {
      await inPart.getByRole("treeitem").first().focus();
      await page.keyboard.press("F2");
    },
    shows: has("input"),
  },
  {
    part: "reply",
    start: async (_page, inPart) => {
      await inPart.getByPlaceholder("Reply").focus();
      await inPart.locator("textarea").focus();
    },
    shows: has("textarea"),
  },
  {
    part: "table",
    start: async (page, inPart) => {
      await inPart.locator("button[aria-expanded]:visible").first().focus();
      await page.keyboard.press("Enter");
    },
    shows: has(".k2-row-detail"),
  },
  {
    part: "digest",
    start: async (page, inPart) => {
      await inPart.locator(".k2-event-toggle").focus();
      await page.keyboard.press("Enter");
    },
    shows: has('.k2-event-toggle[aria-expanded="true"]'),
  },
  {
    part: "chapters",
    start: async (page, inPart) => {
      await inPart.locator(".k2b-chat-chapters [data-index='0']").focus();
      await page.keyboard.press("ArrowDown");
    },
    shows: has(".k2b-chat-chapters__card"),
  },
  {
    part: "days",
    start: async (page, inPart) => {
      await inPart.locator(".k2b-calendar-month [tabindex='0']").first().focus();
      await page.keyboard.press("Shift+ArrowRight");
    },
    shows: has(".k2b-calendar-month [data-selected]"),
  },
  {
    part: "hours",
    start: async (page, inPart) => {
      await inPart.locator(".k2b-calendar-gap__button[tabindex='0']").first().focus();
      await page.keyboard.press("Shift+ArrowDown");
    },
    shows: has(".k2b-calendar-ghost"),
  },
];
describe("a part that uses Escape itself keeps what is around it open", () => {
  for (const { part, start, shows } of own)
    test(
      part,
      async () => {
        for (const container of ["dialog", "window", "classic"] as const)
          await scene([container], part, async (page, inPart) => {
            await start(page, inPart);
            await settled(page);
            const until = performance.now() + 3000;
            while (!(await shows(inPart)) && performance.now() < until) await page.waitForTimeout(20);
            expect(await shows(inPart)).toBe(true);
            await escape(page);
            await expectOpen(page, [container]);
            expect(await shows(inPart)).toBe(false);
            expect(await inPart.evaluate((element) => element.contains(document.activeElement))).toBe(true);
            await subject(page, container).focus();
            await closeOneByOne(page, [container]);
          });
      },
      timeout,
    );
});

// WebKit's driver has no input method.
if (browserName === "chromium")
  test(
    "Escape that ends an input method's composition closes neither a window nor a v2 dialog",
    async () => {
      for (const container of ["window", "dialog"] as const)
        await scene([container], "none", async (page) => {
          const input = await page.context().newCDPSession(page);
          await subject(page, container).focus();
          await page.keyboard.press("End");
          await input.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
          const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
          await input.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
          await input.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
          await input.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
          await expectOpen(page, [container]);
          await closeOneByOne(page, [container]);
        });
    },
    timeout,
  );
