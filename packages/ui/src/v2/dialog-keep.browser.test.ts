import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-keep.client";

// A dialog a person works in keeps its top (test/v2-dialog-keep.client.tsx): from the first press or key in it, content
// that grows (a part a choice shows) does not centre it again, so what stands above stays and the dialog grows down.
// Content that comes before (it loads) still centres it. A failure said in the foot moves nothing. A busy dialog stays
// open whatever asks it to close, until its action answers.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-keep.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, width = 1440, height = 900) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The dialog's top and height, the top and left of its name field, and the place and size of its buttons. */
const places = (page: Page) =>
  page.evaluate(() => {
    const at = (element: Element | null) => {
      const box = element?.getBoundingClientRect();
      return box ? `${Math.round(box.left)} ${Math.round(box.top)}` : "";
    };
    const size = (element: Element) => {
      const box = element.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
    };
    const dialog = document.querySelector(".k2-dialog")!;
    const buttons = [...dialog.querySelectorAll('[data-slot="foot"] .k2-btn')];
    return {
      top: Math.round(dialog.getBoundingClientRect().top),
      height: Math.round(dialog.getBoundingClientRect().height),
      name: at(dialog.querySelector("input")),
      buttons: buttons.map(size),
    };
  });

test("content that loads before anyone works in the dialog centres it again", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__k2Load?.());
    await settled(page);
    const { top, height } = await places(page);
    expect(Math.abs(top - (900 - height) / 2)).toBeLessThanOrEqual(1);
  });
});

test("a part a press shows keeps the dialog's top and the name where it stood; the dialog grows down", async () => {
  await withPage(async (page) => {
    const before = await places(page);
    await page.getByRole("button", { name: "Mehr zeigen" }).click();
    await page.getByText("Brutto ist Netto plus USt.").waitFor();
    await settled(page);
    const after = await places(page);
    expect(after.height).toBeGreaterThan(before.height);
    expect(after.top).toBe(before.top);
    expect(after.name).toBe(before.name);
  });
});

test("keys typed in it count as working in it: a hint under the name keeps the dialog's top", async () => {
  await withPage(async (page) => {
    const before = await places(page);
    // the name has the focus from the opening on; typing is the first deed in the dialog
    await page.keyboard.press("End");
    await page.keyboard.type("-Nord-Lager");
    await page.getByText("Ein langer Name steht im Umschalter gekürzt", { exact: false }).waitFor();
    await settled(page);
    const after = await places(page);
    expect(after.height).toBeGreaterThan(before.height);
    expect(after.top).toBe(before.top);
    expect(after.name).toBe(before.name);
  });
});

test("content that shrinks again keeps the dialog's top as well", async () => {
  await withPage(async (page) => {
    const before = await places(page);
    await page.getByRole("button", { name: "Mehr zeigen" }).click();
    await page.getByText("Brutto ist Netto plus USt.").waitFor();
    await page.getByRole("button", { name: "Weniger zeigen" }).click();
    await page.getByText("Brutto ist Netto plus USt.").waitFor({ state: "detached" });
    await settled(page);
    const after = await places(page);
    expect(after.height).toBe(before.height);
    expect(after.top).toBe(before.top);
  });
});

test("a dialog that grows taller than the window stays inside it and its content scrolls", async () => {
  await withPage(
    async (page) => {
      const before = await places(page);
      await page.getByRole("button", { name: "Mehr zeigen" }).click();
      await page.getByText("Brutto ist Netto plus USt.").waitFor();
      await settled(page);
      const after = await page.evaluate(() => {
        const dialog = document.querySelector(".k2-dialog")!;
        const body = dialog.querySelector(".k2-dialog-body")!;
        const box = dialog.getBoundingClientRect();
        return {
          top: Math.round(box.top),
          bottom: Math.round(box.bottom),
          scrolls: body.scrollHeight > body.clientHeight,
          more: dialog.getAttribute("data-more"),
        };
      });
      // it moved up only as far as it had to, and stands whole in the window
      expect(after.top).toBeLessThanOrEqual(before.top);
      expect(after.top).toBeGreaterThanOrEqual(32);
      expect(after.bottom).toBeLessThanOrEqual(360 - 32);
      expect(after.scrolls).toBe(true);
      expect(after.more).toBe("below");
    },
    1440,
    360,
  );
});

test("a busy dialog stays open on Escape, its close button and a press outside; a failure in its foot moves nothing", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    // the live region stands, empty, before anything is said in it, so its first words are announced
    expect(await dialog.getByRole("status").count()).toBe(1);
    expect(await dialog.getByRole("status").textContent()).toBe("");
    const before = await places(page);
    await dialog.getByRole("button", { name: "Speichern" }).click();
    expect(await dialog.getAttribute("aria-busy")).toBe("true");
    expect(await dialog.getByRole("button", { name: "Abbrechen" }).isDisabled()).toBe(true);
    expect(await dialog.getByRole("button", { name: /^(Schließen|Close)$/ }).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await page.mouse.click(8, 8);
    await settled(page);
    expect(await page.evaluate(() => window.__k2Closes)).toBe(0);
    await dialog.waitFor({ state: "visible" });
    // the action fails: its words stand in the foot beside the buttons, and nothing of the dialog moves
    await page.evaluate(() => window.__k2Finish?.(false));
    await dialog.getByRole("status").getByText("Die Base ließ sich nicht anlegen.").waitFor();
    await settled(page);
    expect(await places(page)).toEqual(before);
    // no longer busy: Escape closes it
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Closes)).toBe(1);
  });
});

test("390 px: a failure said in the sheet's foot stands above the buttons, which keep their 48 px, size and place", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    const before = await places(page);
    expect(before.buttons.map((box) => box.split(" ")[3])).toEqual(["48", "48"]);
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await page.evaluate(() => window.__k2Finish?.(false));
    const status = dialog.getByRole("status");
    await status.getByText("Die Base ließ sich nicht anlegen.").waitFor();
    await settled(page);
    const after = await places(page);
    expect(after.buttons).toEqual(before.buttons);
    expect(after.name).toBe(before.name);
    // its own line, above the buttons
    const statusBox = await status.boundingBox();
    expect((statusBox?.y ?? 0) + (statusBox?.height ?? 0)).toBeLessThanOrEqual(Number(after.buttons[0]?.split(" ")[1]));
    // the retry takes the words away again: the buttons still keep their size and place
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await status.getByText("Die Base ließ sich nicht anlegen.").waitFor({ state: "detached" });
    await settled(page);
    expect((await places(page)).buttons).toEqual(before.buttons);
    await page.evaluate(() => window.__k2Finish?.(true));
  }, 390);
});

test("a busy dialog keeps the focus inside: Tab goes round its controls and skips the ones that wait", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    await dialog.getByRole("button", { name: "Speichern" }).click();
    const seen = new Set<string>();
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const focused = document.activeElement;
        return {
          inside: !!focused && !!document.querySelector(".k2-dialog")?.contains(focused),
          label: focused?.textContent?.trim() || focused?.getAttribute("aria-label") || focused?.tagName || "",
        };
      });
      expect(where.inside).toBe(true);
      seen.add(where.label);
    }
    expect(seen.has("Abbrechen")).toBe(false);
    await page.evaluate(() => window.__k2Finish?.(true));
  });
});

test("390 px: a swipe down does not close a busy sheet", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await settled(page);
    const head = (await page.locator('.k2-dialog > [data-slot="head"] > .k2-bar').boundingBox())!;
    const x = head.x + 40;
    const y = head.y + head.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 500, { steps: 12 });
    await page.mouse.up();
    await settled(page);
    expect(await page.evaluate(() => window.__k2Closes)).toBe(0);
    await dialog.waitFor({ state: "visible" });
    await page.evaluate(() => window.__k2Finish?.(true));
  }, 390);
});

test("a busy dialog that succeeds closes by its action's answer", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Closes)).toBe(0);
    await page.evaluate(() => window.__k2Finish?.(true));
    await dialog.waitFor({ state: "hidden" });
  });
});
