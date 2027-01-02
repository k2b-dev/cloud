import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { readFloatingBars } from "@k2b/ui/v2/testing";
import { type Browser, type BrowserContextOptions, type Page, devices as playwrightDevices } from "playwright";
import { browserName, launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";

const indentLabel = "Indent";
const outdentLabel = "Outdent";
const original = "1. Pack\n2. Charger\n3. Leave";
const nested = "1. Pack\n   1. Charger\n2. Leave";
const fullNote = `# Cold chain\n\n${Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1}`).join("\n\n")}\n\nLast line`;

const buildHarness = async () => {
  // Resolve from the directory: `[id]` in a filesystem path is not a URL segment.
  const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "EditorToolbar.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-editor-toolbar-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Editor toolbar harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string) => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../../packages/cloud")}/`))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const bundle = await buildHarness();
  // The sidebar harness uses these same shipped styles, including @k2b/ui via global.css.
  const css =
    (await buildCss(resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"))) +
    (await buildCss(resolve(import.meta.dir, "../../../../styles/app.css"))) +
    // the v2 tokens the note's pill uses (note.port.css), as the note page loads them
    (await Bun.file(Bun.resolveSync("@k2b/ui/v2.css", import.meta.dir)).text());
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname: path, searchParams } = new URL(request.url);
      if (path === "/harness.js") return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (path === "/styles.css") return new Response(css, { headers: { "content-type": "text/css; charset=utf-8" } });
      return new Response(
        '<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui k2-ui" style="margin:0">' +
          // with its page half the bar follows the app area's width, as on the note page
          `<div id="root" style="display:flex;width:100%;height:100dvh;min-width:0${searchParams.has("page") ? ";container:k2b-app-area / inline-size" : ""}"></div>` +
          '<script type="module" src="/harness.js"></script></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 30_000);

beforeAll(async () => {
  // Draw the same overflowing note as the geometry tests once in this browser, before their frame waits (#5283).
  const warm = await open({ viewport: { width: 1440, height: 800 } }, { shell: true });
  try {
    await load(warm, fullNote);
  } finally {
    await warm.context().close();
  }
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

// Use the engine's real mobile user agent so CodeMirror exercises its Android/iOS focus paths.
const { defaultBrowserType: _, ...phone } = playwrightDevices[browserName === "webkit" ? "iPhone 15" : "Pixel 7"];
const devices: Record<string, BrowserContextOptions> = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { ...phone, viewport: { width: 390, height: 844 } },
};

const open = async (
  device: BrowserContextOptions,
  options: { keyboard?: boolean; locale?: string; shell?: boolean; page?: boolean } = {},
) => {
  const context = await browser.newContext(device);
  if (options.keyboard) {
    await context.addInitScript(() => {
      const viewport = Object.assign(new EventTarget(), {
        offsetLeft: 0,
        offsetTop: 0,
        width: innerWidth,
        height: innerHeight,
        scale: 1,
      });
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
      const set: Window["keyboard"]["set"] = (values) => {
        const panned = values.offsetTop !== undefined && viewport.offsetTop !== values.offsetTop;
        Object.assign(viewport, values);
        viewport.dispatchEvent(new Event("resize"));
        if (panned) viewport.dispatchEvent(new Event("scroll"));
      };
      const show = (top: number, height: number) => set({ offsetTop: top, height });
      window.keyboard = { set, show, hide: () => set({ offsetTop: 0, height: innerHeight, scale: 1 }) };
    });
  }
  const page = await context.newPage();
  const url = new URL(server.url.href);
  if (options.locale) url.searchParams.set("locale", options.locale);
  if (options.shell) url.searchParams.set("shell", "1");
  if (options.page) url.searchParams.set("page", "1");
  await page.goto(url.href);
  await page.waitForFunction(() => "toolbarHarness" in window);
  return page;
};

const load = (page: Page, doc: string) =>
  page.evaluate(async (doc) => {
    const harness = window.toolbarHarness;
    harness.loadDocument(doc);
    await harness.settle();
  }, doc);

// On the full note page, beside the notebook sidebar, one bar floats centred 20 px above the note's bottom edge, 44 px
// high, at every width (cloud-dev/notebooks-lesen v3, variant C: the same compact bar everywhere, no docked bar). The
// note scrolls beneath it yet ends above it. 1024: the narrowest window with the sidebar beside the note.
for (const width of [1440, 1024])
  test(`on the full note page at ${width} px the pill sits over the note's bottom edge and the note ends above it`, async () => {
    const page = await open({ viewport: { width, height: 800 } }, { shell: true });
    try {
      await load(page, fullNote);
      const geometry = await page.evaluate(async () => {
        const scroller = document.querySelector<HTMLElement>("[data-editor-scroller] .k2b-scroll-area__viewport, [data-editor-scroller]")!;
        scroller.scrollTop = scroller.scrollHeight;
        await window.toolbarHarness.settle();
        const box = (element: Element) => element.getBoundingClientRect();
        const main = box(document.querySelector(".notebook-editor-frame")!);
        const sidebar = document.querySelector("#notebook-navigation");
        const element = document.querySelector<HTMLElement>(".nb-pill")!;
        const pill = box(element);
        const last = Array.from(document.querySelectorAll(".cm-line")).find((line) => line.textContent === "Last line")!;
        return {
          sidebarBeside: !!sidebar && sidebar.getClientRects().length > 0 && box(sidebar).right <= main.left + 0.5,
          centred: Math.round(pill.left - main.left - (main.right - pill.right)),
          startInset: Math.round(pill.left - main.left),
          bottomInset: Math.round(main.bottom - pill.bottom),
          height: pill.height,
          lastAbovePill: box(last).bottom <= pill.top + 0.5,
          shadow: getComputedStyle(element).boxShadow,
        };
      });
      expect(geometry.sidebarBeside).toBe(true);
      expect(geometry.lastAbovePill).toBe(true);
      expect(Math.abs(geometry.centred)).toBeLessThanOrEqual(1);
      expect(geometry.bottomInset).toBe(20);
      expect(geometry.height).toBe(44);
      expect(geometry.shadow).not.toBe("none");
    } finally {
      await page.context().close();
    }
  });

// The note's floating pill and the bar of a stopped sync are plain floating bars (@k2b/ui `k2-floatbar k2-floatbar-plain`,
// the same contract as packages/ui floating-bars.browser.test.ts): the page's surface and words with its line and the
// float shadow, light and dark, since the toolbar is always part of the note (rule bar-primary-blue of 06.12.); every
// word and symbol readable on it, concentric; Bearbeiten pressed is filled with the light blue.
const pillParts = {
  bars: ".nb-pill.k2-floatbar, .k2b-toolbar.k2-floatbar",
  controls: ".k2b-button, .nb-edit, .nb-book-link, .k2-btn",
  words: ".nb-edit:not([aria-pressed='true']) span, .k2b-toolbar__label, .k2-btn .k2-btn-label",
  marks: ".k2b-button i, .nb-book-link i, .nb-edit:not([aria-pressed='true']) i, .k2-btn .k2-icon",
  filled: ".nb-edit[aria-pressed='true']",
};
/** The contrast of a control's words on its own ground, painted over the bar (a hovered or pressed control). */
const onOwnGround = (page: Page, selector: string, words: string) =>
  page.evaluate(
    ([selector, words]) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const paint = (...layers: string[]) => {
        context.clearRect(0, 0, 1, 1);
        for (const layer of ["#ffffff", ...layers]) {
          context.fillStyle = layer;
          context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const luminance = ([r, g, b]: number[]) => {
        const [x, y, z] = [r!, g!, b!].map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
      };
      const control = document.querySelector<HTMLElement>(selector)!;
      const bar = getComputedStyle(control.closest(".k2-floatbar")!).backgroundColor;
      const ground = paint(bar, getComputedStyle(control).backgroundColor);
      const ink = paint(bar, getComputedStyle(control).backgroundColor, getComputedStyle(control.querySelector(words) ?? control).color);
      const [a, b] = [luminance(ground), luminance(ink)].sort((x, y) => y - x);
      return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
    },
    [selector, words] as const,
  );
const expectFloating = async (page: Page, app: string, theme: "light" | "dark") => {
  const found = await readFloatingBars(page, pillParts);
  expect(found.length).toBeGreaterThan(0);
  for (const one of found) {
    // the plain bar: the page's surface and words, whatever the app's colour
    const painted = await page.evaluate(() => {
      const probe = (property: "color" | "backgroundColor", value: string) => {
        const span = document.createElement("span");
        span.style[property] = value;
        document.querySelector(".k2-floatbar")!.append(span);
        const computed = getComputedStyle(span)[property];
        span.remove();
        return computed;
      };
      return { ground: probe("backgroundColor", "var(--k2-surface)"), ink: probe("color", "var(--k2-text)") };
    });
    expect({ app, theme, plain: one.bar.includes("k2-floatbar-plain"), ground: one.look[0], ink: one.look[1] }).toEqual({
      app,
      theme,
      plain: true,
      ...painted,
    });
    // even room on every side where a control stands at the edge (rule of 06.12.)
    const room = Math.round(one.right);
    expect({ app, theme, room: [one.top, one.bottom, one.right, one.left ?? one.right].map(Math.round) }).toEqual({
      app,
      theme,
      room: [room, room, room, room],
    });
    expect({ app, theme, radius: one.radius }).toEqual({ app, theme, radius: one.cornerRadius + Math.round(one.right) });
    expect({ app, theme, words: one.words >= 4.5, marks: one.marks >= 3, filled: (one.filled ?? 9) >= 4.5 }).toEqual({
      app,
      theme,
      words: true,
      marks: true,
      filled: true,
    });
  }
};
// Notebooks' yellow and a teal: the app's colour never reaches the plain bar
for (const [app, theme] of [
  ["#eab308", "light"],
  ["#0f766e", "light"],
  ["#eab308", "dark"],
] as const)
  test(`at 1440 px in ${app} ${theme} the floating pill and the bar of a stopped sync are plain floating bars`, async () => {
    const page = await open({ viewport: { width: 1440, height: 800 } }, { shell: true, page: true });
    try {
      await page.evaluate(
        ([app, theme]) => {
          document.body.style.setProperty("--k2-app", app);
          if (theme === "dark") document.documentElement.classList.replace("light", "dark");
        },
        [app, theme] as const,
      );
      await load(page, fullNote);
      await expectFloating(page, app, theme);
      // a hovered and a pressed control keep their words readable on their own ground
      await page.locator(".nb-book-link").hover();
      await settled(page);
      expect({ app, theme, hover: (await onOwnGround(page, ".nb-book-link", "i")) >= 4.5 }).toEqual({
        app,
        theme,
        hover: true,
      });
      expect({ app, theme, pressed: (await onOwnGround(page, ".nb-edit", ".nb-edit")) >= 4.5 }).toEqual({ app, theme, pressed: true });
      await page.mouse.move(0, 0);
      await page.evaluate(async () => {
        window.toolbarHarness.endSync("RESYNC_REQUIRED", true, true);
        await window.toolbarHarness.settle();
      });
      await page.locator('.k2b-toolbar.k2-floatbar[data-tone="danger"]').waitFor();
      await expectFloating(page, app, theme);
    } finally {
      await page.context().close();
    }
  });

// Below 1200 px the bar floats as well (cloud-dev/notebooks-lesen v3: one compact bar, no docked one), light and dark;
// Bearbeiten, pressed while writing, stands on the light blue of a pressed button, readable.
for (const [app, theme] of [
  ["#0f766e", "light"],
  ["#eab308", "dark"],
] as const)
  test(`at 900 px in ${app} ${theme} the bar floats too, and Bearbeiten pressed is light blue`, async () => {
    const page = await open({ viewport: { width: 900, height: 800 } }, { shell: true, page: true, locale: "de" });
    try {
      await page.evaluate(
        ([app, theme]) => {
          document.body.style.setProperty("--k2-app", app);
          if (theme === "dark") document.documentElement.classList.replace("light", "dark");
        },
        [app, theme] as const,
      );
      await load(page, fullNote);
      await expectFloating(page, app, theme);
      const edit = page.locator(".nb-pill button.nb-edit");
      expect(await edit.getAttribute("aria-pressed")).toBe("true");
      expect((await edit.textContent())?.trim()).toBe("Bearbeiten");
      const blue = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.background = "var(--k2-blue-tint)";
        probe.style.color = "var(--k2-blue-ink)";
        document.querySelector(".nb-pill")!.append(probe);
        const value = [getComputedStyle(probe).backgroundColor, getComputedStyle(probe).color];
        probe.remove();
        return value;
      });
      expect(await edit.evaluate((button) => [getComputedStyle(button).backgroundColor, getComputedStyle(button).color])).toEqual(blue);
      expect({ app, theme, pressed: (await onOwnGround(page, ".nb-edit", ".nb-edit")) >= 4.5 }).toEqual({ app, theme, pressed: true });
      // the toggle and the way into Book are 32 px with round ends, so their ground follows the end of the bar (#7009)
      for (const control of [edit, page.locator(".nb-pill a.nb-book-link")])
        expect(
          await control.evaluate((element) => [Math.round(element.getBoundingClientRect().height), getComputedStyle(element).borderRadius]),
        ).toEqual([32, "999px"]);
      expect(await page.locator(".nb-pill").evaluate((pill) => getComputedStyle(pill).borderTopLeftRadius)).toBe("999px");
    } finally {
      await page.context().close();
    }
  });

// The note's pill is 44 px with its controls centred in it, on the phone too while the note has focus. The bar of a stopped sync
// that takes the writing tools' place is as high and keeps the same space around its controls on every side (@k2b/ui
// `--k2b-pill-control` and `--k2b-pill-inset`).
for (const [name, device] of Object.entries(devices))
  test(`every pill keeps the same space around its controls on every side (${name})`, async () => {
    const page = await open(device);
    try {
      await load(page, "# Cold chain\n\nText");
      await caret(page, "Text", 2);
      const tool = await page.evaluate(() => {
        const pill = document.querySelector<HTMLElement>(".nb-pill")!.getBoundingClientRect();
        return Array.from(document.querySelectorAll<HTMLElement>(".nb-pill .k2b-button"))
          .filter((control) => control.getClientRects().length > 0 && getComputedStyle(control).visibility !== "hidden")
          .map((control) => control.getBoundingClientRect())
          .filter((control) => control.right <= pill.right && control.left >= pill.left)
          .map((control) => ({ height: pill.height, above: control.top - pill.top, below: pill.bottom - control.bottom }));
      });
      // a phone has bold, italic, link and checklist beside the two menus
      expect(tool.length).toBeGreaterThanOrEqual(4);
      for (const control of tool) {
        expect(control.height).toBe(44);
        expect(Math.abs(control.above - control.below)).toBeLessThanOrEqual(0.5);
      }
      const measure = () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>(".k2b-toolbar[data-variant=floating]")).map((pill) => {
            const box = pill.getBoundingClientRect();
            const controls = Array.from(pill.querySelectorAll<HTMLElement>(".k2b-button"))
              .filter(
                (control) =>
                  control.getClientRects().length > 0 &&
                  getComputedStyle(control).visibility !== "hidden" &&
                  !control.closest('[data-overflow="hidden"]'),
              )
              .map((control) => control.getBoundingClientRect());
            const first = controls[0]!;
            const last = controls.at(-1)!;
            const label = pill.querySelector(".k2b-toolbar__label")?.getBoundingClientRect();
            return {
              height: box.height,
              tops: controls.map((control) => control.top - box.top),
              bottoms: controls.map((control) => box.bottom - control.bottom),
              // A pill that starts with its message, or whose tools scroll on beyond its end, has no control at that edge.
              start: label && label.left < first.left ? undefined : first.left - box.left,
              end: last.right > box.right ? undefined : box.right - last.right,
            };
          }),
        );
      const check = (pills: Awaited<ReturnType<typeof measure>>) => {
        expect(pills.length).toBeGreaterThan(0);
        for (const pill of pills) {
          expect(pill.height).toBe(44);
          const inset = pill.tops[0]!;
          for (const value of [...pill.tops, ...pill.bottoms, pill.start ?? inset, pill.end ?? inset])
            expect(Math.abs(value - inset)).toBeLessThanOrEqual(0.5);
          expect(pill.start ?? pill.end).toBeDefined();
        }
      };
      await page.evaluate(async () => {
        window.toolbarHarness.endSync("RESYNC_REQUIRED", true, true);
        await window.toolbarHarness.settle();
      });
      check(await measure());
    } finally {
      await page.context().close();
    }
  });

const caret = (page: Page, text: string, offset = 3) =>
  page.evaluate(
    async ({ text, offset }) => {
      const harness = window.toolbarHarness;
      harness.placeCaret(text, offset);
      await harness.settle();
    },
    { text, offset },
  );

const read = (page: Page) =>
  page.evaluate(async () => {
    const harness = window.toolbarHarness;
    await harness.settle();
    const content = document.querySelector(".cm-content");
    return { ...harness.read(), activeInEditor: content !== null && content.contains(document.activeElement) };
  });

const select = (page: Page, text: string) =>
  page.evaluate(async (text) => {
    const harness = window.toolbarHarness;
    harness.select(text);
    await harness.settle();
  }, text);

const expectEditor = async (page: Page, doc: string, text: string, offset = 3) => {
  expect(await read(page)).toEqual({
    doc,
    anchor: doc.indexOf(text) + offset,
    head: doc.indexOf(text) + offset,
    hasFocus: true,
    activeInEditor: true,
  });
};

const layout = (page: Page) =>
  page.locator(".nb-pill").evaluate((toolbar) => ({
    width: toolbar.getBoundingClientRect().width,
    buttons: Array.from(toolbar.querySelectorAll("button, a.k2b-icon-button")).map((button) => ({
      label: button.getAttribute("aria-label"),
      x: button.getBoundingClientRect().x,
    })),
  }));

const keyboardLayout = (page: Page) =>
  page.evaluate(async () => {
    await window.toolbarHarness.settle();
    const toolbar = document.querySelector<HTMLDivElement>(".nb-pill")!;
    const toolbarRect = toolbar.getBoundingClientRect();
    const scroller = document.querySelector<HTMLDivElement>(".k2b-scroll-area")!;
    const scrollRect = scroller.getBoundingClientRect();
    return {
      top: toolbarRect.top,
      bottom: toolbarRect.bottom,
      marginBottom: toolbar.style.marginBottom,
      // the floating pill stands 20 px above the note as a relative offset; a phone hides it while the note has no focus
      offset: Number.parseFloat(getComputedStyle(toolbar).top) || 0,
      hidden: toolbarRect.height === 0,
      transform: getComputedStyle(toolbar).transform,
      rootBottom: document.getElementById("root")!.getBoundingClientRect().bottom,
      viewportBottom: window.visualViewport!.offsetTop + window.visualViewport!.height,
      scrollTop: scrollRect.top,
      scrollerScrollTop: scroller.scrollTop,
      scrollHeight: scrollRect.height,
      contentHeight: scroller.scrollHeight,
      caret: window.toolbarHarness.caretRect(),
      windowScrollY: window.scrollY,
    };
  });

const expectLifted = async (page: Page) => {
  const bounds = await keyboardLayout(page);
  expect(Math.abs(bounds.bottom - bounds.viewportBottom)).toBeLessThanOrEqual(1);
};

const expectInFlow = async (page: Page) => {
  const bounds = await keyboardLayout(page);
  expect(["", "0px"]).toContain(bounds.marginBottom);
  if (!bounds.hidden) expect(Math.abs(bounds.bottom - bounds.offset - bounds.rootBottom)).toBeLessThanOrEqual(1);
};

describe("editor toolbar above the phone keyboard", () => {
  test("pinch zoom without a keyboard leaves the toolbar and the note alone", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n"));
      await caret(page, "Line 30");
      const before = await keyboardLayout(page);
      for (const offsetTop of [0, 300]) {
        await page.evaluate((offsetTop) => window.keyboard.set({ scale: 2, height: 422, offsetTop }), offsetTop);
        const bounds = await keyboardLayout(page);
        expect(bounds.marginBottom).toBe(before.marginBottom);
        expect(bounds.bottom).toBe(before.bottom);
        expect(bounds.scrollHeight).toBe(before.scrollHeight);
        expect(bounds.scrollerScrollTop).toBe(before.scrollerScrollTop);
        await expectInFlow(page);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("zooming with the keyboard open returns to flow; panning never moves the toolbar or the note", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n"));
      await caret(page, "Line 30");
      await page.evaluate(() => window.keyboard.show(0, 844 - 336));
      await expectLifted(page);
      await page.evaluate(() => window.keyboard.set({ scale: 2, height: 254, offsetTop: 0 }));
      await expectInFlow(page);
      const before = await keyboardLayout(page);
      for (const offsetTop of [0, 200, 80]) {
        await page.evaluate((offsetTop) => window.keyboard.set({ scale: 2, height: 254, offsetTop }), offsetTop);
        const bounds = await keyboardLayout(page);
        expect(bounds.marginBottom).toBe(before.marginBottom);
        expect(bounds.bottom).toBe(before.bottom);
        expect(bounds.scrollHeight).toBe(before.scrollHeight);
        expect(bounds.scrollerScrollTop).toBe(before.scrollerScrollTop);
        await expectInFlow(page);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a tap opens Text style with focus in the note, and picking a heading keeps the toolbar lifted", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, "word here");
      await caret(page, "word");
      await page.evaluate(() => window.keyboard.show(0, 844 - 336));
      await expectLifted(page);
      await page.evaluate(() => {
        document.body.dataset.liftMutations = "0";
        new MutationObserver((mutations) => {
          document.body.dataset.liftMutations = String(Number(document.body.dataset.liftMutations) + mutations.length);
        }).observe(document.querySelector(".nb-pill")!, { attributes: true, attributeFilter: ["style"] });
      });
      await page.getByRole("button", { name: "Text style: Normal text", exact: true }).tap();
      const item = page.getByRole("menuitemradio", { name: /^Heading 2/ });
      expect(await item.isVisible()).toBe(true);
      expect((await read(page)).activeInEditor).toBe(true);
      await expectLifted(page);
      await item.tap();
      const state = await read(page);
      expect(state.doc).toBe("## word here");
      expect(state.activeInEditor).toBe(true);
      expect(await item.isVisible()).toBe(false);
      await expectLifted(page);
      expect(await page.evaluate(() => document.body.dataset.liftMutations)).toBe("0");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a tap opens Insert with focus in the note, and picking Info keeps the toolbar lifted", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, "First line\nLast line");
      await caret(page, "First", 2);
      await page.evaluate(() => window.keyboard.show(0, 844 - 336));
      await expectLifted(page);
      await page.evaluate(() => {
        document.body.dataset.liftMutations = "0";
        new MutationObserver((mutations) => {
          document.body.dataset.liftMutations = String(Number(document.body.dataset.liftMutations) + mutations.length);
        }).observe(document.querySelector(".nb-pill")!, { attributes: true, attributeFilter: ["style"] });
      });
      await page.getByRole("button", { name: "Insert", exact: true }).tap();
      const item = page.getByRole("menuitem", { name: /^Info/ });
      expect(await item.isVisible()).toBe(true);
      expect((await read(page)).activeInEditor).toBe(true);
      await expectLifted(page);
      await item.tap();
      const state = await read(page);
      expect(state.doc).toBe("First line\n\n:::info\n\n:::\n\nLast line");
      expect(state.activeInEditor).toBe(true);
      expect(await item.isVisible()).toBe(false);
      await expectLifted(page);
      expect(await page.evaluate(() => document.body.dataset.liftMutations)).toBe("0");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a toolbar mounted with the keyboard already open is lifted at once", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, "word here");
      await caret(page, "word");
      await page.evaluate(async () => {
        const harness = window.toolbarHarness;
        const remount = harness.remountToolbar();
        if (document.querySelector(".nb-pill")) throw new Error("Toolbar must be unmounted before the keyboard opens");
        window.keyboard.show(0, 844 - 336);
        harness.placeCaret("word", 3);
        await remount;
        await harness.settle();
      });
      expect((await read(page)).activeInEditor).toBe(true);
      await expectLifted(page);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a visual viewport only a little shorter does not lift the toolbar", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, "word here");
      await caret(page, "word");
      await page.evaluate(() => window.keyboard.show(0, 844 - 55));
      await expectInFlow(page);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard opening and panning shrink the scroller and keep the last-line caret above the toolbar", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, Array.from({ length: 60 }, (_, index) => `${index + 1}. Item ${index + 1}`).join("\n"));
      await caret(page, "Item 60", 7);
      const before = await keyboardLayout(page);
      expect(before.contentHeight).toBeGreaterThan(before.scrollHeight);
      for (const [top, height] of [
        [0, 844 - 336],
        [120, 400],
      ] as const) {
        await page.evaluate(({ top, height }) => window.keyboard.show(top, height), { top, height });
        const bounds = await keyboardLayout(page);
        expect(Math.abs(bounds.bottom - bounds.viewportBottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(before.scrollHeight - bounds.scrollHeight - (before.bottom - bounds.bottom))).toBeLessThanOrEqual(1);
        expect(bounds.caret).not.toBeNull();
        expect(bounds.caret!.bottom).toBeLessThanOrEqual(bounds.top + 0.5);
        expect(bounds.caret!.top).toBeGreaterThanOrEqual(bounds.scrollTop);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("Indent and Undo keep the toolbar lifted and focus in the editor", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, original);
      await caret(page, "Charger");
      await page.evaluate(() => window.keyboard.show(0, 844 - 336));
      await expectLifted(page);
      await textAction(page, indentLabel);
      await expectEditor(page, nested, "Charger");
      await expectLifted(page);
      await textAction(page, "Undo");
      await expectEditor(page, original, "Charger");
      await expectLifted(page);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("closing the keyboard returns the toolbar to flow without scrolling the window", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, original);
      await caret(page, "Charger");
      const scrollY = await page.evaluate(() => window.scrollY);
      await page.evaluate(() => window.keyboard.show(0, 844 - 336));
      await expectLifted(page);
      await page.evaluate(() => window.keyboard.hide());
      await expectInFlow(page);
      expect((await keyboardLayout(page)).windowScrollY).toBe(scrollY);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("blurring the editor drops the lift while the keyboard remains open", async () => {
    const page = await open(devices.phone!, { keyboard: true });
    try {
      await load(page, original);
      await caret(page, "Charger");
      await page.evaluate(() => window.keyboard.show(0, 844 - 336));
      await expectLifted(page);
      await page.evaluate(() => window.toolbarHarness.blur());
      await expectInFlow(page);
      expect((await read(page)).activeInEditor).toBe(false);
      expect((await keyboardLayout(page)).viewportBottom).toBe(844 - 336);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

test("a fine-pointer desktop keeps the focused toolbar in flow when the visual viewport shrinks", async () => {
  const page = await open(devices.desktop!, { keyboard: true });
  try {
    await load(page, original);
    await caret(page, "Charger");
    await page.evaluate(() => window.keyboard.show(0, 500));
    await expectInFlow(page);
    expect((await keyboardLayout(page)).transform).toBe("none");
    expect((await read(page)).activeInEditor).toBe(true);
  } finally {
    await page.context().close();
  }
}, 30_000);

const textAction = async (page: Page, label: string) => {
  await page.getByRole("button", { name: /^Text style: / }).click();
  await page.getByRole("menuitem", { name: new RegExp("^" + label) }).click();
};
test("phone indentation preserves focus and availability follows the selected line", async () => {
  const page = await open(devices.phone!);
  try {
    await load(page, original);
    await caret(page, "Charger");
    const before = await layout(page);
    await textAction(page, indentLabel);
    await expectEditor(page, nested, "Charger");
    await textAction(page, outdentLabel);
    await expectEditor(page, original, "Charger");
    await caret(page, "Pack", 2);
    expect(await layout(page)).toEqual(before);
    await page.getByRole("button", { name: "Text style: Numbered list", exact: true }).tap();
    const item = page.getByRole("menuitem", { name: /^Indent/ });
    expect(await item.isDisabled()).toBe(true);
    await item.tap({ force: true });
    expect((await read(page)).doc).toBe(original);
    expect((await read(page)).hasFocus).toBe(true);
  } finally {
    await page.context().close();
  }
}, 30000);

test("a desktop finds Numbered list in Insert and indentation in Text, keeping focus and the caret", async () => {
  const page = await open(devices.desktop!);
  try {
    await load(page, original);
    await caret(page, "Charger");
    expect(await page.getByRole("button", { name: indentLabel, exact: true }).count()).toBe(0);
    for (const [label, doc] of [
      [indentLabel, nested],
      [outdentLabel, original],
    ] as const) {
      await page.getByRole("button", { name: "Text style: Numbered list", exact: true }).click();
      const item = page.getByRole("menuitem", { name: new RegExp(`^${label}`) });
      if (process.env.NOTEBOOKS_V2_SHOTS) await page.screenshot({ path: `${process.env.NOTEBOOKS_V2_SHOTS}/text.png` });
      expect(await item.textContent()).toContain(label === indentLabel ? "]" : "[");
      await item.click();
      await expectEditor(page, doc, "Charger");
    }
    await page.getByRole("button", { name: "Insert", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Numbered list/ }).waitFor({ state: "visible" });
    if (process.env.NOTEBOOKS_V2_SHOTS) await page.screenshot({ path: `${process.env.NOTEBOOKS_V2_SHOTS}/insert.png` });
  } finally {
    await page.context().close();
  }
}, 30_000);

for (const width of [320, 390])
  test(`at ${width}px the entire toolbar fits, with single-line shortcuts in both menus`, async () => {
    const page = await open({ ...phone, viewport: { width, height: 844 } }, { locale: "de" });
    try {
      await load(page, original);
      await caret(page, "Charger");
      const tools = page.locator(".notebooks-editor-toolbar__tools");
      expect(await tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      for (const [label, group] of [
        ["Textstil: Nummerierte Liste", "Blöcke"],
        ["Einfügen", "Grundlagen"],
      ] as const) {
        const trigger = page.getByRole("button", { name: label, exact: true });
        const box = await trigger.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        await trigger.tap();
        await page.getByRole("menuitem").first().waitFor();
        await page.getByRole("group", { name: group }).waitFor();
        const clipped = await page
          .locator(".k2-menu:visible .k2-mi-label")
          .evaluateAll((items) =>
            items
              .filter(
                (item) =>
                  item.scrollWidth > item.clientWidth + 1 ||
                  item.getBoundingClientRect().height > parseFloat(getComputedStyle(item).lineHeight) * 1.5,
              )
              .map((item) => item.textContent),
          );
        expect(clipped).toEqual([]);
        await page.keyboard.press("Escape");
      }
    } finally {
      await page.context().close();
    }
  }, 30000);

test("on a Mac the style menu offers no Heading 3 shortcut, because macOS takes ⇧⌘3 for screenshots", async () => {
  const context = await browser.newContext(devices.desktop);
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" }));
  const page = await context.newPage();
  try {
    await page.goto(server.url.href);
    await page.waitForFunction(() => "toolbarHarness" in window);
    await load(page, "word here");
    await page.getByRole("button", { name: "Text style: Normal text", exact: true }).click();
    expect(await page.getByRole("menuitemradio", { name: /^Heading 2/ }).textContent()).toContain("⇧⌘2");
    expect(await page.getByRole("menuitemradio", { name: /^Heading 3/ }).textContent()).not.toContain("⌘");
  } finally {
    await context.close();
  }
});

describe.each(Object.entries(devices))("editor toolbar list kinds (%s)", (name, device) => {
  test("visible list buttons convert the selected lines instead of stacking prefixes, keeping focus and the caret", async () => {
    const page = await open(device);
    try {
      await load(page, "- Pack\n  - Charger");
      await page.evaluate(async () => {
        const harness = window.toolbarHarness;
        harness.placeCaret("Pack", 0);
        await harness.settle();
      });
      // Select from "Pack" to the end so both depths convert.
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+End");
      for (const [label, doc] of [
        ["Numbered list", "1. Pack\n   1. Charger"],
        ["Checklist", "- [ ] Pack\n  - [ ] Charger"],
      ] as const) {
        // A desktop finds the numbered list in "⋮"; touch screens show it in the pill.
        if (label === "Numbered list") {
          await page.getByRole("button", { name: "Insert", exact: true }).click();
          await page.getByRole("menuitem", { name: /^Numbered list/ }).click();
        } else {
          const item = page.getByRole("button", { name: label, exact: true });
          await (name === "phone" ? item.tap() : item.click());
        }
        const state = await read(page);
        expect(state.doc).toBe(doc);
        expect(state.hasFocus).toBe(true);
        expect(state.head).toBe(doc.length);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe.each(Object.entries(devices))("editor toolbar inline formatting and insertion (%s)", (name, device) => {
  // A pointer press must not move focus: its mousedown default is prevented. Solid delegates the handler to the
  // document, so a window listener sees the final result, also for the mousedown that follows a tap.
  const pressKeepingFocus = async (page: Page, label: string) => {
    const button = page.getByRole("button", { name: label, exact: true });
    await page.evaluate((label) => {
      delete document.body.dataset.pointerPrevented;
      window.addEventListener(
        label === "Insert" ? "pointerdown" : "mousedown",
        (event) => {
          document.body.dataset.pointerPrevented = String(event.defaultPrevented);
        },
        { once: true },
      );
    }, label);
    if (name === "phone") {
      await button.tap();
    } else {
      const box = await button.boundingBox();
      if (!box) throw new Error(`Missing toolbar button: ${label}`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      expect((await read(page)).activeInEditor).toBe(true);
      await page.mouse.up();
    }
    expect(await page.evaluate(() => document.body.dataset.pointerPrevented)).toBe("true");
  };

  test("Bold preserves editor focus and the selected word on both presses", async () => {
    const page = await open(device);
    try {
      await load(page, "Ein Wort hier");
      await select(page, "Wort");
      expect(await read(page)).toEqual({ doc: "Ein Wort hier", anchor: 4, head: 8, hasFocus: true, activeInEditor: true });
      await pressKeepingFocus(page, "Bold");
      expect(await read(page)).toEqual({ doc: "Ein **Wort** hier", anchor: 6, head: 10, hasFocus: true, activeInEditor: true });
      await pressKeepingFocus(page, "Bold");
      expect(await read(page)).toEqual({ doc: "Ein Wort hier", anchor: 4, head: 8, hasFocus: true, activeInEditor: true });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("Web link keeps the selection on cancel and resumes typing after the link", async () => {
    const page = await open(device);
    try {
      await load(page, "word");
      await select(page, "word");
      const dialog = page.getByRole("dialog");
      const pick = async () => {
        await pressKeepingFocus(page, "Insert");
        const item = page.getByRole("menuitem", { name: /^Web link/ });
        await (name === "phone" ? item.tap() : item.click());
        await dialog.waitFor();
      };
      await pick();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      expect(await read(page)).toMatchObject({ doc: "word", anchor: 0, head: 4, activeInEditor: true });
      await pick();
      await dialog.getByRole("textbox").fill("https://example.org/a(b)");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached" });
      expect((await read(page)).activeInEditor).toBe(true);
      await page.keyboard.type("next");
      expect((await read(page)).doc).toBe("[word](https://example.org/a%28b%29) next");
    } finally {
      await page.context().close();
    }
  }, 30000);

  test("Insert keeps focus on pointer down and inserts an Info callout at the caret line", async () => {
    const page = await open(device);
    try {
      await load(page, "First line\nLast line");
      await caret(page, "First", 2);
      await pressKeepingFocus(page, "Insert");
      const item = page.getByRole("menuitem", { name: /^Info/ });
      expect(await item.isVisible()).toBe(true);
      await (name === "phone" ? item.tap() : item.click());
      const doc = "First line\n\n:::info\n\n:::\n\nLast line";
      expect(await read(page)).toEqual({
        doc,
        anchor: doc.indexOf(":::info") + 8,
        head: doc.indexOf(":::info") + 8,
        hasFocus: true,
        activeInEditor: true,
      });
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe.each(Object.entries(devices))("toolbar active states and keyboard navigation (%s)", (name, device) => {
  test("keys on the trigger still move focus into the menu", async () => {
    const page = await open(device);
    try {
      await load(page, "word here");
      // A phone shows the pill while the note has focus.
      if (name === "phone") await caret(page, "word");
      const trigger = page.getByRole("button", { name: "Text style: Normal text", exact: true });
      const first = page.getByRole("menuitemradio").first();
      await trigger.focus();
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.toolbarHarness.settle());
      expect(await first.isVisible()).toBe(true);
      expect(await first.evaluate((item) => document.activeElement === item)).toBe(true);
      await page.keyboard.press("Escape");
      await page.evaluate(() => window.toolbarHarness.settle());
      expect(await first.isVisible()).toBe(false);
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");
      if (name === "desktop") {
        // a press of the pointer opens it and leaves the focus where it was (keepFocus); a key then walks into it
        await trigger.click();
        await page.evaluate(() => window.toolbarHarness.settle());
        await first.waitFor();
        expect(await trigger.evaluate((button) => document.activeElement === button)).toBe(true);
        await page.keyboard.press("ArrowDown");
        await page.evaluate(() => window.toolbarHarness.settle());
        expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("menuitemradio");
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("every control keeps its bounding rectangle as the caret and selection change formats", async () => {
    const page = await open(device);
    try {
      await load(page, "plain\n\n**bold**\n\n==highlight==\n\n- item\n\n## heading\n\n###### deepest");
      const rectangles = () =>
        page
          .locator(".nb-pill")
          .evaluate((toolbar) =>
            Array.from(toolbar.querySelectorAll("button, a.k2b-icon-button")).map((control) => control.getBoundingClientRect().toJSON()),
          );
      await caret(page, "plain", 2);
      const original = await rectangles();
      for (const [text, offset] of [
        ["bold", 2],
        ["highlight", 3],
        ["item", 2],
        ["heading", 3],
        ["deepest", 3],
      ] as const) {
        await caret(page, text, offset);
        expect(await rectangles()).toEqual(original);
      }
      await select(page, "bold");
      expect(await rectangles()).toEqual(original);
      expect(await page.getByRole("button", { name: "Bold", exact: true }).getAttribute("aria-pressed")).toBe("true");
      await caret(page, "heading");
      expect(await page.getByRole("button", { name: "Text style: Heading 2", exact: true }).count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("one tab stop and wrapping arrow keys navigate the rendered toolbar controls", async () => {
    const page = await open(device);
    try {
      await load(page, "word here");
      if (name === "phone") await caret(page, "word");
      const items = page.locator(".notebooks-editor-toolbar__tools");
      // each control in sight by its place in the bar (a menu's button is named by its words, not an aria-label)
      const visible = await items.evaluate((toolbar) =>
        Array.from(toolbar.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]"))
          .filter(
            (control) =>
              !control.closest("[popover], .k2-menu") &&
              !control.matches(":disabled") &&
              control.getClientRects().length > 0 &&
              getComputedStyle(control).visibility !== "hidden",
          )
          .map((control, index) => {
            control.dataset.place = String(index);
            return String(index);
          }),
      );
      const first = visible[0]!,
        second = visible[1]!,
        last = visible.at(-1)!;
      await items.locator(`[data-place="${first}"]`).focus();
      const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.place);
      for (const [key, expected] of [
        ["ArrowRight", second],
        ["ArrowLeft", first],
        ["ArrowLeft", last],
        ["ArrowRight", first],
        ["End", last],
        ["Home", first],
      ]) {
        await page.keyboard.press(key!);
        expect(await focused()).toBe(expected!);
        expect(await items.locator('[tabindex="0"]').count()).toBe(1);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("style menu keeps the selection in the note and applies its checked heading", async () => {
    const page = await open(device);
    try {
      await load(page, "word here");
      await select(page, "word");
      const trigger = page.getByRole("button", { name: "Text style: Normal text", exact: true });
      await (name === "phone" ? trigger.tap() : trigger.click());
      const item = page.getByRole("menuitemradio", { name: /^Heading 2/ });
      await (name === "phone" ? item.tap() : item.click());
      expect(await read(page)).toEqual({ doc: "## word here", anchor: 3, head: 7, hasFocus: true, activeInEditor: true });
      const updated = page.getByRole("button", { name: "Text style: Heading 2", exact: true });
      await (name === "phone" ? updated.tap() : updated.click());
      expect(await page.getByRole("menuitemradio", { name: /^Heading 2/ }).getAttribute("aria-checked")).toBe("true");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("Undo and Redo in Text restore the action and focus", async () => {
    const page = await open(device);
    try {
      await load(page, "word");
      await select(page, "word");
      await page.getByRole("button", { name: "Bold", exact: true }).click();
      expect((await read(page)).doc).toBe("**word**");
      await textAction(page, "Undo");
      expect((await read(page)).doc).toBe("word");
      await textAction(page, "Redo");
      expect((await read(page)).doc).toBe("**word**");
      expect((await read(page)).activeInEditor).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe.each(Object.entries(devices))("sync ended toolbar layout (%s)", (_name, device) => {
  test("both recovery bars preserve the toolbar and scroller bounds in English and German", async () => {
    for (const locale of ["en", "de"]) {
      const page = await open(device, { locale });
      try {
        await load(page, "# Keep this note\n\nUnsaved words");
        const bounds = () =>
          page.evaluate(() => {
            const rect = (selector: string) => {
              const box = document.querySelector(selector)!.getBoundingClientRect();
              return { x: box.x, y: box.y, width: box.width, height: box.height };
            };
            return {
              scroller: rect("[data-editor-scroller]"),
              editor: rect(".cm-scroller"),
            };
          });
        const original = await bounds();
        const same = (actual: Awaited<ReturnType<typeof bounds>>) => {
          // The red recovery pill takes the tool pill's place over the note's bottom edge; the note never moves.
          for (const surface of ["scroller", "editor"] as const)
            for (const dimension of ["x", "y", "width", "height"] as const)
              expect(Math.abs(actual[surface][dimension] - original[surface][dimension])).toBeLessThanOrEqual(0.5);
        };
        for (const [code, recovery] of [
          ["STORAGE_EXHAUSTED", false],
          ["SESSION_EXPIRED", false],
          ["RESYNC_REQUIRED", true],
        ] as const) {
          await page.evaluate(
            async ([code, recovery]) => {
              window.toolbarHarness.endSync(code, true, recovery);
              await window.toolbarHarness.settle();
            },
            [code, recovery] as const,
          );
          same(await bounds());
          const fit = await page.locator("[data-sync-ended]").evaluate((row) => {
            const box = row.getBoundingClientRect();
            const pill = row.querySelector<HTMLElement>('.k2b-toolbar[data-tone="danger"]')!;
            const pillBox = pill.getBoundingClientRect();
            const first = pill.querySelector<HTMLElement>(".k2b-toolbar__action")!;
            const style = getComputedStyle(row);
            const content = box.width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
            return {
              // One bar of the stopped state spans the row and keeps the floating height; its first action (copy or sign in) stays.
              spansRow: Math.abs(pillBox.width - content) <= 1,
              // Every control, the wrapped navigation too, has the pill's one round size.
              sameControls: Array.from(pill.querySelectorAll<HTMLElement>(".k2b-button"))
                .filter((button) => button.getClientRects().length > 0 && !button.closest('[data-overflow="hidden"]'))
                .every((button) => {
                  const control = button.getBoundingClientRect();
                  return control.width >= 32 && control.height === 32;
                }),
              // The save state is never cut: it shows whole, and only the reason after it may drop.
              stateWhole: (() => {
                const main = pill.querySelector<HTMLElement>(".k2b-toolbar__label-main")!;
                return main.scrollWidth <= main.clientWidth;
              })(),
              // the floating bars' look (k2-floatbar): its surface is the bar's colour, not a red one
              floating: (() => {
                const probe = document.createElement("span");
                probe.style.background = "var(--k2-surface)";
                pill.append(probe);
                const bar = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return (
                  pill.classList.contains("k2-floatbar") && bar !== "rgba(0, 0, 0, 0)" && getComputedStyle(pill).backgroundColor === bar
                );
              })(),
              firstShown: first.getClientRects().length > 0,
              pageFits: document.documentElement.scrollWidth <= innerWidth,
              // Phones hide the navigation button (the header's menu takes its place); every shown control fits.
              controlsFit: Array.from(row.querySelectorAll("button"))
                // An idle More keeps its box out of the flow, hidden.
                .filter((button) => button.getClientRects().length > 0 && !button.closest('[data-overflow="hidden"]'))
                .every((button) => {
                  const control = button.getBoundingClientRect();
                  return (
                    control.left >= box.left &&
                    control.right <= box.right &&
                    control.right <= innerWidth &&
                    control.top >= box.top &&
                    control.bottom <= box.bottom
                  );
                }),
            };
          });
          expect(fit).toEqual({
            spansRow: true,
            sameControls: true,
            stateWhole: true,
            floating: true,
            firstShown: true,
            pageFits: true,
            controlsFit: true,
          });
          await page.evaluate(async () => {
            window.toolbarHarness.resumeSync();
            await window.toolbarHarness.settle();
          });
          same(await bounds());
        }
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);
});

// The time of the last save stays in the bar when the connection ends for good, whole, beside the state or below it.
for (const width of [1440, 800, 390, 320])
  for (const locale of ["en", "de"])
    test(`a stopped sync says when the note was last saved (${width}, ${locale})`, async () => {
      const phone = width < 600;
      const page = await open(
        { ...(phone ? devices.phone! : {}), viewport: { width, height: 800 } },
        { shell: !phone, page: true, locale },
      );
      try {
        await load(page, fullNote);
        await page.evaluate(() => window.toolbarHarness.sending({ unsent: false, lastSavedAt: "2026-11-30T09:58:00Z" }));
        for (const [code, unsent, recovery] of [
          ["SESSION_EXPIRED", true, false],
          ["ACCESS_REVOKED", true, false],
          ["NOTE_LOCKED", false, false],
          ["RESYNC_REQUIRED", true, true],
        ] as const) {
          await page.evaluate(
            async ([code, unsent, recovery]) => {
              window.toolbarHarness.endSync(code, unsent, recovery);
              await window.toolbarHarness.settle();
            },
            [code, unsent, recovery] as const,
          );
          const label = page.locator("[data-sync-ended] .k2b-toolbar__label");
          const state =
            locale === "de" ? (unsent ? "Nicht gespeichert" : "Alles gespeichert") : unsent ? "Changes not saved" : "All changes saved";
          expect(await label.textContent()).toStartWith(`${state} · ${locale === "de" ? "zuletzt gespeichert" : "last saved"} `);
          expect(await label.locator(".nb-stop-time").textContent()).toMatch(/0?9:58/);
          const seen = await label.evaluate((label) => {
            const bar = label.closest(".k2b-toolbar")!.getBoundingClientRect();
            const clip = label.getBoundingClientRect();
            const whole = [...label.querySelectorAll(".nb-stop-state > span:not(.nb-stop-dot)")].map((part) => {
              const box = part.getBoundingClientRect();
              return (
                box.width > 0 &&
                box.left >= clip.left &&
                box.right <= clip.right + 0.5 &&
                box.top >= clip.top - 0.5 &&
                box.bottom <= clip.bottom + 0.5
              );
            });
            const detail = label.querySelector(".k2b-toolbar__label-detail")!.getBoundingClientRect();
            return {
              whole,
              height: bar.height,
              // the reason is there whole or not at all
              reason: detail.top >= clip.bottom - 0.5 || detail.right <= clip.right + 0.5,
              action: label.closest(".k2b-toolbar")!.querySelector(".k2b-toolbar__action")!.getBoundingClientRect().width >= 32,
              pageFits: document.documentElement.scrollWidth <= innerWidth,
            };
          });
          expect({ code, ...seen }).toEqual({ code, whole: [true, true], height: 44, reason: true, action: true, pageFits: true });
          if (process.env.NOTEBOOKS_V2_SHOTS)
            await page.screenshot({ path: `${process.env.NOTEBOOKS_V2_SHOTS}/ended-${width}-${locale}-${code}.png` });
          await page.evaluate(async () => {
            window.toolbarHarness.resumeSync();
            await window.toolbarHarness.settle();
          });
        }
      } finally {
        await page.context().close();
      }
    }, 30_000);

// A stopped sync takes the writing tools, never the page: Bearbeiten, Buch and "⋯" stay, beside the statement
// where both fit and below it, in the place they had, where they do not (also while the statement's button has the
// focus). Both bars are as high as the note's own and as far from its bottom edge.
for (const [name, device, shell] of [
  ["desktop", { viewport: { width: 1440, height: 800 } }, true],
  ["phone", devices.phone!, false],
] as const)
  test(`a stopped sync keeps the page half of the bar in reach (${name})`, async () => {
    const page = await open(device, { shell, page: true, locale: "de" });
    try {
      await load(page, fullNote);
      await page.evaluate(async () => {
        window.toolbarHarness.endSync("RESYNC_REQUIRED", true, true);
        await window.toolbarHarness.settle();
      });
      await page.locator("[data-sync-ended] .nb-pill").waitFor();
      const geometry = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const frame = box(".notebook-editor-frame");
        const statement = box("[data-sync-ended] .k2b-toolbar");
        const half = box("[data-sync-ended] .nb-pill");
        return {
          heights: [statement.height, half.height],
          below: [frame.bottom - statement.bottom, frame.bottom - half.bottom].map(Math.round),
          beside: statement.right < half.left,
          centred: Math.abs(half.left - frame.left - (frame.right - half.right)) <= 1,
          statementFocused: !!document.activeElement?.closest("[data-sync-ended] .k2b-toolbar"),
        };
      });
      expect(geometry).toEqual(
        name === "desktop"
          ? { heights: [44, 44], below: [20, 20], beside: true, centred: false, statementFocused: true }
          : { heights: [44, 44], below: [80, 28], beside: false, centred: true, statementFocused: true },
      );
      const half = page.locator("[data-sync-ended] .nb-pill");
      for (const control of [".nb-edit", ".nb-book-link", 'button[aria-label="Weitere Aktionen"]'])
        expect([control, await half.locator(control).isVisible()]).toEqual([control, true]);
      if (name === "phone") return;
      // "⋯" works there too, with the browser's own keys beside Drucken
      await half.locator('button[aria-label="Weitere Aktionen"]').click();
      const print = page.getByRole("menuitem", { name: /^Drucken/ });
      await print.waitFor();
      if (process.env.NOTEBOOKS_V2_SHOTS) await page.screenshot({ path: `${process.env.NOTEBOOKS_V2_SHOTS}/note-view.png` });
      expect(await print.textContent()).toMatch(/Drucken.*P/);
    } finally {
      await page.context().close();
    }
  }, 30_000);

// Each icon a tool in the pill shows has one size, 16 px as the mockup draws it (cloud-dev/notebooks-editor-pill v1),
// the comments among them (an icon with its own size class once read smaller than its neighbours).
test("every control icon in the editor toolbar has the same size", async () => {
  const page = await open({ viewport: { width: 1280, height: 800 } });
  try {
    // the editor's own tools (v1 buttons of @k2b/editor) and the pill's v2 comments button
    const sizes = await page.$$eval(
      ".nb-pill .k2b-button > .k2b-button__label > .ti:first-child, .nb-pill .k2-btn > .k2-icon:first-child",
      (icons) =>
        icons.filter((icon) => icon.getClientRects().length > 0).map((icon) => `${icon.className}: ${getComputedStyle(icon).fontSize}`),
    );
    expect(sizes.length).toBeGreaterThan(8);
    expect(sizes).toContain("ti ti-plus k2-icon: 16px");
    expect(sizes.filter((size) => !size.endsWith(": 16px"))).toEqual([]);
  } finally {
    await page.context().close();
  }
});

// cloud-dev/notebooks-lesen v3, variant C on the phone: the same compact bar as on the desktop, no round button and no
// sheet. While the note has no focus it holds Bearbeiten, the book and "⋯"; while the note has
// focus the writing tools take its place above the keyboard.
test("on the phone the bar holds the page half while the note has no focus, and the writing tools while it has", async () => {
  const page = await open(devices.phone!, { locale: "de", page: true });
  try {
    await load(page, "# Wareneingang\n\nText");
    await page.evaluate(async () => {
      window.toolbarHarness.blur();
      await window.toolbarHarness.settle();
    });
    expect(await page.locator(".nb-fab, .nb-fab-btn, .nb-sheet-tool").count()).toBe(0);
    const shown = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".nb-pill .nb-edit, .nb-pill .nb-book-link, .nb-pill .k2-btn, .nb-pill .k2b-button")]
          .filter((control) => control.getClientRects().length > 0 && control.getBoundingClientRect().width > 0)
          .map((control) => control.className.split(" ")[0]),
      );
    const half = await shown();
    expect(half).toEqual(["nb-edit", "nb-book-link", "k2-btn"]);
    expect(half).not.toContain("k2b-button");
    // Bearbeiten keeps its word
    await page.locator(".nb-pill .nb-edit span").waitFor({ state: "visible" });
    const pill = (await page.locator(".nb-pill").boundingBox())!;
    expect(Math.round(pill.height)).toBe(44);
    expect(pill.x).toBeGreaterThan(0);
    expect(pill.x + pill.width).toBeLessThan(390);
    expect(Math.abs(pill.x - (390 - pill.x - pill.width))).toBeLessThanOrEqual(1);

    await caret(page, "Text", 2);
    const tools = await shown();
    expect(tools.filter((name) => name === "k2b-button").length).toBeGreaterThan(4);
    expect(tools).not.toContain("nb-edit");
  } finally {
    await page.context().close();
  }
}, 30_000);

// The phone has no pointer over the title, so in Bearbeiten its "⋯" offers the note's symbol and cover, with what each
// is now; an entry asks the note to open its picker. The view options stand in the same menu.
test("the phone's ⋯ offers the view options and the note's symbol and cover, and an entry opens the note's picker", async () => {
  const page = await open(devices.phone!, { locale: "de", page: true });
  try {
    await load(page, "# Wareneingang");
    await page.evaluate(async () => {
      window.toolbarHarness.blur();
      await window.toolbarHarness.settle();
      const opened: string[] = [];
      Object.assign(window, { lookOpened: opened });
      window.addEventListener("notebooks.note.look.open", (event) => opened.push((event as CustomEvent<{ picker: string }>).detail.picker));
    });
    await page.locator('.nb-pill button[aria-label="Weitere Aktionen"]').tap();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    for (const name of [/^Formatiert/, /^Markdown/, /^Versionsverlauf/])
      await menu
        .getByRole("menuitemradio", { name })
        .or(menu.getByRole("menuitemcheckbox", { name }))
        .or(menu.getByRole("menuitem", { name }))
        .first()
        .waitFor();
    const symbol = menu.getByRole("menuitem", { name: /^Symbol/ });
    const cover = menu.getByRole("menuitem", { name: /^Titelbild/ });
    expect(await symbol.textContent()).toContain("📦");
    expect(await cover.textContent()).toContain("Bild");
    await cover.tap();
    await page.waitForFunction(() => (window as unknown as { lookOpened: string[] }).lookOpened.length === 1);
    expect(await page.evaluate(() => (window as unknown as { lookOpened: string[] }).lookOpened)).toEqual(["cover"]);
  } finally {
    await page.context().close();
  }
}, 30_000);

// "Speichert …" (the pill's quiet status): only edits that stay on their way for 2 s while connected show it, in the
// problem's place above the pill, and it goes once they are sent. The clock is frozen, so the test never waits.
test("the pill says 'Speichert …' after edits stay unsent for 2 s while connected, and nothing moves", async () => {
  const page = await open(devices.desktop!, { locale: "de" });
  try {
    await load(page, "# Wareneingang\n\nText");
    // frozen: time moves only by runFor
    await page.clock.install({ time: new Date("2026-11-30T10:00:00Z") });
    await page.clock.pauseAt(new Date("2026-11-30T10:00:01Z"));
    const status = page.locator(".nb-pill-status");
    const pill = await page.locator(".nb-pill").boundingBox();
    await page.evaluate(() => window.toolbarHarness.sending({ unsent: true }));
    await page.clock.runFor(1_999);
    expect(await status.allTextContents()).toEqual([]);
    await page.clock.runFor(2);
    expect(await status.allTextContents()).toEqual(["Speichert …"]);
    expect(await status.getAttribute("data-tone")).toBe("quiet");
    expect(await page.locator(".nb-pill").boundingBox()).toEqual(pill);
    // sent: it goes at once
    await page.evaluate(() => window.toolbarHarness.sending({ unsent: false }));
    expect(await status.count()).toBe(0);
    // without a connection only that notice shows, never "Speichert …"
    await page.evaluate(() => window.toolbarHarness.sending({ unsent: true, connected: false, lastSavedAt: "2026-11-30T09:58:00Z" }));
    await page.clock.runFor(2_500);
    // ... which says since when nothing is saved, and tries again on a press
    expect(await status.locator("[role=status]").allTextContents()).toEqual(["Offline · zuletzt gespeichert 09:58"]);
    expect(await page.locator(".nb-pill").boundingBox()).toEqual(pill);
    await status.getByRole("button", { name: "Erneut verbinden" }).click();
    expect(await page.evaluate(() => window.toolbarHarness.reconnects())).toBe(1);
    expect(await status.getByRole("button").getAttribute("aria-busy")).toBe("true");
    // a try that brought no connection ends, so the person can try again
    await page.clock.runFor(5_000);
    expect(await status.getByRole("button").getAttribute("aria-busy")).toBeNull();
  } finally {
    await page.context().close();
  }
}, 30_000);
