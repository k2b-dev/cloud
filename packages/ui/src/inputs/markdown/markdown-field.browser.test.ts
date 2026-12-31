import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../../test/browser";
import type {} from "../../../test/markdown-field.client";
import type { MarkdownFieldProps } from "../../../test/markdown-field.fixture";
import { bundleV2Entry, splitV2Entry } from "../../../test/v2-bundle";

// `TextInput markdown` loads its editor when the field shows. Until then the same textarea is a plain field, so nobody
// loses a letter, the caret or the focus while the editor is on its way, and a form can be sent without it.
const css = readFileSync(resolve(import.meta.dir, "../../../dist/styles.css"), "utf8");
const ORIGIN = "http://markdown-field.test";
let browser: Browser;
let scripts: Map<string, string>;
let editorChunk: string;
let server: { render: (props: MarkdownFieldProps) => { html: string; script: string } };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2b-markdown-field-")), "server.js");
  await Bun.write(file, await bundleV2Entry("markdown-field.server.tsx", "ssr"));
  const [split, launched, rendered] = await Promise.all([splitV2Entry("markdown-field.client.tsx"), launchBrowser(), import(file)]);
  const chunk = [...split.outputs].find(([, output]) => output.entryPoint?.endsWith("/markdown/MarkdownEditor.tsx"));
  if (!chunk) throw new Error("The Markdown editor must be a chunk of its own");
  [scripts, browser, server, editorChunk] = [split.scripts, launched, rendered, chunk[0]];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Options = BrowserContextOptions & { props?: MarkdownFieldProps; served?: boolean; refuse?: boolean };
/** Opens the form with the editor held back until `release`; with `refuse` its first request fails. */
const open = async ({ props = {}, served = false, refuse = false, ...options }: Options = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  const errors = pageErrors(page);
  const held = Promise.withResolvers<void>();
  const state = { requests: 0, refuse };
  const markup = served ? server.render(props) : { html: "", script: "" };
  await page.route(`${ORIGIN}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name)
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${markup.script}<style>${css}</style></head><body class="k2b-ui" style="margin:0;padding:16px"><div id="root">${markup.html}</div></body></html>`,
      });
    if (name === editorChunk) {
      state.requests += 1;
      await held.promise;
      if (state.refuse) return route.fulfill({ status: 404 });
    }
    const body = scripts.get(name);
    return body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "text/javascript", body });
  });
  await page.goto(`${ORIGIN}/`);
  const start = async () => {
    await page.addScriptTag({ type: "module", url: `${ORIGIN}/markdown-field.client.js` });
    await page.waitForFunction(() => Boolean(window.markdownField));
    await page.evaluate((props) => window.markdownField.show(props), props);
  };
  if (!served) await start();
  return { page, errors, state, start, release: () => held.resolve(), close: () => context.close() };
};

const note = (page: Page) => page.getByRole("textbox", { name: "Note", exact: true });
const editorCame = (page: Page) => page.getByRole("toolbar", { name: "Markdown formatting" }).first().waitFor();
const heard = (page: Page) => page.evaluate(() => window.markdownField.heard);
const caret = (page: Page) =>
  note(page).evaluate((element: HTMLTextAreaElement) => ({
    value: element.value,
    start: element.selectionStart,
    end: element.selectionEnd,
    direction: element.selectionDirection,
    scroll: element.scrollTop,
    focus: document.activeElement === element,
  }));
const boxes = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      ["form", ".k2b-markdown-editor", ".k2b-markdown-editor__surface", "textarea", "#after", "button[type=submit]"].map((selector) => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
        return [selector, { x, y, width, height }];
      }),
    ),
  );

const text = "# Delivery\n\nPlease **ring twice** and mind the dog.";
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, ...(browserName === "chromium" && { isMobile: true }) };

describe(`a Markdown field in ${browserName}`, () => {
  for (const [size, options] of [
    ["1440 px", {}],
    ["390 px", phone],
  ] as const)
    for (const [state, props] of [
      ["with text", { value: text }],
      ["empty", {}],
      ["with an error", { value: text, error: "Too short" }],
      ["disabled", { value: text, disabled: true }],
    ] as const)
      test(`the server's field, the browser's first field and the editor stand in the same place: ${state}, ${size}`, async () => {
        const { page, errors, start, release, close } = await open({ ...options, props, served: true });
        try {
          await settled(page);
          const fromServer = await boxes(page);
          await note(page).evaluate((element) => Object.assign(window, { served: element }));
          expect(await note(page).inputValue()).toBe("value" in props ? props.value : "");
          await start();
          await settled(page);
          expect(await boxes(page)).toEqual(fromServer);
          // The plain field shows its own text; nothing highlighted lies under it yet.
          expect(await page.locator(".k2b-markdown-editor__preview").count()).toBe(0);
          expect(await note(page).evaluate((element) => getComputedStyle(element).webkitTextFillColor)).not.toBe("rgba(0, 0, 0, 0)");
          const plain = await note(page).evaluate((element: HTMLTextAreaElement) => ({
            name: element.name,
            required: element.required,
            maxLength: element.maxLength,
            disabled: element.disabled,
            described: element
              .getAttribute("aria-describedby")
              ?.split(" ")
              .map((id) => document.getElementById(id)?.textContent),
          }));
          expect(plain).toEqual({
            name: "note",
            required: true,
            maxLength: 4000,
            disabled: "disabled" in props,
            described: ["The driver reads it.", ...("error" in props ? [props.error] : [])],
          });
          release();
          await editorCame(page);
          await settled(page);
          expect(await boxes(page)).toEqual(fromServer);
          // The editor works in the very field that the server sent.
          expect(await note(page).evaluate((element) => element === Reflect.get(window, "served"))).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      }, 30_000);

  test("every letter typed while the editor comes stays in order, with the caret and the focus", async () => {
    const { page, errors, release, close } = await open();
    try {
      await note(page).focus();
      const first = "The quick brown fox jumps over the lazy dog. ".repeat(3);
      await page.keyboard.type(first);
      expect(await heard(page).then(({ changes }) => changes.at(-1))).toBe(first);
      // The editor arrives between two letters of this sentence.
      const typing = page.keyboard.type(first);
      release();
      await Promise.all([typing, editorCame(page)]);
      await page.keyboard.type("Done.");
      const all = `${first}${first}Done.`;
      expect(await caret(page)).toMatchObject({ value: all, start: all.length, end: all.length, focus: true });
      const { changes, commits } = await heard(page);
      expect(changes).toEqual([...all].map((_, index) => all.slice(0, index + 1)));
      // The page still learns once, on leaving the field, that the text is final.
      expect(commits).toEqual([]);
      await page.getByRole("button", { name: "Send" }).focus();
      await page.waitForFunction(() => window.markdownField.heard.commits.length > 0);
      expect(await heard(page).then(({ commits }) => commits)).toEqual([all]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  test("a selection, the scroll position and undo stay when the editor comes", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}`).join("\n");
    const { page, errors, release, close } = await open({ props: { value: lines } });
    try {
      await note(page).focus();
      await note(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 0));
      await page.keyboard.type("Typed ");
      await note(page).evaluate((element: HTMLTextAreaElement) => {
        element.setSelectionRange(120, 150, "backward");
        element.scrollTop = 200;
      });
      const before = await caret(page);
      expect(before).toMatchObject({ start: 120, end: 150, direction: "backward", focus: true });
      expect(before.scroll).toBeGreaterThan(0);
      release();
      await editorCame(page);
      await settled(page);
      expect(await caret(page)).toEqual(before);
      expect(await page.locator(".k2b-markdown-editor__preview").evaluate((layer) => layer.scrollTop)).toBe(before.scroll);
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction((lines) => document.querySelector("textarea")!.value === lines, lines);
      expect(await heard(page).then(({ changes }) => changes.at(-1))).toBe(lines);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  // Only Chromium lets a test drive an input method.
  test.skipIf(browserName !== "chromium")("a word that an input method still composes survives the editor", async () => {
    const { page, errors, release, close } = await open();
    try {
      await note(page).focus();
      await page.keyboard.type("Say ");
      const input = await page.context().newCDPSession(page);
      const compose = (text: string) =>
        input.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      await compose("に");
      await compose("にほ");
      release();
      await editorCame(page);
      await settled(page);
      expect(await caret(page)).toMatchObject({ value: "Say にほ", start: 6, focus: true });
      await compose("にほん");
      await input.send("Input.insertText", { text: "日本" });
      await page.keyboard.type("!");
      expect(await caret(page)).toMatchObject({ value: "Say 日本!", start: 7, focus: true });
      expect(await heard(page).then(({ changes }) => changes.at(-1))).toBe("Say 日本!");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("the plain field uses the editor's keys harmlessly, and its form can be sent before the editor is there", async () => {
    const { page, errors, state, release, close } = await open({ props: { abbreviations: { brb: "be right back" } } });
    try {
      // Required and still empty, so the form does not go.
      await page.getByRole("button", { name: "Send" }).click();
      expect(await heard(page).then(({ sent }) => sent)).toEqual([]);
      await note(page).focus();
      await page.evaluate(() => {
        const taken: string[] = [];
        Object.assign(window, { taken });
        // The form stands for a dialog around the field, which hears a key on its own element.
        document.querySelector("form")!.addEventListener("keydown", (event) => {
          if (event.defaultPrevented) taken.push(event.shiftKey ? event.code : event.key);
        });
      });
      await page.keyboard.type("- one");
      await page.keyboard.press("Enter");
      await page.keyboard.type("two");
      const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(navigator.platform));
      const mod = mac ? "Meta" : "Control";
      for (const key of ["b", "i", "e", "k", "Shift+Digit1", "Shift+Digit8"]) await page.keyboard.press(`${mod}+${key}`);
      expect(await caret(page)).toMatchObject({ value: "- one\ntwo", start: 9, focus: true });
      expect(await page.evaluate(() => Reflect.get(window, "taken"))).toEqual(["b", "i", "e", "k", "Digit1", "Digit8"]);
      await page.keyboard.press(`${mod}+Enter`);
      expect(await heard(page).then(({ submits }) => submits)).toEqual(["- one\ntwo"]);
      // Escape leaves a field with suggestions, as in the editor, and nothing around the field uses it too.
      await page.keyboard.press("Escape");
      expect(await caret(page)).toMatchObject({ focus: false });
      expect(await page.evaluate(() => Reflect.get(window, "taken").slice(-2))).toEqual(["Enter", "Escape"]);
      await page.getByRole("button", { name: "Send" }).click();
      expect(await heard(page).then(({ sent }) => sent.map((value) => value?.replaceAll("\r\n", "\n")))).toEqual(["- one\ntwo"]);
      expect(state.requests).toBe(1);
      release();
      await editorCame(page);
      await note(page).selectText();
      await page.keyboard.press(`${mod}+b`);
      expect(await note(page).inputValue()).toBe("**- one\ntwo**");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  test("text typed into the server's field before the page's script comes stays and reaches the page", async () => {
    const { page, errors, start, release, close } = await open({ served: true, props: { value: "Hello" } });
    try {
      await note(page).focus();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(" there");
      const before = await caret(page);
      await start();
      expect(await caret(page)).toEqual(before);
      expect(await heard(page).then(({ changes }) => changes)).toEqual([before.value]);
      release();
      await editorCame(page);
      expect(await caret(page)).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("a dialog's Markdown field has the focus at once and keeps it, and Enter writes a new line", async () => {
    const { page, errors, release, close } = await open();
    try {
      await page.evaluate(() => window.markdownField.ask());
      const message = page.getByRole("dialog").getByRole("textbox", { name: "Message" });
      await page.waitForFunction(() => document.activeElement?.matches("dialog textarea"));
      const dialog = page.getByRole("dialog");
      await settled(page);
      const place = await dialog.boundingBox();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Lea");
      release();
      await dialog.getByRole("toolbar").waitFor();
      await settled(page);
      expect(await dialog.boundingBox()).toEqual(place);
      await page.keyboard.press("Enter");
      await page.keyboard.type("Bye");
      expect(await message.inputValue()).toBe("Hello\nLea\nBye");
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.waitForFunction(() => window.markdownField.answers.length > 0);
      expect(await page.evaluate(() => window.markdownField.answers)).toEqual(["Hello\nLea\nBye"]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  test("an editor that cannot be loaded leaves the plain field, asks once, and the next field asks again", async () => {
    const { page, errors, state, release, close } = await open({ refuse: true });
    try {
      await note(page).focus();
      await page.keyboard.type("Ring ");
      const refused = page.waitForResponse((response) => response.url().endsWith(editorChunk) && response.status() === 404);
      release();
      await refused;
      await page.keyboard.type("twice");
      await settled(page);
      expect(await caret(page)).toMatchObject({ value: "Ring twice", focus: true });
      await page.getByRole("button", { name: "Send" }).click();
      expect(await heard(page).then(({ sent }) => sent)).toEqual(["Ring twice"]);
      expect(state.requests).toBe(1);
      state.refuse = false;
      await page.evaluate(() => window.markdownField.another());
      await editorCame(page);
      expect(state.requests).toBe(2);
      // The first field stays plain: it does not ask again behind a person's back.
      expect(await page.getByRole("toolbar").count()).toBe(1);
      expect(await note(page).inputValue()).toBe("Ring twice");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
