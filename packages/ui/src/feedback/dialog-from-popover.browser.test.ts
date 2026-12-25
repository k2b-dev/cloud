import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/dialog-from-popover.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// A dialog that opens from a v2 popover takes the focus, and the popover stays with what was typed into it (#6704). The
// presses and keys are the person's real ones: a script's `element.click()` has no `pointerdown`.

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "src/v2/v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let script: string;
beforeAll(async () => {
  [script, browser] = await Promise.all([bundleV2Entry("dialog-from-popover.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const panel = (page: Page) => page.locator('[data-k2-part="Popover"]').filter({ hasText: "Subject" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** Beside every dialog and the panel, on nothing that takes a press. */
const beside = { x: 1400, y: 860 };
const layers = (page: Page) =>
  page.evaluate(() => (Reflect.get(globalThis, Symbol.for("ui-sdk.layers@2")) as { stack: unknown[] }).stack.length);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);

const openPanel = async (page: Page) => {
  await button(page, "New receipt").click();
  await panel(page).waitFor();
  await page.getByLabel("Subject").fill("Pallets");
  await settled(page);
};
const withPanel = async (run: (page: Page) => Promise<void>, phone = false) => {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await openPanel(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
/** The panel is there with what was typed, though nobody reaches it under a dialog. */
const kept = async (page: Page) => {
  await settled(page);
  expect(await panel(page).isVisible()).toBe(true);
  expect(await panel(page).locator("input").inputValue()).toBe("Pallets");
};
const panelGone = async (page: Page) => {
  await panel(page).waitFor({ state: "detached" });
  await settled(page);
  expect(await layers(page)).toBe(0);
};

type Kind = { opener: string; dialog: string; yes: string; answers: unknown[] };
const question: Kind = { opener: "Replace", dialog: "Replace the amount?", yes: "Replace", answers: [true, null, null] };
const steps: Kind = { opener: "Steps", dialog: "Step 1", yes: "Finish", answers: ["done", null, null] };
const details: Kind = { opener: "Details", dialog: "Receipt details", yes: "Save", answers: [] };
/** A dialog of either kind, by its heading; the panel under it is none. */
const dialogOf = (page: Page, heading: string) =>
  page.locator('dialog[open], [role="dialog"]:not([data-k2-part="Popover"]), [role="alertdialog"]').filter({
    has: page.getByRole("heading", { name: heading }),
    visible: true,
  });
const answersOf = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__k2Answers)));
const holdsFocus = (target: Locator) => target.evaluate((element) => element.contains(document.activeElement));
const openFrom = async (page: Page, from: Locator, opener: string, dialog: string) => {
  await from.getByRole("button", { name: opener, exact: true }).click();
  await dialogOf(page, dialog).waitFor();
  await kept(page);
};
/** `dialog` has closed alone, and what opened it has the focus. */
const backAt = async (page: Page, dialog: string, opener: string) => {
  await dialogOf(page, dialog).waitFor({ state: "hidden" });
  await kept(page);
  expect(await focused(page)).toBe(opener);
};

describe("a dialog opened from a v2 popover", () => {
  for (const { opener, dialog, yes, answers } of [question, steps, details])
    for (const by of ["mouse", "keyboard"] as const)
      test(`"${dialog}" closes alone with the ${by}, by its button, by Escape and by a press beside it`, async () => {
        await withPanel(async (page) => {
          const above = dialogOf(page, dialog);
          const press = async (target: Locator) => {
            if (by === "mouse") return target.click();
            await target.focus();
            await page.keyboard.press("Enter");
          };
          const ways = [() => press(above.getByRole("button", { name: yes, exact: true })), () => page.keyboard.press("Escape")];
          if (by === "mouse") ways.push(() => page.mouse.click(beside.x, beside.y));
          for (const close of ways) {
            await press(panel(page).getByRole("button", { name: opener, exact: true }));
            await above.waitFor();
            await kept(page);
            expect(await holdsFocus(above)).toBe(true);
            await close();
            await backAt(page, dialog, opener);
            expect(await layers(page)).toBe(1);
          }
          expect(await answersOf(page)).toEqual(answers.slice(0, ways.length));
          await page.keyboard.press("Escape");
          await panelGone(page);
          expect(await focused(page)).toBe("New receipt");
          await openPanel(page);
          await page.mouse.click(beside.x, beside.y);
          await panelGone(page);
        });
      }, 15_000);

  test("a question of v2 leaves the panel open, and Escape answers no", async () => {
    await withPanel(async (page) => {
      await openFrom(page, panel(page), "Leave", "Leave it?");
      await page.keyboard.press("Escape");
      await backAt(page, "Leave it?", "Leave");
      expect(await answersOf(page)).toEqual([false]);
    });
  }, 15_000);

  test("a question from a menu in the panel leaves the panel open", async () => {
    await withPanel(async (page) => {
      await panel(page).getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name: "Replace from menu" }).click();
      await dialogOf(page, question.dialog).waitFor();
      await kept(page);
      await page.keyboard.press("Escape");
      await dialogOf(page, question.dialog).waitFor({ state: "hidden" });
      await kept(page);
      await page.keyboard.press("Escape");
      await panelGone(page);
    });
  }, 15_000);

  for (const [first, second, close] of [
    [steps, { opener: "Next step", dialog: "Step 2" }, "Finish"],
    [details, { opener: "More details", dialog: "Further details" }, "Close it"],
    [details, { opener: "Ask here", dialog: question.dialog }, "Replace"],
  ] as const)
    test(`"${second.dialog}" opened from "${first.dialog}" goes first, then that one, then the panel`, async () => {
      await withPanel(async (page) => {
        await openFrom(page, panel(page), first.opener, first.dialog);
        for (const end of [
          () => dialogOf(page, second.dialog).getByRole("button", { name: close, exact: true }).click(),
          () => page.mouse.click(beside.x, beside.y),
          () => page.keyboard.press("Escape"),
        ]) {
          await openFrom(page, dialogOf(page, first.dialog), second.opener, second.dialog);
          await end();
          await backAt(page, second.dialog, second.opener);
          expect(await dialogOf(page, first.dialog).count()).toBe(1);
        }
        await page.keyboard.press("Escape");
        await backAt(page, first.dialog, first.opener);
        await page.keyboard.press("Escape");
        await panelGone(page);
      });
    }, 15_000);

  // The dialog's own answer to a lost Escape waits while a popover in front of it may take the key. The panel is behind it.
  test("an Escape the browser does not hand to the dialog still closes it above the panel", async () => {
    await withPanel(async (page) => {
      await openFrom(page, panel(page), question.opener, question.dialog);
      await page.evaluate(() =>
        window.addEventListener(
          "cancel",
          (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
          },
          { capture: true },
        ),
      );
      await page.keyboard.press("Escape");
      await backAt(page, question.dialog, question.opener);
    });
  }, 15_000);

  test("on the phone the panel's sheet stays as well, with a finger", async () => {
    await withPanel(async (page) => {
      for (const { opener, dialog, yes } of [question, steps, details]) {
        await panel(page).getByRole("button", { name: opener, exact: true }).tap();
        await dialogOf(page, dialog).waitFor();
        await kept(page);
        await dialogOf(page, dialog).getByRole("button", { name: yes, exact: true }).tap();
        await backAt(page, dialog, opener);
      }
      await page.touchscreen.tap(195, 20);
      await panelGone(page);
    }, true);
  }, 15_000);
});

describe("a v2 popover still closes", () => {
  const filter = (page: Page) => page.getByLabel("Filter");

  test("when the focus leaves it for the page, by a press, by Tab and by a script, also after a dialog", async () => {
    await withPanel(async (page) => {
      for (const leave of [
        () => filter(page).click(),
        async () => {
          await button(page, "Done").focus();
          await page.keyboard.press("Tab");
        },
        () => filter(page).focus(),
      ]) {
        await openFrom(page, panel(page), question.opener, question.dialog);
        await page.keyboard.press("Escape");
        await backAt(page, question.dialog, question.opener);
        await leave();
        await panelGone(page);
        expect(await panel(page).count()).toBe(0);
        await openPanel(page);
      }
    });
  }, 15_000);

  test("by its own button, and when another popover opens beside it", async () => {
    await withPanel(async (page) => {
      await button(page, "Done").click();
      await panelGone(page);
      await openPanel(page);
      await button(page, "Beside").click();
      await page.getByText("Text beside").waitFor();
      await panel(page).waitFor({ state: "detached" });
      await settled(page);
      expect(await layers(page)).toBe(1);
    });
  }, 15_000);

  test("when its button leaves the page under an open dialog, which stays usable", async () => {
    await withPanel(async (page) => {
      await openFrom(page, panel(page), steps.opener, steps.dialog);
      await page.evaluate(() => window.__k2RemovePanel?.());
      await panel(page).waitFor({ state: "detached" });
      await dialogOf(page, steps.dialog).getByRole("button", { name: "Finish" }).click();
      await dialogOf(page, steps.dialog).waitFor({ state: "hidden" });
      await settled(page);
      expect(await answersOf(page)).toEqual(["done"]);
      expect(await layers(page)).toBe(0);
      await filter(page).fill("Pallets");
    });
  }, 15_000);
});
