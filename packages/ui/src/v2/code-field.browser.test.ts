import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-code-field.client";
import type { CodeFixtureProps } from "../../test/v2-code-field.fixture";

// A `CodeField` (test/v2-code-field.fixture.tsx): a query drawn by the app over a real text field. The server sends the
// value as the field's text, the browser brings it to life; the drawing's letters lie on the field's own, also where a
// line wraps on the phone; the box scrolls numbers and drawing together; the keys go to the app first; a popup stands
// under a place in the text. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; } #root { width: 100%; }";

let browser: Browser;
let client: string;
let render: (props: CodeFixtureProps) => { html: string; script: string };
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-code-field-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-code-field.server.tsx", "ssr"));
  ({ render } = await import(server));
  [client, browser] = await Promise.all([bundleV2Entry("v2-code-field.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** `beforeHydrate` sees the server's markup before the browser brings it to life. */
type Options = { width?: number; height?: number; dir?: "ltr" | "rtl"; beforeHydrate?: (page: Page) => Promise<void> };
const withPage = async (props: CodeFixtureProps, options: Options, run: (page: Page) => Promise<void>) => {
  const { width = 1440, height = 900, dir = "ltr" } = options;
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const server = render(props);
    await page.setContent(
      `<!doctype html><html lang="de" dir="${dir}"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.evaluate((props) => {
      window.__k2CodeProps = props;
    }, props);
    await options.beforeHydrate?.(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const area = (page: Page) => page.locator(".k2-codefield-input");
const selection = (page: Page) => area(page).evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]);
/** The box of one character of a drawn line (`index` in UTF-16 units), in the window. */
const letter = (page: Page, line: number, index: number) =>
  page.evaluate(
    ([line, index]) => {
      const cell = document.querySelectorAll(".k2-codefield-text")[line]!;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      let left = index;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (left < length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          const box = range.getClientRects()[0] ?? range.getBoundingClientRect();
          return { left: box.left, top: box.top, width: box.width, height: box.height };
        }
        left -= length;
      }
      throw new Error(`no letter ${index} in line ${line}`);
    },
    [line, index] as const,
  );
/** Each line's number and drawing: their tops and heights, rounded. */
const rows = (page: Page) =>
  page.evaluate(() => {
    const numbers = [...document.querySelectorAll<HTMLElement>(".k2-codefield-num")];
    const texts = [...document.querySelectorAll<HTMLElement>(".k2-codefield-text")];
    return numbers.map((number, index) => {
      const a = number.getBoundingClientRect();
      const b = texts[index]!.getBoundingClientRect();
      return { number: Number(number.textContent), numberTop: Math.round(a.top), textTop: Math.round(b.top), height: Math.round(b.height) };
    });
  });

const query = "SELECT name, COUNT(*) AS anzahl\n\tFROM kunden\n/* ein Kommentar\n   über zwei Zeilen */\nWHERE ort = 'Köln' -- 😀 x";

test("server markup: the value is the text field's text; each line has its number and its drawing, hidden from assistive technology", () => {
  const { html } = render({ value: query });
  expect(html).toMatch(/<textarea[^>]*>\nSELECT name, COUNT\(\*\) AS anzahl\n\tFROM kunden\n/);
  const numbers = [...html.matchAll(/class="k2-codefield-num"[^>]*>(?:<!--[^>]*-->)*(\d+)/g)].map((match) => match[1]);
  expect(numbers).toEqual(["1", "2", "3", "4", "5"]);
  expect(html).toMatch(/class="k2-codefield-num"[^>]*aria-hidden="true"/);
  expect(html).toMatch(/class="k2-codefield-text" aria-hidden="true"/);
  expect(html).toMatch(/<span[^>]*class="k2-codefield-token" data-kind="keyword"[^>]*>SELECT<\/span>/);
  // the block comment's second line is drawn as a comment as well
  expect(html).toMatch(/<span[^>]*class="k2-codefield-token" data-kind="comment"[^>]*> {3}über zwei Zeilen \*\/<\/span>/);
  expect(html).toMatch(/<textarea[^>]*aria-label="Abfrage"[^>]*aria-describedby="code-error"/);
});

test("hydration keeps the server's lines, and the text field holds the value", async () => {
  await withPage({ value: query }, {}, async (page) => {
    expect(await area(page).inputValue()).toBe(query);
    expect((await rows(page)).map((row) => row.number)).toEqual([1, 2, 3, 4, 5]);
    expect(await page.locator(".k2-codefield-token[data-kind='string']").textContent()).toBe("'Köln'");
  });
});

for (const width of [1440, 390])
  test(`at ${width} px the drawing's letters lie on the text field's: a press on a drawn letter puts the caret before it`, async () => {
    const long = `SELECT ${Array.from({ length: 12 }, (_, index) => `spalte_${index}`).join(", ")} FROM t`;
    const value = `${query}\n${long}`;
    await withPage({ value }, { width }, async (page) => {
      const lineStart = (line: number) => value.split("\n").slice(0, line).join("\n").length + (line > 0 ? 1 : 0);
      // a plain letter, one after a tab, one after an emoji, and one far along the long line (on its second row at 390)
      const places: [number, number][] = [
        [0, 7],
        [1, 2],
        [4, value.split("\n")[4]!.indexOf("x")],
        [5, long.indexOf("spalte_9")],
      ];
      for (const [line, index] of places) {
        const box = await letter(page, line, index);
        await page.mouse.click(box.left + box.width * 0.2, box.top + box.height / 2);
        expect(await selection(page)).toEqual([lineStart(line) + index, lineStart(line) + index]);
      }
      await settled(page);
      const drawn = await rows(page);
      // a number stands at the top of its line, also of a wrapped one
      for (const row of drawn) expect(row.numberTop).toBe(row.textTop);
      if (width === 390) {
        expect(drawn[5]!.height).toBeGreaterThanOrEqual(42);
        expect(drawn[5]!.height % 21).toBe(0);
      } else expect(drawn.map((row) => row.height)).toEqual(drawn.map(() => 21));
    });
  });

test("three lines high at least, grows to 18, then scrolls numbers and drawing together; the numbers stay when it scrolls sideways", async () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `SELECT ${index + 1}`).join("\n");
  const height = (page: Page) => page.locator(".k2-codefield-scroll").evaluate((element) => element.getBoundingClientRect().height);
  await withPage({ value: "SELECT 1" }, {}, async (page) => {
    expect(await height(page)).toBe(3 * 21 + 16);
    await page.evaluate((value) => window.__code.setValue(value), lines(10));
    await settled(page);
    expect(await height(page)).toBe(10 * 21 + 16);
    await page.evaluate((value) => window.__code.setValue(value), `${lines(40)}\n${"x".repeat(400)}`);
    await settled(page);
    expect(await height(page)).toBe(18 * 21 + 16);
    const moved = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".k2-codefield-scroll")!;
      const at = () => ({
        number: document.querySelectorAll(".k2-codefield-num")[20]!.getBoundingClientRect(),
        text: document.querySelectorAll(".k2-codefield-text")[20]!.getBoundingClientRect(),
        field: document.querySelector(".k2-codefield-input")!.getBoundingClientRect(),
      });
      const before = at();
      scroller.scrollTop = 210;
      scroller.scrollLeft = 300;
      const after = at();
      return {
        down: [before.number.top - after.number.top, before.text.top - after.text.top, before.field.top - after.field.top],
        side: [before.number.left - after.number.left, before.text.left - after.text.left, before.field.left - after.field.left],
      };
    });
    expect(moved.down).toEqual([210, 210, 210]);
    expect(moved.side).toEqual([0, 300, 300]);
    // typing at the end keeps the caret in view
    await page.locator(".k2-codefield-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.scrollLeft = 0;
    });
    await page.evaluate(() => {
      window.__code.handle()!.focus();
      window.__code.handle()!.setSelection(window.__code.value().length);
    });
    await page.keyboard.press("Enter");
    await page.keyboard.type("y");
    await settled(page);
    const view = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".k2-codefield-scroll")!.getBoundingClientRect();
      const texts = document.querySelectorAll(".k2-codefield-text");
      const last = texts[texts.length - 1]!.getBoundingClientRect();
      return { last: last.bottom, bottom: scroller.bottom, number: texts.length };
    });
    expect(view.number).toBe(42);
    expect(view.last).toBeLessThanOrEqual(view.bottom);
  });
});

test("the caret's line and character go to the app; an emoji is one character", async () => {
  await withPage({ value: query }, {}, async (page) => {
    const end = query.length;
    await page.evaluate((end) => {
      window.__code.handle()!.focus();
      window.__code.handle()!.setSelection(end);
    }, end);
    await page.waitForFunction(() => window.__code.caret()?.line === 5);
    // "WHERE ort = 'Köln' -- 😀 x": 25 characters, the caret after the last
    expect(await page.evaluate(() => window.__code.caret())).toEqual({ line: 5, column: 26 });
    await page.keyboard.press("Home");
    await page.waitForFunction(() => window.__code.caret()?.column === 1);
    expect(await page.evaluate(() => window.__code.caret())).toEqual({ line: 5, column: 1 });
  });
});

test("Tab types two spaces; after Escape, Tab leaves the field; a field that is read only types nothing", async () => {
  await withPage({ value: "SELECT 1" }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate(() => window.__code.handle()!.setSelection(0));
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => window.__code.value())).toBe("  SELECT 1");
    expect(await page.evaluate(() => window.__code.inputs.at(-1))).toEqual(["  SELECT 1", 2, false]);
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("k2-codefield-input");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Danach");
    expect(await page.evaluate(() => window.__code.value())).toBe("  SELECT 1");
  });
  await withPage({ value: "SELECT 1", readOnly: true }, {}, async (page) => {
    await area(page).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.type("x");
    expect(await area(page).inputValue()).toBe("SELECT 1");
  });
});

test("the app sees every key first: with its popup open ↓ and Escape are its own; a key that composes (IME) never reaches it", async () => {
  await withPage({ value: "SELECT a\nFROM t" }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate(() => {
      window.__code.handle()!.setSelection(15);
      window.__code.setPopupAt(15);
    });
    await settled(page);
    await page.keyboard.press("ArrowDown");
    expect(await selection(page)).toEqual([15, 15]);
    expect(await area(page).getAttribute("aria-activedescendant")).toBe("suggestion-1");
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.locator('[data-k2-part="CodeField.popup"]').count()).toBe(0);
    const seen = await page.evaluate(() => window.__code.keys.length);
    // a key during a composition, by both of its signs, types nothing and reaches no one
    await area(page).evaluate((field) => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", isComposing: true, bubbles: true, cancelable: true }));
      const process = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      Object.defineProperty(process, "keyCode", { get: () => 229 });
      field.dispatchEvent(process);
    });
    expect(await page.evaluate(() => window.__code.keys.length)).toBe(seen);
    expect(await area(page).inputValue()).toBe("SELECT a\nFROM t");
  });
});

test("a value the app sets keeps the selection where it fits", async () => {
  await withPage({ value: "SELECT name FROM t" }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate(() => window.__code.handle()!.setSelection(7, 11));
    await page.evaluate(() => window.__code.setValue("SELECT name FROM t LIMIT 5"));
    await settled(page);
    expect(await selection(page)).toEqual([7, 11]);
    expect(await page.locator(".k2-codefield-text").first().textContent()).toBe("SELECT name FROM t LIMIT 5");
    await page.evaluate(() => window.__code.setValue("SEL"));
    await settled(page);
    expect(await selection(page)).toEqual([3, 3]);
  });
});

test("replace types as a key does: the app hears the new text, the caret stands after it, and undo brings back what was typed", async () => {
  await withPage({ value: "SELECT " }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate(() => window.__code.handle()!.setSelection(7));
    await page.keyboard.type("co");
    await settled(page);
    expect(await page.evaluate(() => window.__code.value())).toBe("SELECT co");
    await page.evaluate(() => window.__code.handle()!.replace(7, 9, "COUNT"));
    await settled(page);
    expect(await page.evaluate(() => window.__code.value())).toBe("SELECT COUNT");
    expect(await page.evaluate(() => window.__code.inputs.at(-1))).toEqual(["SELECT COUNT", 12, false]);
    expect(await selection(page)).toEqual([12, 12]);
    await page.keyboard.press("ControlOrMeta+z");
    await settled(page);
    expect(await area(page).inputValue()).toBe("SELECT co");
    expect(await page.evaluate(() => window.__code.value())).toBe("SELECT co");
  });
});

// Chromium sends a composition's last input before its end, WebKit after it; the app hears the finished text once.
for (const order of ["input before end", "end before input"] as const)
  test(`while an input method composes (${order}), the drawing follows, the app hears \`composing\`, the finished text once, and a value it sets waits for the end`, async () => {
    // an app that writes each finished text back in capitals: it never touches a character that is still composed
    await withPage({ value: "select ", upper: true }, {}, async (page) => {
      await area(page).focus();
      await page.evaluate(() => window.__code.handle()!.setSelection(7));
      const compose = (data: string, end: false | typeof order) =>
        area(page).evaluate(
          (field: HTMLTextAreaElement, [data, end]) => {
            const type = (composing: boolean) => {
              field.setRangeText(data, 7, field.value.length, "end");
              field.dispatchEvent(
                new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data, isComposing: composing }),
              );
            };
            if (field.value.length === 7) field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
            if (end === "end before input") {
              field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }));
              type(false);
            } else {
              type(true);
              if (end) field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }));
            }
          },
          [data, end] as const,
        );
      const start = await page.evaluate(() => window.__code.inputs.length);
      await compose("a", false);
      await settled(page);
      expect(await page.evaluate(() => window.__code.inputs.at(-1))).toEqual(["select a", 8, true]);
      expect(await page.locator(".k2-codefield-text").first().textContent()).toBe("select a");
      // a value the app sets meanwhile leaves the composition alone
      await page.evaluate(() => window.__code.setValue("select x"));
      await settled(page);
      expect(await area(page).inputValue()).toBe("select a");
      expect(await page.locator(".k2-codefield-text").first().textContent()).toBe("select a");
      await compose("ab", order);
      // the finished character is the app's again: its capitals reach the field
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".k2-codefield-input")?.value === "SELECT AB");
      await settled(page);
      expect(await page.locator(".k2-codefield-text").first().textContent()).toBe("SELECT AB");
      const heard = await page.evaluate((start) => window.__code.inputs.slice(start), start);
      expect(heard.filter(([, , composing]) => !composing)).toEqual([["select ab", 9, false]]);
      expect(heard.at(-1)).toEqual(["select ab", 9, false]);
    });
  });

test("replace does nothing on a field that is read only: no text, no focus, no selection, nothing heard", async () => {
  await withPage({ value: "SELECT 1", readOnly: true }, {}, async (page) => {
    const before = await selection(page);
    await page.evaluate(() => window.__code.handle()!.replace(0, 6, "UPDATE"));
    await settled(page);
    expect(await area(page).inputValue()).toBe("SELECT 1");
    expect(await page.evaluate(() => [window.__code.inputs.length, document.activeElement === document.body])).toEqual([0, true]);
    expect(await selection(page)).toEqual(before);
  });
});

test('replace counts "\\r\\n" as "\\n", also where the browser cannot type: the caret stands after the text', async () => {
  await withPage({ value: "ab" }, {}, async (page) => {
    // the way without execCommand: setRangeText and an input event
    await page.evaluate(() => {
      document.execCommand = () => false;
      window.__code.handle()!.replace(1, 1, "X\r\nY");
    });
    await settled(page);
    expect(await area(page).inputValue()).toBe("aX\nYb");
    expect(await selection(page)).toEqual([4, 4]);
    expect(await page.evaluate(() => window.__code.inputs.at(-1))).toEqual(["aX\nYb", 4, false]);
  });
});

test('line ends count as "\\n": a value with "\\r\\n" draws, selects, scrolls and places a popup in the text the field holds', async () => {
  expect(render({ value: "a\r\nb" }).html).toMatch(/<textarea[^>]*>\na\nb<\/textarea>/);
  const value = Array.from({ length: 30 }, (_, index) => `SELECT ${index}`).join("\r\n");
  const text = value.replaceAll("\r\n", "\n");
  const at = text.indexOf("SELECT 29") + "SELECT ".length;
  await withPage({ value }, {}, async (page) => {
    expect(await area(page).inputValue()).toBe(text);
    expect(await page.locator(".k2-codefield-num").count()).toBe(30);
    await area(page).focus();
    await page.evaluate((at) => window.__code.handle()!.setSelection(at), at);
    await page.waitForFunction(() => window.__code.caret()?.line === 30);
    expect(await page.evaluate(() => window.__code.caret())).toEqual({ line: 30, column: 8 });
    await settled(page);
    // the field scrolled the caret's letter into view
    const box = await letter(page, 29, "SELECT ".length);
    const view = (await page.locator(".k2-codefield-scroll").boundingBox())!;
    expect(box.top).toBeGreaterThanOrEqual(view.y);
    expect(box.top + box.height).toBeLessThanOrEqual(view.y + view.height);
    await page.evaluate((at) => window.__code.setPopupAt(at), at);
    await settled(page);
    const popup = (await page.locator('[data-k2-part="CodeField.popup"]').boundingBox())!;
    expect(Math.abs(popup.x - box.left)).toBeLessThanOrEqual(1);
  });
});

test("in a Field the text field takes its name and required: the form sends the text, and an empty required field is invalid", async () => {
  await withPage({ value: "SELECT 1\nFROM t", field: true }, {}, async (page) => {
    expect(await area(page).evaluate((field: HTMLTextAreaElement) => [field.name, field.required])).toEqual(["query", true]);
    const sent = await page.evaluate(
      () =>
        new Promise<FormDataEntryValue | null>((resolve) => {
          const form = document.querySelector<HTMLFormElement>("#code-form")!;
          form.addEventListener(
            "submit",
            (event) => {
              event.preventDefault();
              resolve(new FormData(form).get("query"));
            },
            { once: true },
          );
          form.requestSubmit();
        }),
    );
    expect(sent).toBe("SELECT 1\nFROM t");
  });
  await withPage({ value: "", field: true }, {}, async (page) => {
    const valid = () => page.evaluate(() => document.querySelector<HTMLFormElement>("#code-form")!.checkValidity());
    expect(await valid()).toBe(false);
    expect(await area(page).evaluate((field) => field.matches(":invalid"))).toBe(true);
    await area(page).focus();
    await page.keyboard.type("SELECT 1");
    expect(await valid()).toBe(true);
  });
});

test("a popup stands under the line of its place, at its column, in the top layer; a press on it keeps the focus in the field", async () => {
  const value = "SELECT a\nFROM tabelle\nWHERE x";
  const at = value.indexOf("tabelle");
  await withPage({ value }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate((at) => window.__code.setPopupAt(at), at);
    await settled(page);
    const popup = page.locator('[data-k2-part="CodeField.popup"]');
    expect(await popup.evaluate((element) => element.matches(":popover-open"))).toBe(true);
    const box = (await popup.boundingBox())!;
    const word = await letter(page, 1, "FROM ".length);
    const line = await page.locator(".k2-codefield-text").nth(1).boundingBox();
    expect(Math.abs(box.x - word.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y - (line!.y + 21 + 4))).toBeLessThanOrEqual(1);
    const id = await popup.getByRole("listbox").getAttribute("id");
    expect(id).toBeTruthy();
    expect(await area(page).getAttribute("aria-controls")).toBe(id);
    expect(await area(page).getAttribute("aria-activedescendant")).toBe("suggestion-0");
    const options = page.locator('[data-k2-part="CodeField.popup"] [role=option]');
    expect(
      await options.evaluateAll((all) =>
        all.map((option) => [option.getAttribute("aria-selected"), option.hasAttribute("data-highlighted")]),
      ),
    ).toEqual([
      ["true", true],
      ["false", false],
      ["false", false],
    ]);
    // a click on a choice is the app's (onChoose): here it puts the word in at the place, and the caret after it
    await page.locator("#suggestion-2").click();
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("k2-codefield-input");
    await settled(page);
    expect(await page.evaluate(() => window.__code.value())).toBe(`SELECT a\nFROM CONCATtabelle\nWHERE x`);
    expect(await area(page).evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(at + "CONCAT".length);
    expect(await page.locator('[data-k2-part="CodeField.popup"]').count()).toBe(0);
  });
  // at the window's end it stands above the line
  const tall = Array.from({ length: 10 }, (_, index) => `SELECT ${index}`).join("\n");
  await withPage({ value: tall }, { height: 300 }, async (page) => {
    await area(page).focus();
    await page.evaluate((at) => window.__code.setPopupAt(at), tall.length);
    await settled(page);
    const box = (await page.locator('[data-k2-part="CodeField.popup"]').boundingBox())!;
    const line = (await page.locator(".k2-codefield-text").nth(9).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(line.y - 3);
  });
});

test("the popup's list holds its options alone, each with its icon and its word in mono; the foot under them reaches the popup's edges and describes the list", async () => {
  const value = "SELECT a\nFROM tabelle";
  await withPage({ value }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate((at) => window.__code.setPopupAt(at), value.indexOf("tabelle"));
    await settled(page);
    const popup = page.locator('[data-k2-part="CodeField.popup"]');
    const list = popup.getByRole("listbox");
    expect(await list.evaluate((element) => [...element.children].map((child) => child.getAttribute("role")))).toEqual([
      "option",
      "option",
      "option",
    ]);
    expect(
      await list.locator("[role=option] .k2-mi-lead .k2-icon").evaluateAll((all) => all.map((icon) => icon.getAttribute("data-name"))),
    ).toEqual(["math-function", "math-function", "math-function"]);
    const faces = await list
      .locator("[role=option]")
      .first()
      .evaluate((option) => ({
        label: getComputedStyle(option.querySelector(".k2-mi-label")!).fontFamily.split(",")[0]!.replaceAll('"', ""),
        detail: getComputedStyle(option.querySelector(".k2-mi-meta")!).fontFamily.split(",")[0]!.replaceAll('"', ""),
      }));
    expect(faces.label).toBe("Geist Mono");
    expect(faces.detail).not.toBe("Geist Mono");
    const foot = popup.locator(".k2-codefield-popfoot");
    expect(await foot.textContent()).toBe("Funktionen · ↵ einsetzen · Esc schließen");
    const footId = await foot.getAttribute("id");
    expect(await list.getAttribute("aria-describedby")).toBe(footId);
    // the focus stays in the text field, so the foot describes it too, beside its own description; it goes with the popup
    expect(await area(page).getAttribute("aria-describedby")).toBe(`code-error ${footId}`);
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("k2-codefield-input");
    const look = await foot.evaluate((element) => ({
      size: getComputedStyle(element).fontSize,
      face: getComputedStyle(element).fontFamily.split(",")[0]!.replaceAll('"', ""),
      line: getComputedStyle(element).borderTopWidth,
    }));
    expect(look.size).toBe("12px");
    expect(look.face).not.toBe("Geist Mono");
    expect(look.line).toBe("1px");
    // under the last option, from one edge of the popup to the other (inside its hairline), and its last line at the foot
    const outer = (await popup.boundingBox())!;
    const box = (await foot.boundingBox())!;
    const last = (await list.locator("[role=option]").last().boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(last.y + last.height);
    expect(Math.abs(box.x - (outer.x + 1))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.x + box.width - (outer.x + outer.width - 1))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height - (outer.y + outer.height - 1))).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await popup.count()).toBe(0);
    expect(await area(page).getAttribute("aria-describedby")).toBe("code-error");
  });
  // in a Field, its own description stays beside the foot's
  await withPage({ value, field: true }, {}, async (page) => {
    const own = await area(page).getAttribute("aria-describedby");
    expect(own).toContain("code-error");
    await area(page).focus();
    await page.evaluate((at) => window.__code.setPopupAt(at), value.indexOf("tabelle"));
    await settled(page);
    const footId = await page.locator(".k2-codefield-popfoot").getAttribute("id");
    expect(await area(page).getAttribute("aria-describedby")).toBe(`${own} ${footId}`);
  });
});

test("a popup with more choices than it shows scrolls them; its foot stays at the popup's foot, under the last choice in view", async () => {
  const value = "SELECT a\nFROM tabelle";
  await withPage({ value, many: true }, {}, async (page) => {
    await area(page).focus();
    await page.evaluate((at) => window.__code.setPopupAt(at), value.indexOf("tabelle"));
    await settled(page);
    const popup = page.locator('[data-k2-part="CodeField.popup"]');
    expect(await popup.locator("[role=option]").filter({ visible: true }).count()).toBe(30);
    const room = await popup.evaluate((element) => element.scrollHeight - element.clientHeight);
    expect(room).toBeGreaterThan(0);
    for (const top of [0, room / 2, room]) {
      await popup.evaluate((element, top) => {
        element.scrollTop = top;
      }, top);
      await settled(page);
      const outer = (await popup.boundingBox())!;
      const foot = (await popup.locator(".k2-codefield-popfoot").boundingBox())!;
      expect(Math.abs(foot.y + foot.height - (outer.y + outer.height - 1))).toBeLessThanOrEqual(1);
      expect(foot.y).toBeGreaterThan(outer.y);
      // no choice shows through under the foot: the last one in view ends at its line
      const under = await popup.evaluate((element, line) => {
        const options = [...element.querySelectorAll("[role=option]")].map((option) => option.getBoundingClientRect());
        return options.filter((box) => box.top < line && box.bottom > line + 1).length;
      }, foot.y);
      expect(under).toBeLessThanOrEqual(1);
    }
    // at the end the last choice stands whole above the foot
    const foot = (await popup.locator(".k2-codefield-popfoot").boundingBox())!;
    const last = (await popup.locator("[role=option]").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(foot.y + 1);
  });
});

test("a popup open from the first render: the browser takes the server's feet and makes each one once, as components of their own", async () => {
  const value = "SELECT a\nFROM tabelle";
  const props = { value, foot: true, popupAt: value.indexOf("tabelle") };
  const { html } = render(props);
  expect(html.split("Funktionen").length - 1).toBe(1);
  expect(html.split("Nur lesen").length - 1).toBe(1);
  await withPage(
    props,
    {
      beforeHydrate: (page) =>
        page.evaluate(() => {
          for (const part of document.querySelectorAll(".k2-codefield-foot, .k2-codefield-popfoot")) part.setAttribute("data-server", "");
        }),
    },
    async (page) => {
      expect(await page.evaluate(() => window.__code.made)).toEqual({ foot: 1, "popup-foot": 1 });
      for (const part of [".k2-codefield-foot", ".k2-codefield-popfoot"]) {
        expect(await page.locator(part).count()).toBe(1);
        expect(await page.locator(`${part}[data-server]`).count()).toBe(1);
      }
      const popup = page.locator('[data-k2-part="CodeField.popup"]');
      expect(await popup.evaluate((element) => element.matches(":popover-open"))).toBe(true);
      expect(await popup.locator("[role=option]").filter({ visible: true }).count()).toBe(3);
      const footId = await page.locator(".k2-codefield-popfoot").getAttribute("id");
      expect(await area(page).getAttribute("aria-describedby")).toBe(`code-error ${footId}`);
      expect(await page.locator(".k2-codefield-foot span").allTextContents()).toEqual(["Nur lesen", "Zeile 1, Zeichen 1"]);
    },
  );
});

/** The contrast of two computed colours (`rgb(…)`), as WCAG counts it. */
const contrast = (one: string, two: string) => {
  const luminance = (colour: string) => {
    const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
      const value = Number(part) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [light, dark] = [luminance(one), luminance(two)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
};

test("every kind of word keeps 4.5:1 on the field, light and dark; a table's name stands apart from a string's and the text's", async () => {
  const value = "SELECT COUNT(*) FROM kunden WHERE ort = 'Köln' AND n > 10 -- ein Kommentar";
  const kinds = ["keyword", "function", "string", "number", "comment", "operator", "table"];
  expect(render({ value }).html).toMatch(/<span[^>]*class="k2-codefield-token" data-kind="table"[^>]*>kunden<\/span>/);
  for (const dark of [false, true])
    await withPage({ value }, {}, async (page) => {
      if (dark) await page.evaluate(() => document.body.classList.add("dark"));
      await settled(page);
      const look = await page.evaluate(() => ({
        words: [...document.querySelectorAll<HTMLElement>(".k2-codefield-token")].map((token) => ({
          kind: token.dataset.kind ?? "",
          colour: getComputedStyle(token).color,
        })),
        text: getComputedStyle(document.querySelector(".k2-codefield-text")!).color,
        ground: getComputedStyle(document.querySelector(".k2-codefield")!).backgroundColor,
      }));
      // each kind is drawn, and each word of it keeps 4.5:1
      expect([...new Set(look.words.map((word) => word.kind))].sort()).toEqual([...kinds].sort());
      for (const word of look.words)
        expect({ kind: word.kind, enough: contrast(word.colour, look.ground) >= 4.5 }).toEqual({ kind: word.kind, enough: true });
      const colourOf = (kind: string) => look.words.find((word) => word.kind === kind)!.colour;
      expect(new Set([colourOf("table"), colourOf("string"), look.text]).size).toBe(3);
    });
});

for (const width of [1440, 390])
  test(`at ${width} px the foot stands inside the frame under the lines, past a line, in the interface's small type; its last part at the end`, async () => {
    const value = "SELECT a\nFROM t";
    await withPage({ value, foot: true }, { width }, async (page) => {
      await page.evaluate((end) => window.__code.handle()?.setSelection(end), value.length);
      await settled(page);
      const foot = page.locator(".k2-codefield-foot");
      expect(await foot.locator("span").allTextContents()).toEqual(["Nur lesen", "Zeile 2, Zeichen 7"]);
      const look = await foot.evaluate((element) => ({
        size: getComputedStyle(element).fontSize,
        face: getComputedStyle(element).fontFamily.split(",")[0]!.replaceAll('"', ""),
        line: getComputedStyle(element).borderTopWidth,
      }));
      expect(look.size).toBe("12px");
      expect(look.face).not.toBe("Geist Mono");
      expect(look.line).toBe("1px");
      const frame = (await page.locator(".k2-codefield").boundingBox())!;
      const scroll = (await page.locator(".k2-codefield-scroll").boundingBox())!;
      const box = (await foot.boundingBox())!;
      expect(Math.abs(box.y - (scroll.y + scroll.height))).toBeLessThanOrEqual(1);
      expect(Math.abs(box.y + box.height - (frame.y + frame.height - 1))).toBeLessThanOrEqual(1);
      const [first, last] = [(await foot.locator("span").first().boundingBox())!, (await foot.locator("span").last().boundingBox())!];
      expect(Math.abs(first.x - (box.x + 12))).toBeLessThanOrEqual(1);
      expect(Math.abs(last.x + last.width - (box.x + box.width - 12))).toBeLessThanOrEqual(1);
    });
  });

for (const width of [1440, 390])
  test(`at ${width} px a plain field is its place: no edge, corners or ring, from one side to the other; the caret alone shows the focus`, async () => {
    await withPage({ value: "SELECT a\nFROM t", plain: true }, { width }, async (page) => {
      const frame = page.locator(".k2-codefield");
      const look = () =>
        frame.evaluate((element) => {
          const style = getComputedStyle(element);
          const edge = getComputedStyle(element, "::after");
          const place = element.parentElement!.getBoundingClientRect();
          const parent = getComputedStyle(element.parentElement!);
          const box = element.getBoundingClientRect();
          const scroll = element.querySelector(".k2-codefield-scroll")!.getBoundingClientRect();
          return {
            border: style.borderTopWidth,
            radius: style.borderTopLeftRadius,
            ring: style.boxShadow,
            edge: edge.boxShadow,
            above: Number(edge.zIndex) > Number(getComputedStyle(element.querySelector(".k2-codefield-num")!).zIndex),
            fills:
              Math.abs(box.width - (place.width - Number.parseFloat(parent.paddingLeft) - Number.parseFloat(parent.paddingRight))) <= 1,
            scrollAtEdge: Math.abs(scroll.top - box.top) <= 0.5 && Math.abs(scroll.left - box.left) <= 0.5,
          };
        });
      const calm = await look();
      expect(calm).toEqual({ border: "0px", radius: "0px", ring: "none", edge: "none", above: true, fills: true, scrollAtEdge: true });
      // the layer of a line lies over the field and lets presses through: a press at the text field's edge still puts the caret there
      await area(page).click({ position: { x: 2, y: 2 } });
      await settled(page);
      expect(await area(page).evaluate((field) => field === document.activeElement)).toBe(true);
      expect(await look()).toEqual(calm);
      expect(await area(page).evaluate((field) => getComputedStyle(field).outlineStyle)).toBe("none");
      expect(await area(page).evaluate((field) => getComputedStyle(field).caretColor)).not.toBe("rgba(0, 0, 0, 0)");
    });
  });

test("a plain field that only reads has no caret, so its focus is a quiet line of 1 px inside", async () => {
  await withPage({ value: "SELECT a", plain: true, readOnly: true }, {}, async (page) => {
    const edge = () => page.locator(".k2-codefield").evaluate((element) => getComputedStyle(element, "::after").boxShadow);
    expect(await edge()).toBe("none");
    await area(page).focus();
    await settled(page);
    expect(await edge()).toMatch(/0px 0px 0px 1px inset$/);
    expect(await edge()).not.toContain("rgb(37, 99, 235)");
  });
});

test("a plain field that is wrong shows a line of 1 px inside in the colour of an error, also while it has the focus", async () => {
  await withPage({ value: "", plain: true, field: true, wrong: true }, {}, async (page) => {
    const frame = page.locator(".k2-codefield");
    const edge = () => frame.evaluate((element) => getComputedStyle(element, "::after").boxShadow);
    expect(await frame.getAttribute("data-invalid")).toBe("");
    expect(await frame.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe("0px");
    expect(await edge()).toMatch(/0px 0px 0px 1px inset$/);
    expect(await edge()).not.toContain("rgb(37, 99, 235)");
    await area(page).focus();
    await settled(page);
    expect(await edge()).toMatch(/0px 0px 0px 1px inset$/);
    expect(await edge()).not.toContain("rgb(37, 99, 235)");
  });
});

test("in forced colours, which drop every shadow, a plain field keeps both edges as outlines: wrong dashed, focus solid", async () => {
  const options: Options = { beforeHydrate: (page) => page.emulateMedia({ forcedColors: "active" }) };
  await withPage({ value: "", plain: true, field: true, wrong: true }, options, async (page) => {
    const frame = page.locator(".k2-codefield");
    const edge = () =>
      frame.evaluate((element) => {
        const style = getComputedStyle(element, "::after");
        return { style: style.outlineStyle, width: style.outlineWidth, offset: style.outlineOffset };
      });
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    expect(await edge()).toEqual({ style: "dashed", width: "1px", offset: "-1px" });
    await area(page).focus();
    await settled(page);
    expect(await edge()).toEqual({ style: "solid", width: "2px", offset: "-2px" });
  });
});

test("a host that gives every element a face keeps none inside the field: numbers, drawing, words and text field read in its mono face", async () => {
  await withPage({ value: "SELECT a\nFROM t", mistake: "t" }, {}, async (page) => {
    await page.addStyleTag({ content: "* { font-family: serif; }" });
    await settled(page);
    const faces = await page.evaluate(() =>
      [".k2-codefield", ".k2-codefield-num", ".k2-codefield-text", ".k2-codefield-token", ".k2-codefield-input"].map(
        // the first face of the list, without the quotes only Chromium writes
        (part) => getComputedStyle(document.querySelector(part)!).fontFamily.split(",")[0]!.replaceAll('"', ""),
      ),
    );
    expect(faces).toEqual(["Geist Mono", "Geist Mono", "Geist Mono", "Geist Mono", "Geist Mono"]);
  });
});

test("a marked line's number is in the colour of an error; the field is named and described; on a page that reads from the right, code reads from the left", async () => {
  await withPage({ value: "SELECT a\nFROM t\nWHERE x", marked: 2, mistake: "t" }, { dir: "rtl" }, async (page) => {
    const look = await page.evaluate(() => {
      const numbers = [...document.querySelectorAll<HTMLElement>(".k2-codefield-num")];
      const text = document.querySelector(".k2-codefield-text")!.getBoundingClientRect();
      return {
        marked: numbers.map((number) => number.hasAttribute("data-marked")),
        colours: numbers.map((number) => getComputedStyle(number).color),
        numbersFirst: numbers[0]!.getBoundingClientRect().right <= text.left,
        mistake: getComputedStyle(document.querySelector(".k2-codefield-token[data-mistake]")!).textDecorationStyle,
      };
    });
    expect(look.marked).toEqual([false, true, false]);
    expect(look.colours[1]).not.toBe(look.colours[0]);
    expect(look.numbersFirst).toBe(true);
    expect(look.mistake).toBe("wavy");
    expect(await page.getByRole("textbox", { name: "Abfrage" }).getAttribute("aria-describedby")).toBe("code-error");
  });
});
