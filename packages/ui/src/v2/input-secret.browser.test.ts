import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-input-secret.client";

// "Secret anlegen" (Input mono and reveal, test/v2-input-secret.fixture.tsx), as the server sends it and hydrated: its
// name, binding and value stand in the monospace font, hidden and shown, a plain field in the text font; the value's eye
// shows it as text and hides it again, by pointer and by keyboard, says so with `aria-pressed` under one fixed name,
// moves nothing, and while the value shows no spelling, correction or capital touches it, also in a form that asks for
// autocorrect. The value stands nowhere in the page but in its field, and the server's page and the hydrated one are the
// same. Light and dark, 1440 and 390 px, and in forced colours.

const secret = "sk-live-4f9a2c71e0b84d3e";
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let server: () => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-input-secret-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-input-secret.server.tsx", "ssr"));
  ({ render: server } = (await import(serverFile)) as { render: typeof server });
  [client, browser] = await Promise.all([bundleV2Entry("v2-input-secret.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

type Options = { theme?: "light" | "dark"; width?: number; forcedColors?: boolean; live?: boolean };
/** The page as the server sent it; with `live` (the default) hydrated over it, which fails on any node made differently. */
const withPage = async (
  { theme = "light", width = 1440, forcedColors = false, live = true }: Options,
  run: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  const { html, script } = server();
  try {
    if (forcedColors) await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    if (live) {
      // the test's own bundle holds the fixture, its secret too: marked, so the search for leaks passes it by
      const bundle = await page.addScriptTag({ content: client });
      await bundle.evaluate((element) => {
        if (element instanceof Element) element.setAttribute("data-test-bundle", "");
      });
      await page.waitForFunction(() => window.__k2Hydrated === true);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The value's field: its eye's state, the field's kind of text and its marks, and where field, text and eye stand. */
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
      family: getComputedStyle(input).fontFamily,
      autocomplete: input.getAttribute("autocomplete"),
      spellcheck: input.getAttribute("spellcheck"),
      autocapitalize: input.getAttribute("autocapitalize"),
      autocorrect: input.getAttribute("autocorrect"),
      name: eye.getAttribute("aria-label"),
      pressed: eye.getAttribute("aria-pressed"),
      button: eye.type,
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
    // every text of the page, the server's scripts included, but not the test's own bundle
    for (const node of [document.head, document.body])
      for (const child of node.children)
        if (!child.hasAttribute("data-test-bundle") && child.textContent?.includes(value)) found.push(`text in ${child.tagName}`);
    return found;
  }, secret);

for (const width of [1440, 390])
  test(`at ${width} px the server's page and the hydrated one show the same hidden secret, eye and place`, async () => {
    let first: Awaited<ReturnType<typeof state>> | undefined;
    await withPage({ width, live: false }, async (page) => {
      first = await state(page);
      expect(first).toMatchObject({
        type: "password",
        autocomplete: "new-password",
        name: "Passwort anzeigen",
        pressed: "false",
        button: "button",
        sign: "ti-eye",
      });
      expect(await leaks(page)).toEqual([]);
    });
    await withPage({ width }, async (page) => {
      expect(await state(page)).toEqual(first!);
    });
  }, 30_000);

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme} at ${width} px: a secret stands in monospace, and its eye shows and hides it without moving anything`, async () => {
      await withPage({ theme, width }, async (page) => {
        const fonts = await page.evaluate(() =>
          Object.fromEntries(
            ["name", "origin", "path", "header", "value", "old"].map((name) => [
              name,
              getComputedStyle(document.querySelector(`input[name="${name}"]`)!).fontFamily,
            ]),
          ),
        );
        // the family list as the browser writes it: Chromium quotes the first name, WebKit does not
        for (const name of ["name", "origin", "path", "header", "value"]) expect(fonts[name]).toMatch(/^"?Geist Mono"?,/);
        expect(fonts.old).not.toContain("Mono");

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
        // the form asks for autocorrect, which its fields inherit; the shown secret says no for itself
        expect(await page.locator("form").getAttribute("autocorrect")).toBe("on");
        expect(shown).toMatchObject({
          type: "text",
          value: secret,
          family: expect.stringMatching(/^"?Geist Mono"?,/),
          spellcheck: "false",
          autocapitalize: "off",
          autocorrect: "off",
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
        expect(await state(page)).toMatchObject({ type: "text", autocorrect: "off", pressed: "true", boxes: hidden.boxes });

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
