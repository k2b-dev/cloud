import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-side-sheet.client";

// #6194: a context column with a `Button opensSide` in its split. Beside its list where the split has room, the
// button is not there; where the split stacks it (1680 px beside an open host rail, the phone), the column gives way,
// the button shows, the split says `--k2-stacked: 1`, and the button opens the column as a drawer from the end (on the
// phone as a sheet), which gives the column back when it closes. Nothing in the list moves meanwhile.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
let client: string;
let form: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-side-sheet-"));
beforeAll(async () => {
  const file = resolve(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-side-sheet.server.tsx", "ssr"));
  const { render }: typeof import("../../test/v2-side-sheet.server") = await import(file);
  form = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-side-sheet.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (width: number, rail: number, run: (page: Page) => Promise<void>, server?: typeof form) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce", hasTouch: width < 1024 });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  // the host's rail stands left of the page's root
  const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 0 0 ${rail}px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }`;
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server?.script ?? ""}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server?.html ?? ""}</div></body></html>`,
    );
    const sent = server && (await page.locator(".k2-pane[data-side]").elementHandle());
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    if (sent) expect(await sent.evaluate((element) => element.isConnected)).toBe(true);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const state = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector<HTMLElement>(".k2-split > .k2-pane[aria-label='Belege']");
    const context = document.querySelector<HTMLElement>(".k2-split > .k2-pane[data-side]");
    const button = document.querySelector<HTMLElement>(".k2-btn[data-opens-side]");
    if (!main || !context || !button) throw new Error("side-sheet: a part is missing");
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const rows = [...main.querySelectorAll(".k2-row")].slice(0, 3).map((row) => box(row));
    return {
      main: box(main),
      context: context.getClientRects().length > 0 ? box(context) : undefined,
      contextHolds: context.querySelector(".k2-scroll")?.textContent?.includes("Zuletzt bezahlt") ?? false,
      button: button.getClientRects().length > 0,
      stacked: getComputedStyle(main).getPropertyValue("--k2-stacked").trim(),
      rows,
    };
  });

test("1920 px beside a collapsed rail: the context column stands beside, and its button is not there", async () => {
  await withPage(1920, 56, async (page) => {
    const now = await state(page);
    expect(now.context).toBeDefined();
    expect(now.context?.y).toBe(now.main.y);
    expect(now.context?.x).toBeGreaterThanOrEqual(now.main.x + now.main.width);
    expect(now.button).toBe(false);
    expect(now.stacked).toBe("");
  });
});

test("1680 px beside an open rail: the column gives way to its button, which opens it as a drawer and takes it back", async () => {
  await withPage(1680, 208, async (page) => {
    const before = await state(page);
    expect(before.context).toBeUndefined();
    expect(before.button).toBe(true);
    expect(before.stacked).toBe("1");
    expect(before.contextHolds).toBe(true);
    const button = page.getByRole("button", { name: "Auswertungen" });
    await button.click();
    const drawer = page.locator(".k2-drawer[data-k2-side]");
    await drawer.waitFor();
    await settled(page);
    const open = await drawer.evaluate((element) => {
      const { x, width } = element.getBoundingClientRect();
      return { right: x + width, width, sheet: element.getAttribute("data-presentation"), text: element.textContent ?? "" };
    });
    // from the end of the window, as wide as the column, with the column's content
    expect(Math.round(open.right)).toBe(1680);
    expect(Math.round(open.width)).toBe(360);
    expect(open.sheet).not.toBe("sheet");
    expect(open.text).toContain("Zuletzt bezahlt");
    expect(await button.getAttribute("aria-haspopup")).toBe("dialog");
    // the list stays where it stood
    const during = await state(page);
    expect(during.rows).toEqual(before.rows);
    expect(during.contextHolds).toBe(false);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await settled(page);
    const after = await state(page);
    expect(after.contextHolds).toBe(true);
    expect(after.rows).toEqual(before.rows);
    expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
    // pressed again, it opens again (now the drawer's own trigger answers it)
    await button.click();
    await drawer.waitFor();
    expect(await drawer.textContent()).toContain("Zuletzt bezahlt");
    // the window grows: the split holds the column beside again, the drawer closes and gives the column back
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.evaluate(() => {
      const root = document.getElementById("root");
      if (root) root.style.left = "56px";
    });
    await drawer.waitFor({ state: "detached" });
    await settled(page);
    const wide = await state(page);
    expect(wide.context).toBeDefined();
    expect(wide.contextHolds).toBe(true);
    expect(wide.button).toBe(false);
  });
});

// The browser skips a removed element that a ResizeObserver still watches and reports a "ResizeObserver loop" (#6766).
for (const open of [true, false])
  test(`no resize loop is reported when a new size takes the button away, with the drawer ${open ? "open" : "closed again"}`, async () => {
    await withPage(1680, 208, async (page) => {
      await page.getByRole("button", { name: "Auswertungen" }).click();
      const drawer = page.locator(".k2-drawer[data-k2-side]");
      await drawer.waitFor();
      if (!open) {
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "detached" });
      }
      await settled(page);
      const loops = await page.evaluate(
        () =>
          new Promise<string[]>((resolve) => {
            const loops: string[] = [];
            window.addEventListener("error", (event) => loops.push(event.message));
            const root = document.getElementById("root")!;
            let resized = false;
            const sizes = new ResizeObserver(() => {
              if (!resized) return;
              sizes.disconnect();
              document.querySelector(".k2-btn[data-opens-side]")!.remove();
              requestAnimationFrame(() => requestAnimationFrame(() => resolve(loops)));
            });
            sizes.observe(root);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                resized = true;
                root.style.right = "8px";
              }),
            );
          }),
      );
      expect(loops).toEqual([]);
      await drawer.waitFor({ state: "detached" });
    });
  }, 20_000);

test("390 px: the button opens the column as a sheet", async () => {
  await withPage(390, 0, async (page) => {
    const before = await state(page);
    expect(before.context).toBeUndefined();
    expect(before.button).toBe(true);
    expect(before.stacked).toBe("1");
    await page.evaluate(() => (document.documentElement.lang = "en"));
    await page.getByRole("button", { name: "Auswertungen" }).click();
    const sheet = page.locator('.k2-drawer[data-k2-side][data-presentation="sheet"]');
    await sheet.waitFor();
    expect(await sheet.textContent()).toContain("Zuletzt bezahlt");
    await sheet.getByRole("button", { name: "Close" }).waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    expect((await state(page)).contextHolds).toBe(true);
  });
});

const withForm = (width: number, run: (page: Page) => Promise<void>) => withPage(width, 0, run, form);

for (const width of [390, 1200]) {
  test(`the hydrated side keeps its head, fields and scroll until explicitly closed at ${width}px`, async () => {
    await withForm(width, async (page) => {
      const trigger = page.getByRole("button", { name: "Details" });
      const drawer = page.getByRole("dialog", { name: "Details" });
      const close = drawer.getByRole("button", { name: "Schließen" });
      const note = drawer.getByRole("textbox", { name: "Notiz" });
      const scroll = drawer.locator(".k2-pane > .k2-scroll");
      await trigger.click();
      await drawer.waitFor();
      await settled(page);
      expect(await drawer.locator('[data-slot="head"]').count()).toBe(1);
      await drawer.getByRole("button", { name: "Bezahlt" }).click();
      await drawer.getByText("Bezahlt im Dezember").waitFor({ state: "visible" });
      await note.fill("Entwurf");
      await drawer.getByRole("button", { name: "Vorschau" }).click();
      const preview = page.getByRole("dialog", { name: "Vorschau" });
      await preview.waitFor();
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      const search = drawer.getByRole("searchbox", { name: "Belege suchen" });
      await search.fill("Konto");
      await settled(page);
      const box = (await close.boundingBox())!;
      const head = (await drawer.locator('[data-slot="head"] > .k2-bar').boundingBox())!;
      const field = (await drawer.locator(".k2-input[data-search]").boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(field.x + field.width);
      expect(Math.abs(box.y + box.height / 2 - (head.y + head.height / 2))).toBeLessThanOrEqual(1);
      await scroll.evaluate((element) => (element.scrollTop = 320));
      expect(await scroll.evaluate((element) => element.scrollTop)).toBe(320);
      await close.click();
      await drawer.waitFor({ state: "detached" });
      expect(await trigger.evaluate((element) => element === document.activeElement)).toBe(true);
      await trigger.click();
      await drawer.waitFor();
      await settled(page);
      expect(await search.inputValue()).toBe("Konto");
      expect(await note.inputValue()).toBe("Entwurf");
      expect(await scroll.evaluate((element) => element.scrollTop)).toBe(320);
      await drawer.getByRole("button", { name: "Übernehmen" }).click();
      await drawer.waitFor({ state: "detached" });
      expect(await trigger.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(
        await page
          .locator(".k2-split > .k2-pane[data-side] > *")
          .evaluateAll((parts) => parts.map((part) => part.getAttribute("data-slot") ?? part.className)),
      ).toEqual(["head", "status", "k2-scroll"]);
    });
  }, 20_000);
}

test("the open field returns to its pane when the split widens and closeSide only acts inside the drawer", async () => {
  await withForm(390, async (page) => {
    const trigger = page.getByRole("button", { name: "Details" });
    const drawer = page.locator("[data-k2-side]");
    const search = page.getByRole("searchbox", { name: "Belege suchen" });
    const done = page.getByRole("button", { name: "Fertig" });
    const scroll = page.locator(".k2-pane[data-side] > .k2-scroll");
    await trigger.click();
    await search.fill("Konto");
    await scroll.evaluate((element) => (element.scrollTop = 175));
    await settled(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await drawer.waitFor({ state: "detached" });
    await settled(page);
    expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(175);
    await done.click();
    expect(await search.inputValue()).toBe("Konto");
    await trigger.waitFor({ state: "hidden" });
    await search.focus();
    await scroll.evaluate((element) => (element.scrollTop = 215));
    await settled(page);
    await page.setViewportSize({ width: 1200, height: 900 });
    await settled(page);
    expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
    await trigger.click();
    await drawer.waitFor();
    await settled(page);
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(215);
    await done.click();
    await drawer.waitFor({ state: "detached" });
    expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
  });
}, 20_000);
