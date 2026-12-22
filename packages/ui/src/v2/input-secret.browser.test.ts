import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-input-secret.client";

// "Secret anlegen" (Input mono and reveal, test/v2-input-secret.fixture.tsx), as the server sends it and hydrated, and
// in the real modal dialog (a sheet on the phone): its name, binding and value stand in the monospace
// font, hidden and shown; the value's eye shows it as text and hides it again, by pointer and by keyboard, says so with
// `aria-pressed` under one fixed name, moves nothing, and while the value shows no spelling, correction or capital
// touches it, also in a form that asks for autocorrect. The value stands nowhere in the page but in its field (no
// attribute, no text node, no comment), and the server's page and the hydrated one are the same. Light and dark, 1440
// and 390 px, and in forced colours.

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

type Options = { theme?: "light" | "dark"; width?: number; forcedColors?: boolean; live?: boolean; dialog?: boolean };
/**
 * The page as the server sent it; with `live` (the default) hydrated over it, which fails on any node made differently.
 * With `dialog` the fields stand in the real dialog instead, rendered in the browser into an empty root.
 */
const withPage = async (
  { theme = "light", width = 1440, forcedColors = false, live = true, dialog = false }: Options,
  run: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  const { html, script } = dialog ? { html: "", script: "" } : server();
  try {
    if (forcedColors) await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    if (live || dialog) {
      if (dialog) await page.evaluate(() => (window.__k2Dialog = true));
      // the test's own bundle holds the fixture, its secret too: this one script, marked, is the only node the search
      // for leaks passes by
      const bundle = await page.addScriptTag({ content: client });
      await bundle.evaluate((element) => {
        if (element instanceof Element) element.setAttribute("data-test-bundle", "");
      });
      await page.waitForFunction(() => window.__k2Hydrated === true);
      if (dialog) await page.getByRole("dialog").waitFor({ state: "visible" });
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

/**
 * Every place in the page that carries the secret, other than its field's value: any attribute of any other element,
 * and any text node or comment anywhere in the document (the server's scripts included), except the text of the one
 * script the test added itself.
 */
const leaks = (page: Page) =>
  page.evaluate((value) => {
    const input = document.querySelector('input[name="value"]');
    const bundles = document.querySelectorAll("script[data-test-bundle]");
    if (bundles.length > 1) throw new Error(`${bundles.length} scripts are marked as the test's bundle`, { cause: bundles });
    const bundle = bundles[0] ?? null;
    const found: string[] = [];
    for (const element of document.querySelectorAll("*")) {
      if (element === input) continue;
      for (const attribute of element.attributes) if (attribute.value.includes(value)) found.push(`${element.tagName} ${attribute.name}`);
    }
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentNode === bundle && bundle !== null) continue;
      if (node.nodeValue?.includes(value))
        found.push(`${node.nodeType === Node.COMMENT_NODE ? "comment" : "text"} in ${node.parentNode?.nodeName}`);
    }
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

test("the search for leaks finds the secret in a bare text node, a comment and an attribute, also beside the test's bundle", async () => {
  await withPage({}, async (page) => {
    expect(await leaks(page)).toEqual([]);
    await page.evaluate((value) => {
      document.body.append(value);
      document.head.append(document.createComment(value));
      document.querySelector("#root")!.setAttribute("data-note", value);
    }, secret);
    expect(await leaks(page)).toEqual(["DIV data-note", "comment in HEAD", "text in BODY"]);
  });
}, 30_000);

/** Shows and hides the secret by keyboard and pointer and checks its font, marks, place and that it leaks nowhere. */
const exercise = async (page: Page, { inForm }: { inForm: boolean }) => {
  const fonts = await page.evaluate(() =>
    Object.fromEntries(
      ["name", "origin", "path", "header", "value"].map((name) => [
        name,
        getComputedStyle(document.querySelector(`input[name="${name}"]`)!).fontFamily,
      ]),
    ),
  );
  // the family list as the browser writes it: Chromium quotes the first name, WebKit does not
  for (const name of ["name", "origin", "path", "header", "value"]) expect(fonts[name]).toMatch(/^"?Geist Mono"?,/);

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
      field: getComputedStyle(eye.closest(".k2-input")!).boxShadow,
    };
  });
  expect(ring).toEqual({ eye: true, visible: true, shadow: expect.stringContaining("3px"), field: "none" });
  await page.keyboard.press("Space");
  await settled(page);
  const shown = await state(page);
  // in the page the form asks for autocorrect, which its fields inherit; the shown secret says no for itself
  if (inForm) expect(await page.locator("form").getAttribute("autocorrect")).toBe("on");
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

  // Enter hides it again, the focus stays on the eye; a press of the pointer shows it
  await page.keyboard.press("Enter");
  await settled(page);
  expect(await state(page)).toMatchObject({ type: "password", pressed: "false", sign: "ti-eye", boxes: hidden.boxes });
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Passwort anzeigen");
  await page.locator('.k2-input:has(> input[name="value"]) .k2-btn').click();
  await settled(page);
  expect(await state(page)).toMatchObject({ type: "text", autocorrect: "off", pressed: "true", boxes: hidden.boxes });
};

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme} at ${width} px: a secret stands in monospace, and its eye shows and hides it without moving anything`, async () => {
      await withPage({ theme, width }, async (page) => {
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('input[name="old"]')!).fontFamily)).not.toContain("Mono");
        await exercise(page, { inForm: true });
        // a disabled secret keeps its eye, disabled
        expect(await page.locator('.k2-input:has(> input[name="old"]) .k2-btn').isDisabled()).toBe(true);
      });
    }, 30_000);

for (const width of [1440, 390])
  test(`at ${width} px the same holds in the real dialog${width < 1024 ? ", a sheet on the phone" : ""}, the focus kept inside it`, async () => {
    await withPage({ width, dialog: true }, async (page) => {
      // the dialog is modal and holds the fields
      const place = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
        const box = dialog.getBoundingClientRect();
        return {
          role: dialog.getAttribute("role"),
          modal: dialog.getAttribute("aria-modal"),
          holdsValue: dialog.contains(document.querySelector('input[name="value"]')),
          presentation: dialog.getAttribute("data-presentation"),
          bottom: Math.round(box.bottom),
          width: Math.round(box.width),
        };
      });
      expect(place).toMatchObject({ role: "dialog", modal: "true", holdsValue: true });
      if (width < 1024) expect(place).toMatchObject({ presentation: "sheet", bottom: 800, width });
      else expect(place.presentation).not.toBe("sheet");
      await exercise(page, { inForm: false });
      expect(await page.evaluate(() => document.querySelector(".k2-dialog")!.contains(document.activeElement))).toBe(true);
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
    const field = page.locator('.k2-input:has(> input[name="value"])');
    await page.locator('input[name="value"]').focus();
    await settled(page);
    expect(await field.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await field.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
    // the ring's shadow is gone in forced colours; the system's focus colour draws the outline instead
    expect(resting.outline).toStartWith("none");
    expect((await look()).outline).toBe("solid 2px");
  });
}, 30_000);
