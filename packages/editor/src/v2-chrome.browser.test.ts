import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, settled, waitInPageAsync } from "../../ui/test/browser";
import { solidTestPlugin } from "../../ui/test/solid-test-plugin";

// The compact MarkdownEditor and the CodeMirror editor inside a v2 screen of Cloud (Cloud's stylesheet, v1 and v2).
// Both keep the toolbar's names and focus order, and nothing moves once the page stands. Runs in Chromium
// and in WebKit (TEST_BROWSER=webkit). With K2B_EDITOR_PICTURES set it saves a picture per width there.

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "v2-chrome.browser-fixture.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [solidTestPlugin()],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the v2 chrome fixture.");
  const bundle = await build.outputs[0]!.text();
  const styles = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../cloud/src/styles/global.css")], plugins: [tailwind] });
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  // the fonts of the page as data, so icons and type draw without a server for font files
  const ui = resolve(import.meta.dir, "../../ui/node_modules");
  const plex = [400, 500, 600]
    .map((weight) => resolve(ui, `@fontsource/onest/files/onest-latin-${weight}-normal.woff2`))
    .filter((path) => existsSync(path))
    .map(
      (path, index) =>
        `@font-face{font-family:"Onest";font-weight:${[400, 500, 600][index]};font-display:block;src:url(data:font/woff2;base64,${readFileSync(path).toString("base64")}) format("woff2")}`,
    )
    .join("");
  // the icon font's own stylesheet, as Cloud's page links it, with its font as data
  const tabler = resolve(ui, "@tabler/icons-webfont/dist");
  const icons = existsSync(resolve(tabler, "tabler-icons.min.css"))
    ? readFileSync(resolve(tabler, "tabler-icons.min.css"), "utf8").replace(
        /@font-face\{[^}]*\}/,
        `@font-face{font-family:"tabler-icons";font-display:block;src:url(data:font/woff2;base64,${readFileSync(resolve(tabler, "fonts/tabler-icons.woff2")).toString("base64")}) format("woff2")}`,
      )
    : "";
  // the editor's own stylesheet, as an app that uses it imports it
  const editorCss = readFileSync(resolve(import.meta.dir, "styles.css"), "utf8");
  const css = `${await styles.outputs[0]!.text()}
${editorCss}
${plex}${icons}`;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/fixture.js") return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (path === "/styles.css") return new Response(css, { headers: { "content-type": "text/css; charset=utf-8" } });
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"></head>` +
          `<body class="k2b-ui" style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const open = async (width: number, search = "", hasTouch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 720 }, hasTouch });
  await page.goto(`${server.url.href}${search}`);
  await page.waitForFunction(() => document.querySelectorAll(".cm-content").length > 0 && document.querySelector(".k2b-markdown-editor"));
  await settled(page);
  return page;
};

type Chrome = { bar: { height: number; left: number }; buttons: { width: number; height: number; icon: number; left: number }[] };

/** The toolbar of one editor: its box against its Canvas, and each icon button with the size of its icon. */
const chrome = (page: Page, which: "ui" | "shared") =>
  page.evaluate((kind): Chrome => {
    const host = document.querySelector(`[data-editor="${kind}"]`);
    const canvas = host?.closest(".k2-canvas");
    const bar = host?.querySelector(kind === "ui" ? ".k2b-markdown-editor__toolbar" : "[data-k2b-editor-toolbar]");
    if (!host || !canvas || !bar) throw new Error(`no toolbar for ${kind}`);
    const edge = canvas.getBoundingClientRect().left;
    const box = bar.getBoundingClientRect();
    const buttons = [...bar.querySelectorAll("button")].filter(
      (button) => button.getClientRects().length > 0 && !button.matches(".k2b-button:not(.k2b-icon-button)"),
    );
    return {
      bar: { height: Math.round(box.height), left: Math.round(box.left - edge) },
      buttons: buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        const icon = button.querySelector(".ti");
        return {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          icon: icon ? Math.round(Number.parseFloat(getComputedStyle(icon).fontSize)) : 0,
          left: Math.round(rect.left - edge),
        };
      }),
    };
  }, which);

for (const width of [1440, 390])
  test(`at ${width} px MarkdownEditor uses a single compact line and CodeMirror keeps its full bar`, async () => {
    const page = await open(width);
    try {
      const pictures = process.env.K2B_EDITOR_PICTURES;
      if (pictures) {
        mkdirSync(pictures, { recursive: true });
        await page.screenshot({ path: resolve(pictures, `editor-chrome-${width}.png`) });
      }
      for (const kind of ["ui", "shared"] as const) {
        // on the phone the split stacks its panes: the second one is below the window
        if (width < 1024 && kind === "shared") continue;
        const found = await chrome(page, kind);
        const compact = kind === "ui";
        expect(found.bar.height).toBe(compact ? 26 : 40);
        const size = compact ? { width: 26, height: 24, icon: 14 } : { width: 28, height: 28, icon: 16 };
        expect(found.buttons.length).toBeGreaterThan(7);
        for (const button of found.buttons) expect(button).toMatchObject(size);
        const edge = width < 1024 ? 16 : 20;
        expect(found.buttons[0]?.left).toBe(edge - (compact ? 9 : 6));
      }
    } finally {
      await page.close();
    }
  }, 30_000);

/** The toolbars' buttons in the order Tab reaches them from the page's start, by their names. */
const tabOrder = async (page: Page) => {
  const names: string[] = [];
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  // one round through the page: Tab until it reaches an element it reached before
  await page.evaluate(() => Reflect.set(window, "__seen", new WeakSet()));
  for (let step = 0; step < 80; step++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const element = document.activeElement;
      const seen: unknown = Reflect.get(window, "__seen");
      if (!element || !(seen instanceof WeakSet)) return { again: true, name: "" };
      if (seen.has(element)) return { again: true, name: "" };
      seen.add(element);
      if (!element.closest(".k2b-markdown-editor__toolbar, [data-k2b-editor-toolbar]")) return { again: false, name: "" };
      return { again: false, name: element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "" };
    });
    if (stop.again) break;
    if (stop.name) names.push(stop.name);
  }
  return names;
};
/** Every toolbar button by its accessible name, in the order of the page. */
const toolbarNames = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2b-markdown-editor__toolbar button, [data-k2b-editor-toolbar] button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
    ),
  );

test("inside v2 the toolbars keep every name and the focus order they have in a v1 page", async () => {
  const [v1, v2] = [await open(1440, "?v1"), await open(1440)];
  try {
    const names = await toolbarNames(v2);
    expect(names.length).toBeGreaterThan(15);
    expect(names.every((name) => name.length > 0)).toBe(true);
    expect(names).toEqual(await toolbarNames(v1));
    expect(await tabOrder(v2)).toEqual(await tabOrder(v1));
  } finally {
    await v1.close();
    await v2.close();
  }
}, 30_000);

test("nothing in the toolbars moves once the page stands: a hover and a press keep every button in place", async () => {
  const page = await open(1440);
  try {
    const boxes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".k2b-markdown-editor__toolbar button, [data-k2b-editor-toolbar] button")].map((button) => {
          const { left, top, width, height } = button.getBoundingClientRect();
          return [left, top, width, height].map(Math.round).join(",");
        }),
      );
    const before = await boxes();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
    const button = page.locator("[data-k2b-editor-toolbar] button").first();
    await hoverInPlace(button);
    await button.click();
    await settled(page);
    expect(await boxes()).toEqual(before);
  } finally {
    await page.close();
  }
}, 30_000);

test("the full-size toolbar keeps the v2 icon size, also on a labelled control of the host", async () => {
  const page = await open(1440);
  try {
    const sizes = await page.evaluate(() =>
      [...document.querySelectorAll("[data-k2b-editor-toolbar] .ti")]
        .filter((icon) => icon.getClientRects().length > 0)
        .map((icon) => `${icon.closest("button")?.getAttribute("aria-label")}: ${getComputedStyle(icon).fontSize}`),
    );
    expect(sizes.length).toBeGreaterThan(8);
    expect(sizes.filter((size) => !size.endsWith(": 16px"))).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390])
  test(`at ${width} px the text and the line of counts of MarkdownEditor stand on the v2 text edge, the counts in the meta role`, async () => {
    const page = await open(width);
    try {
      const found = await page.evaluate(() => {
        const canvas = document.querySelector('[data-editor="ui"]')?.closest(".k2-canvas");
        const input = document.querySelector('[data-editor="ui"] .k2b-markdown-editor__input');
        const stats = document.querySelector('[data-editor="ui"] .k2b-markdown-editor__stats');
        if (!canvas || !input || !stats) throw new Error("no editor");
        const edge = canvas.getBoundingClientRect().left;
        const text = (element: Element) =>
          Math.round(element.getBoundingClientRect().left - edge + Number.parseFloat(getComputedStyle(element).paddingLeft));
        const style = getComputedStyle(stats);
        return { input: text(input), stats: text(stats), size: style.fontSize, line: style.lineHeight };
      });
      const edge = width < 1024 ? 16 : 20;
      expect(found).toEqual({ input: edge, stats: edge, size: "12px", line: "16px" });
    } finally {
      await page.close();
    }
  }, 30_000);

/** Walks the focused toolbar with the arrow keys; for each button, where its focus ring is cut or covered. */
const ringsCut = async (page: Page, bar: string) => {
  await page.locator(`${bar} button`).first().focus();
  // the ring shows for keyboard focus: one arrow there and back starts the walk from the keyboard
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  const cut: string[] = [];
  const seen = new Set<string>();
  for (let step = 0; step < 30; step++) {
    // Focus scrolls a narrow row. Wait for the focused control to stop moving.
    // A tooltip can fade in separately while the next button already has focus.
    await waitInPageAsync(page, "the focused toolbar control stops moving", async () => {
      const current = document.activeElement;
      if (!current) return false;
      const box = current.getBoundingClientRect();
      await new Promise(requestAnimationFrame);
      const next = current.getBoundingClientRect();
      return current === document.activeElement && box.left === next.left && box.top === next.top;
    });
    const found = await page.evaluate(() => {
      const button = document.activeElement;
      if (!(button instanceof HTMLElement)) return { name: "", cut: "nothing focused" };
      const name = button.getAttribute("aria-label") ?? "";
      // the ring is the shared focus outline: how far it reaches past the button is its width and its offset
      const look = getComputedStyle(button);
      if (look.outlineStyle !== "solid" || Number.parseFloat(look.outlineWidth) < 2) return { name, cut: "no focus ring" };
      const reach = Math.max(0, Number.parseFloat(look.outlineWidth) + Number.parseFloat(look.outlineOffset));
      const box = button.getBoundingClientRect();
      const ring = { left: box.left - reach, top: box.top - reach, right: box.right + reach, bottom: box.bottom + reach };
      for (let clip = button.parentElement; clip && !clip.classList.contains("k2-canvas"); clip = clip.parentElement) {
        const style = getComputedStyle(clip);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const outer = clip.getBoundingClientRect();
        const left = outer.left + clip.clientLeft;
        const top = outer.top + clip.clientTop;
        if (
          ring.left < left - 0.5 ||
          ring.top < top - 0.5 ||
          ring.right > left + clip.clientWidth + 0.5 ||
          ring.bottom > top + clip.clientHeight + 0.5
        )
          return { name, cut: `cut by ${clip.className || clip.tagName}` };
      }
      // nothing that paints stands over it or its ring, such as the controls that stay at the end of a scrolled bar: at
      // the centre and at a point in the ring on each side, no box between the point and the bar has a fill of its own
      // (a neighbour without a fill lets the ring show)
      const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
      const points = [
        middle,
        { x: ring.left + 1, y: middle.y },
        { x: ring.right - 1, y: middle.y },
        { x: middle.x, y: ring.top + 1 },
        { x: middle.x, y: ring.bottom - 1 },
      ];
      for (const point of points) {
        const over = document.elementFromPoint(point.x, point.y);
        if (!over) return { name, cut: "outside the window" };
        for (let box: Element | null = over; box && !box.contains(button); box = box.parentElement) {
          const style = getComputedStyle(box);
          if (style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.backgroundImage !== "none")
            return { name, cut: `covered by ${box.getAttribute("aria-label") ?? box.className}` };
        }
      }
      return { name, cut: "" };
    });
    if (seen.has(found.name)) break;
    seen.add(found.name);
    if (found.cut) cut.push(`${found.name}: ${found.cut}`);
    await page.keyboard.press("ArrowRight");
  }
  return { cut, walked: seen.size };
};

for (const width of [1440, 390])
  test(`at ${width} px the focus ring of every toolbar button shows whole, nothing cuts or covers it`, async () => {
    const page = await open(width);
    try {
      const bars = ['[data-editor="ui"] [role="toolbar"]', "[data-k2b-editor-toolbar] [role=toolbar]"];
      for (const bar of bars) {
        const walk = await ringsCut(page, bar);
        expect(walk.walked).toBeGreaterThan(7);
        expect({ bar, cut: walk.cut }).toEqual({ bar, cut: [] });
      }
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [320, 390])
  test(`at ${width} px touch tools scroll in one row and the four document actions stay in place`, async () => {
    const page = await open(width, "", true);
    try {
      const bar = page.locator(".k2b-markdown-editor__toolbar");
      const trailing = bar.locator(".k2b-markdown-editor__trailing");
      const before = await trailing.boundingBox();
      const found = await chrome(page, "ui");
      expect(found.bar.height).toBe(45);
      expect(found.buttons).toHaveLength(14);
      for (const button of found.buttons) expect(button).toMatchObject({ width: 44, height: 44, icon: 17 });
      expect(before).not.toBeNull();
      expect(before!.x + before!.width).toBeLessThanOrEqual(width);
      expect(before!.width).toBeGreaterThanOrEqual(4 * 44);
      const tools = bar.locator(".k2b-markdown-editor__tools");
      await tools.evaluate((row) => {
        row.scrollLeft = row.scrollWidth;
      });
      const quote = tools.getByRole("button").last();
      await quote.tap();
      await settled(page);
      expect(await trailing.boundingBox()).toEqual(before);
      expect(await tools.evaluate((row) => row.scrollLeft)).toBeGreaterThan(0);
      const last = await quote.boundingBox();
      expect(last!.x + last!.width).toBeLessThanOrEqual(before!.x);
      expect(await ringsCut(page, ".k2b-markdown-editor__toolbar")).toEqual({ cut: [], walked: 14 });
    } finally {
      await page.close();
    }
  }, 60_000);

test("only the glyph changes colour in MarkdownEditor and the CodeMirror toolbar keeps its tints", async () => {
  const page = await open(1440);
  try {
    // the caret in the bold word of each editor turns "Fett" on in its toolbar
    await page.locator('[data-editor="ui"] .k2b-markdown-editor__input').evaluate((input) => {
      if (!(input instanceof HTMLTextAreaElement)) return;
      const at = input.value.indexOf("Lieferung") + 3;
      input.focus();
      input.setSelectionRange(at, at);
      input.dispatchEvent(new Event("select", { bubbles: true }));
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.locator('[data-editor="shared"] .cm-content').getByText("Lieferung").click();
    await page.waitForFunction(() => document.querySelectorAll('[aria-pressed="true"][aria-label^="Fett"]').length === 2);
    // the toolbars ease their colours (150 ms): read them once no transition runs (the caret blinks on, an animation)
    const eased = () =>
      page.waitForFunction(() =>
        document
          .getAnimations()
          .filter((animation) => animation.timeline === document.timeline)
          .every((motion) => !(motion instanceof CSSTransition)),
      );
    await eased();
    const look = (selector: string) =>
      page.locator(selector).evaluate((button) => {
        const style = getComputedStyle(button);
        return `${style.color} on ${style.backgroundColor}`;
      });
    const colours = await page.evaluate(() => {
      const probe = document.createElement("span");
      document.querySelector(".k2-ui")?.append(probe);
      const read = (ink: string, background = "transparent") => {
        probe.style.cssText = `color: var(--k2-${ink}); background: ${background}`;
        const style = getComputedStyle(probe);
        return `${style.color} on ${style.backgroundColor}`;
      };
      const found = {
        active: read("blue-ink"),
        hover: read("text"),
        tint: read("blue-ink", "var(--k2-blue-tint)"),
        neutral: read("text", "var(--k2-n100)"),
      };
      probe.remove();
      return found;
    });
    expect(await look('[data-editor="ui"] [aria-pressed="true"][aria-label^="Fett"]')).toBe(colours.active);
    expect(await look('[data-editor="shared"] [aria-pressed="true"][aria-label^="Fett"]')).toBe(colours.tint);
    // a button under the pointer, in each toolbar
    const hovered: string[] = [];
    for (const editor of ["ui", "shared"]) {
      const button = page.locator(`[data-editor="${editor}"] button[aria-label^="Kursiv"]`);
      await hoverInPlace(button);
      await eased();
      hovered.push(await look(`[data-editor="${editor}"] button[aria-label^="Kursiv"]`));
    }
    expect(hovered).toEqual([colours.hover, colours.neutral]);
  } finally {
    await page.close();
  }
}, 30_000);
