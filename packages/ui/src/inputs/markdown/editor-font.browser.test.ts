import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../test/browser";

// The Markdown editor draws its text twice: the textarea holds the caret and the selection, and the highlighted
// preview lies exactly on it. Both layers and the placeholder read one font from the root, mono by default and sans
// with `font="sans"`, so a character in the preview is where the textarea puts its caret.
const ui = resolve(import.meta.dir, "../../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const preset = readFileSync(resolve(ui, "dist/onest.css"), "utf8").replace(
  /url\(\.\/fonts\/([^)]+)\)/g,
  (_match, file: string) => `url(data:font/woff2;base64,${readFileSync(resolve(ui, "dist/fonts", file)).toString("base64")})`,
);
const entry = resolve(import.meta.dir, "editor-font.fixture.ts");
const fixture = `
import { createComponent, render } from "solid-js/web";
import { MarkdownEditor } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};

const text = "Guten Tag Frau Weber, wir holen die Eichentruhe am Freitag ab und bringen **zwei** Decken mit.\\nDanke!";
for (const font of ["sans", "mono"]) {
  const box = document.createElement("div");
  box.id = font;
  box.style.cssText = "width:420px;margin:16px";
  document.body.append(box);
  render(() => createComponent(MarkdownEditor, { "aria-label": font, variant: "embedded", noToolbar: true, showStats: false, lines: 5, font, value: text }), box);
}
const emphasis = document.createElement("div");
emphasis.id = "emphasis";
emphasis.style.cssText = "width:420px;margin:16px";
document.body.append(emphasis);
render(() => createComponent(MarkdownEditor, { "aria-label": "emphasis", variant: "embedded", noToolbar: true, showStats: false, lines: 3, font: "sans", value: "Wir kommen *am Freitagnachmittag* und holen die Truhe." }), emphasis);
const empty = document.createElement("div");
empty.id = "empty";
document.body.append(empty);
render(() => createComponent(MarkdownEditor, { "aria-label": "empty", variant: "embedded", noToolbar: true, showStats: false, font: "sans", placeholder: "Nachricht schreiben", value: "" }), empty);
const compact = document.createElement("div");
compact.id = "compact";
compact.style.cssText = "width:240px";
document.body.append(compact);
render(() => createComponent(MarkdownEditor, { "aria-label": "compact", value: "**Wort**", onSave() {}, onClose() {} }), compact);
const note = document.createElement("div");
note.id = "note";
note.style.cssText = "width:240px;--k2b-markdown-height:128px";
document.body.append(note);
render(() => createComponent(MarkdownEditor, { label: "Note", variant: "subtle", value: "**Lamp**", font: "sans" }), note);
const locked = document.createElement("div");
locked.id = "locked";
document.body.append(locked);
render(() => createComponent(MarkdownEditor, { label: "Locked", variant: "subtle", value: "A *fixed* value", disabled: true }), locked);
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the editor font fixture for the browser.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const load = async (fonts = "") => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.setContent(
    `<!doctype html><html><head><style>${css}</style><style>${fonts}</style></head><body class="k2b-ui" style="margin:0"></body></html>`,
  );
  await page.addScriptTag({ content: script });
  await page.locator("#mono .k2b-markdown-editor__preview").waitFor({ state: "attached" });
  await settled(page);
  return page;
};

/**
 * For each index into the text: the textarea offset at the middle of that character as the preview draws it. Equal
 * fonts on both layers give back the same index; a different font on one layer drifts along the line.
 */
const caretAtPreview = (page: Page, editor: string, indices: number[]) =>
  page.evaluate(
    ({ editor, indices }) => {
      const root = document.getElementById(editor)!;
      const preview = root.querySelector<HTMLElement>(".k2b-markdown-editor__preview")!;
      const textarea = root.querySelector<HTMLTextAreaElement>("textarea")!;
      const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      const at = (index: number) => {
        let rest = index;
        for (const node of nodes) {
          if (rest < node.length) return { node, offset: rest };
          rest -= node.length;
        }
        throw new Error(`No preview character at ${index}`);
      };
      return indices.map((index) => {
        const { node, offset } = at(index);
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getBoundingClientRect();
        // The left edge of the character, a pixel inside it, on its line's middle: the caret before it.
        const position = document.caretPositionFromPoint(rect.left + 1, rect.top + rect.height / 2);
        return { index, char: textarea.value[index], node: position?.offsetNode === textarea, offset: position?.offset };
      });
    },
    { editor, indices },
  );

test("the subtle editor respects its parent's height, keyboard focus inside the bar, disabled state and the unsaved value", async () => {
  const page = await load();
  try {
    const textarea = page.getByRole("textbox", { name: "Note", exact: true });
    const bar = page.locator("#note").getByRole("toolbar");
    const editor = page.locator("#note .k2b-markdown-editor");
    await page.locator("#note strong").waitFor();
    expect(await editor.evaluate((field) => field.clientHeight)).toBeLessThan(60);
    await textarea.focus();
    await bar.waitFor();
    expect(await editor.evaluate((field) => field.getBoundingClientRect().height)).toBe(128);
    await textarea.fill("First line\nSecond line");
    await textarea.press("Shift+Tab");
    await bar.locator("button:focus").waitFor();
    await page.keyboard.press("End");
    expect(
      await bar
        .getByRole("button")
        .last()
        .evaluate((control) => control === document.activeElement),
    ).toBe(true);
    await page.keyboard.press("Tab");
    expect(await textarea.evaluate((input) => input === document.activeElement)).toBe(true);
    await textarea.press("Escape");
    await bar.waitFor({ state: "hidden" });
    expect(await textarea.inputValue()).toBe("First line\nSecond line");
    const locked = page.getByRole("textbox", { name: "Locked" });
    await page.locator("#locked em").click();
    expect(await locked.isDisabled()).toBe(true);
    expect(await page.locator("#locked .ti-pencil, #locked [role=toolbar]").count()).toBe(0);
  } finally {
    await page.close();
  }
});

test("the narrow standalone field keeps all formats on one line beside Save and Close", async () => {
  const page = await load();
  try {
    const toolbar = page.locator("#compact [role=toolbar]");
    await toolbar.scrollIntoViewIfNeeded();
    const tools = toolbar.locator(".k2b-markdown-editor__tools");
    const buttons = tools.getByRole("button");
    await settled(page);
    const shape = await toolbar.evaluate((bar) => {
      const box = bar.getBoundingClientRect();
      const buttons = [...bar.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
      return {
        height: box.height,
        inset: buttons[0]!.left - box.left,
        rows: new Set(buttons.map((button) => button.top)).size,
        visibleActions: buttons.slice(-2).every((button) => button.left >= box.left && button.right <= box.right),
        buttons: buttons.length,
      };
    });
    expect(shape).toEqual({ height: 26, inset: 3, rows: 1, visibleActions: true, buttons: 12 });
    await buttons.first().focus();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    expect(await buttons.last().evaluate((button) => document.activeElement === button)).toBe(true);
    expect(await tools.evaluate((row) => row.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.press("Home");
    expect(await tools.evaluate((row) => row.scrollLeft)).toBe(0);
  } finally {
    await page.close();
  }
});

describe("MarkdownEditor font", () => {
  test("the v2 placeholder starts at the same inset as the caret", async () => {
    const page = await load();
    try {
      const insets = await page.locator("#empty").evaluate((root) => {
        root.classList.add("k2-ui");
        root.style.setProperty("--k2-edge", "20px");
        return ["textarea", ".k2b-markdown-editor__preview", ".k2b-markdown-editor__placeholder"].map((selector) => {
          const css = getComputedStyle(root.querySelector(selector)!);
          return [css.paddingTop, css.paddingLeft, css.paddingRight];
        });
      });
      expect(insets).toEqual(Array(3).fill(["10px", "20px", "20px"]));
    } finally {
      await page.close();
    }
  });

  test("font=sans draws text, preview, and placeholder in the sans font; the default stays mono", async () => {
    const page = await load();
    try {
      const fonts = await page.evaluate(() => {
        const read = (id: string) => {
          const root = document.getElementById(id)!;
          const input = getComputedStyle(root.querySelector("textarea")!);
          const preview = getComputedStyle(root.querySelector(".k2b-markdown-editor__preview")!);
          const keys = ["fontFamily", "fontSize", "lineHeight", "letterSpacing", "tabSize", "paddingLeft", "paddingTop"] as const;
          return { input: input.fontFamily, same: keys.every((key) => input[key] === preview[key]) };
        };
        return { sans: read("sans"), mono: read("mono") };
      });
      const tokens = await page.evaluate(() => {
        const root = getComputedStyle(document.body);
        const placeholder = document.querySelector("#empty .k2b-markdown-editor__placeholder");
        return {
          sans: root.getPropertyValue("--k2b-font-sans"),
          mono: root.getPropertyValue("--k2b-font-mono"),
          placeholder: placeholder ? getComputedStyle(placeholder).fontFamily : "",
        };
      });
      // Browsers serialize a font list differently: spaces after commas, and WebKit drops the quotes around a name.
      const list = (value: string) =>
        value
          .split(",")
          .map((name) => name.trim().replace(/^["']|["']$/g, ""))
          .join(",");
      expect(list(fonts.sans.input)).toBe(list(tokens.sans));
      expect(list(fonts.mono.input)).toBe(list(tokens.mono));
      expect(list(tokens.placeholder)).toBe(list(tokens.sans));
      expect(fonts.sans.same).toBe(true);
      expect(fonts.mono.same).toBe(true);
    } finally {
      await page.close();
    }
  });

  test("with font=sans the caret lands on the character the preview draws, at the line end and after a break", async () => {
    const page = await load();
    try {
      const text = await page.locator("#sans textarea").inputValue();
      const breakAt = text.indexOf("\n");
      // The last characters of the first (wrapped) line, the first and last after the break.
      const indices = [breakAt - 2, breakAt - 1, breakAt + 1, text.length - 1];
      for (const editor of ["sans", "mono"]) {
        const hits = await caretAtPreview(page, editor, indices);
        expect(hits.map((hit) => [hit.node, hit.offset])).toEqual(indices.map((index) => [true, index]));
      }
    } finally {
      await page.close();
    }
  });

  test("with the Onest preset, which has no italic face, emphasis is slanted and the caret stays on the text", async () => {
    const page = await load(preset);
    try {
      await page.evaluate(() => Promise.all(["400", "600"].map((weight) => document.fonts.load(`${weight} 14px Onest`))));
      await settled(page);
      const emphasis = page.locator("#emphasis .k2b-markdown-editor__preview .md-italic").first();
      const width = () => emphasis.evaluate((element) => element.getBoundingClientRect().width);
      const slanted = { picture: await emphasis.screenshot(), width: await width() };
      const text = await page.locator("#emphasis textarea").inputValue();
      const indices = [text.indexOf("*") + 1, text.lastIndexOf("*") - 1, text.length - 1];
      const hits = await caretAtPreview(page, "emphasis", indices);
      expect(hits.map((hit) => [hit.node, hit.offset])).toEqual(indices.map((index) => [true, index]));
      // the same words without a slant: other pixels, the same width
      await page.addStyleTag({ content: "#emphasis .md-italic { font-style: normal !important; }" });
      await settled(page);
      expect((await emphasis.screenshot()).equals(slanted.picture)).toBe(false);
      expect(Math.abs((await width()) - slanted.width)).toBeLessThan(0.5);
    } finally {
      await page.close();
    }
  });
});
