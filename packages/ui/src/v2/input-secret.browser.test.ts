import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-input-secret.client";

// "Secret anlegen" (Input mono and reveal, test/v2-input-secret.client.tsx): its name and binding stand in the
// monospace font, its value in the text font; the value's eye shows it as text and hides it again,
// by pointer and by keyboard, says so with `aria-pressed` under one fixed name, moves nothing, and the value stands
// nowhere in the page but in its field. Light and dark, 1440 and 390 px, and in forced colours.

const secret = "sk-live-4f9a2c71e0b84d3e";
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-input-secret.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Options = { theme?: "light" | "dark"; width?: number; forcedColors?: boolean };
const withPage = async ({ theme = "light", width = 1440, forcedColors = false }: Options, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    if (forcedColors) await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

/** The value's field: its eye's state, the field's kind of text, and where field, text and eye stand. */
const state = (page: Page) =>
  page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('input[name="value"]')!;
    const field = input.closest<HTMLElement>(".k2-input")!;
    const eye = field.querySelector<HTMLButtonElement>(".k2-input-end > .k2-btn")!;
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      type: input.type,
      value: input.value,
      spellcheck: input.getAttribute("spellcheck"),
      autocapitalize: input.getAttribute("autocapitalize"),
      name: eye.getAttribute("aria-label"),
      pressed: eye.getAttribute("aria-pressed"),
      sign: [...eye.querySelector(".k2-icon")!.classList].find((name) => name.startsWith("ti-")),
      boxes: { field: box(field), input: box(input), eye: box(eye) },
    };
  });

/** Every place in the page that carries the secret, other than its field's value. */
const leaks = (page: Page) =>
  page.evaluate((value) => {
    const input = document.querySelector('input[name="value"]');
    const found: string[] = [];
    for (const element of document.querySelectorAll("*")) {
      if (element === input) continue;
      for (const attribute of element.attributes) if (attribute.value.includes(value)) found.push(`${element.tagName} ${attribute.name}`);
    }
    if (document.body.textContent?.includes(value)) found.push("text");
    return found;
  }, secret);

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme} at ${width} px: a secret stands in monospace, and its eye shows and hides it without moving anything`, async () => {
      await withPage({ theme, width }, async (page) => {
        const fonts = await page.evaluate(() =>
          Object.fromEntries(
            ["name", "origin", "path", "header", "value"].map((name) => [
              name,
              getComputedStyle(document.querySelector(`input[name="${name}"]`)!).fontFamily,
            ]),
          ),
        );
        // the family list as the browser writes it: Chromium quotes the first name, WebKit does not
        for (const name of ["name", "origin", "path", "header"]) expect(fonts[name]).toMatch(/^"?Geist Mono"?,/);
        expect(fonts.value).not.toContain("Mono");

        const hidden = await state(page);
        expect(hidden).toMatchObject({ type: "password", value: secret, name: "Passwort anzeigen", pressed: "false", sign: "ti-eye" });
        expect(await leaks(page)).toEqual([]);

        // from the value, Tab reaches the eye, which shows its focus; Space shows the value
        await page.locator('input[name="value"]').focus();
        await page.keyboard.press("Tab");
        await settled(page);
        const ring = await page.evaluate(() => {
          const eye = document.activeElement as HTMLElement;
          return {
            eye: eye.matches('.k2-input-end > .k2-btn[aria-label="Passwort anzeigen"]'),
            visible: eye.matches(":focus-visible"),
            shadow: getComputedStyle(eye).boxShadow,
          };
        });
        expect(ring).toEqual({ eye: true, visible: true, shadow: expect.stringContaining("3px") });
        await page.keyboard.press("Space");
        await settled(page);
        const shown = await state(page);
        expect(shown).toMatchObject({
          type: "text",
          value: secret,
          spellcheck: "false",
          autocapitalize: "off",
          name: "Passwort anzeigen",
          pressed: "true",
          sign: "ti-eye-off",
        });
        expect(shown.boxes).toEqual(hidden.boxes);
        expect(await leaks(page)).toEqual([]);

        // Enter hides it again; a press of the pointer shows it
        await page.keyboard.press("Enter");
        await settled(page);
        expect(await state(page)).toMatchObject({ type: "password", pressed: "false", sign: "ti-eye", boxes: hidden.boxes });
        await page.locator('.k2-input:has(> input[name="value"]) .k2-btn').click();
        await settled(page);
        expect(await state(page)).toMatchObject({ type: "text", pressed: "true", boxes: hidden.boxes });

        // a disabled secret keeps its eye, disabled
        expect(await page.locator('.k2-input:has(> input[name="old"]) .k2-btn').isDisabled()).toBe(true);
      });
    }, 30_000);

test("in forced colours the eye shows its sign, and its focus as an outline in the system's colour", async () => {
  await withPage({ forcedColors: true }, async (page) => {
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const look = () =>
      page.evaluate(() => {
        const eye = document.querySelector<HTMLElement>('.k2-input:has(> input[name="value"]) .k2-btn')!;
        const style = getComputedStyle(eye);
        return {
          sign: getComputedStyle(eye.querySelector(".k2-icon")!).color,
          field: getComputedStyle(eye.closest(".k2-input")!).backgroundColor,
          outline: `${style.outlineStyle} ${style.outlineWidth}`,
          edge: style.borderTopColor,
        };
      });
    const resting = await look();
    expect(resting.sign).not.toBe(resting.field);
    await page.locator('input[name="value"]').focus();
    await page.keyboard.press("Tab");
    await settled(page);
    // the ring's shadow is gone in forced colours; the system's focus colour draws the outline instead
    expect(resting.outline).toStartWith("none");
    expect((await look()).outline).toBe("solid 2px");
  });
}, 30_000);
