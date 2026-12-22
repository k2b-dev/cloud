import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { parseSignature, svgToDrawing } from "../inputs/signature";

let browser: Browser;
let script: string;
const css = await Bun.file(import.meta.dir + "/v2.css").text();
beforeAll(async () => {
  [browser, script] = await Promise.all([launchBrowser(), bundleV2Entry("v2-signature.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const pad = (page: Page) => page.getByRole("img", { name: "Sign anywhere with a finger or pen" });
const read = async (page: Page) => parseSignature(await page.locator('input[name="signature"]').inputValue());

async function withField(run: (page: Page) => Promise<void>, { params = "", width = 390, lang = "en", hasTouch = true } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch, reducedMotion: "reduce" });
  page.setDefaultTimeout(7500);
  const errors = pageErrors(page);
  try {
    await page.route("https://example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${lang}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
   body{margin:0} #root{position:fixed;inset:0}.ti{display:inline-block;width:1em;height:1em}</style>
   <body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto("https://example.test/?" + params);
    await page.addScriptTag({ content: script });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

async function start(page: Page) {
  await button(page, "Sign").tap();
  await pad(page).waitFor();
  await settled(page);
}
async function line(page: Page, x = 8, y = 110) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 92, y + 44, { steps: 10 });
  await page.mouse.up();
  await settled(page);
}

test(
  "a full surface takes edge strokes, keeps the accepted value on cancel and commits only on Done",
  () =>
    withField(async (page) => {
      const view = pad(page);
      const done = button(page, "Done");
      await start(page);
      expect(await view.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
      await page.touchscreen.tap(8, 215);
      expect(await done.isDisabled()).toBe(true);
      expect(await view.locator("path").count()).toBe(0);
      await line(page);
      expect(await read(page)).toBeNull();
      await page.mouse.move(28, 253);
      await page.mouse.down();
      expect(await done.isDisabled()).toBe(true);
      await page.mouse.move(60, 269);
      await page.mouse.up();
      await done.tap();
      await view.waitFor({ state: "detached" });
      await settled(page);
      const accepted = await read(page);
      expect(accepted?.kind).toBe("drawn");
      expect(svgToDrawing(accepted!.svg)?.strokes.length).toBe(2);
      expect(await button(page, "Edit signature").evaluate((element) => element === document.activeElement)).toBe(true);
      await button(page, "Edit signature").press("Enter");
      await button(page, "Clear drawing").tap();
      expect(await done.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await view.waitFor({ state: "detached" });
      expect(await read(page)).toEqual(accepted);
      expect(await page.locator("output").innerText()).toBe("1");
      await button(page, "Remove signature").tap();
      expect(await read(page)).toBeNull();
    }),
  30000,
);

test(
  "a vertical mouse stroke draws on the tablet instead of dragging the sheet",
  () =>
    withField(
      async (page) => {
        await button(page, "Sign").click();
        const view = pad(page);
        await view.waitFor();
        await settled(page);
        const before = await view.boundingBox();
        await page.mouse.move(240, 420);
        await page.mouse.down();
        await page.mouse.move(256, 545, { steps: 8 });
        await settled(page);
        expect(await view.boundingBox()).toEqual(before);
        expect(await view.locator("path").count()).toBe(1);
        await page.mouse.move(289, 294, { steps: 10 });
        await page.mouse.up();
        await settled(page);
        expect(await page.locator(".k2-signature-status").textContent()).toBe("");
        expect(await view.locator("path").evaluate((path) => path.getBoundingClientRect().height)).toBeGreaterThan(240);
        await button(page, "Done").click();
        await view.waitFor({ state: "detached" });
        expect((await read(page))?.kind).toBe("drawn");
      },
      { width: 820, hasTouch: false },
    ),
  30000,
);

test(
  "only the pen remains after a palm takes the first contact, cancellation drops live ink and a reset clears the draft",
  () =>
    withField(async (page) => {
      await start(page);
      const view = pad(page);
      const send = (type: string, pointerId: number, x: number, pressure = 0.6) =>
        view.evaluate(
          (e, args) => {
            e.dispatchEvent(
              new PointerEvent(args.type, {
                bubbles: true,
                pointerType: args.pointerId === 1 ? "touch" : "pen",
                pointerId: args.pointerId,
                clientX: args.x,
                clientY: 120 + args.pointerId * 55,
                pressure: args.pressure,
                button: 0,
                buttons: 1,
              }),
            );
          },
          { type, pointerId, x, pressure },
        );
      await send("pointerdown", 1, 100);
      await send("pointermove", 1, 140);
      await send("pointerdown", 2, 8, 0.2);
      await send("pointermove", 2, 58, 0.9);
      await send("pointerup", 1, 200);
      await send("pointerup", 2, 140, 0.9);
      const stroke = view.locator("path");
      expect(await stroke.count()).toBe(1);
      const first = await stroke.getAttribute("d");
      expect(first).toContain("M8 ");
      await send("pointerdown", 3, 24);
      await send("pointermove", 3, 300);
      await send("pointercancel", 3, 300);
      expect(await stroke.getAttribute("d")).toBe(first);
      await page.evaluate(() => window.dispatchEvent(new Event("reset-signer")));
      await view.waitFor({ state: "detached" });
      expect(await button(page, "Sign").isDisabled()).toBe(true);
      expect(await read(page)).toBeNull();
    }),
  30000,
);

test(
  "rotating and continuing at both edges keeps the paths visible and undo restores the earlier scale",
  () =>
    withField(async (page) => {
      await start(page);
      const view = pad(page);
      await line(page, 15, 400);
      const initial = await view.getAttribute("viewBox");
      await page.setViewportSize({ width: 1180, height: 820 });
      await settled(page);
      expect(await view.boundingBox()).toEqual({ x: 0, y: 0, width: 1180, height: 820 });
      await line(page, 8, 200);
      await page.setViewportSize({ width: 320, height: 590 });
      await settled(page);
      const paths = await view.locator("path").evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
        }),
      );
      expect(paths).toEqual([true, true]);
      await button(page, "Undo last stroke").tap();
      expect(await view.getAttribute("viewBox")).toBe(initial);
      await button(page, "Undo last stroke").tap();
      expect(await button(page, "Done").isDisabled()).toBe(true);
    }),
  30000,
);

test(
  "voice commands can use the German words on the drawing controls, including after the buttons shrink to icons",
  () =>
    withField(
      async (page) => {
        await button(page, "Unterschreiben").tap();
        const dialog = page.getByRole("dialog", { name: "Unterschrift" });
        await dialog.waitFor();
        await line(page);
        const clear = dialog.getByRole("button", { name: /leeren/i });
        expect(await clear.allInnerTexts()).toEqual(["Leeren"]);
        expect(await dialog.getByRole("button", { name: /rückgängig/i }).allInnerTexts()).toEqual(["Rückgängig"]);
        await page.setViewportSize({ width: 390, height: 844 });
        await settled(page);
        expect(await clear.innerText()).toBe("");
        await clear.tap();
        expect(await button(page, "Fertig").isDisabled()).toBe(true);
      },
      { width: 820, lang: "de-AT" },
    ),
  30000,
);

test("a typed name stays local until accepted, inherits the field and the alternative can be omitted", async () => {
  await withField(
    async (page) => {
      expect(await page.locator('.k2-field-required[data-text="Required"]:visible').count()).toBe(2);
      expect(await page.getByLabel("Name", { exact: true }).getAttribute("required")).not.toBeNull();
      expect(await page.getByRole("textbox", { name: "Name", exact: true }).getAttribute("required")).not.toBeNull();
      const group = page.getByRole("group", { name: "Signature", exact: true });
      expect(await group.getAttribute("aria-invalid")).toBe("true");
      await button(page, "Type your name").press("Enter");
      const field = page.getByRole("textbox", { name: "Full name" });
      expect(await field.getAttribute("autocomplete")).toBe("off");
      await field.fill("   ");
      expect(await button(page, "Use name").isDisabled()).toBe(true);
      await field.fill("Lina <Vogt>");
      expect(await read(page)).toBeNull();
      await field.press("Enter");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      const value = await read(page);
      expect(value?.kind === "typed" && value.name).toBe("Lina <Vogt>");
      expect(value?.svg).toContain("&lt;Vogt&gt;");
      await button(page, "Edit name").tap();
      await field.fill("Other");
      await button(page, "Cancel").tap();
      expect(await read(page)).toEqual(value);
    },
    { params: "error=Missing" },
  );
  await withField(
    async (page) => {
      expect(await page.locator(".k2-field-required:visible").count()).toBe(0);
      expect(await button(page, "Type your name").count()).toBe(0);
      await start(page);
      await line(page);
      await button(page, "Done").tap();
      expect((await read(page))?.kind).toBe("drawn");
    },
    { params: "web&draw", width: 1440 },
  );
}, 30000);
