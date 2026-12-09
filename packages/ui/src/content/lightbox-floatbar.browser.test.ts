import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../test/browser";
import { pdfFixture } from "../../test/pdf-fixture";
import { readFloatingBars } from "../v2/testing";

// The Lightbox's floating controls on a v2 page (`k2-floatbar` under `.k2-ui`): its actions top right with the filled
// "Open", its zoom and pages, and its paging arrows wear the one look of the floating bars, solid in the page's primary
// blue (light and dark), readable and concentric; the name and the film strip stay glass. On a v1 page all of it keeps
// its glass. The shipped build runs as an ES module with its chunks, as in an app (lightbox.browser.test.ts).
const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "dist/v2.css"), "utf8");
const origin = "http://k2b-lightbox-floatbar.test/";
const icons = readFileSync(resolve(ui, "dist/tabler.css"), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, `url($1${origin}`);
const entry = resolve(import.meta.dir, "lightbox-floatbar.fixture.ts");
const result = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
    import { createSignal, Show } from "solid-js";
    import { createComponent, render } from "solid-js/web";
    import { Button, Lightbox } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
    const photo = (sky, ground, sun) => "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='1600' height='1067'><defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='" + sky + "'/><stop offset='1' stop-color='" + ground + "'/></linearGradient></defs><rect width='100%' height='100%' fill='url(#g)'/><circle cx='70%' cy='30%' r='9%' fill='" + sun + "'/><path d='M0 800 L400 520 L700 760 L1000 480 L1600 820 L1600 1067 L0 1067 Z' fill='" + ground + "' opacity='0.7'/></svg>");
    const items = [
      { name: "Kommode-im-Licht.jpg", meta: "JPG · 2.4 MB", src: photo("#f8fafc", "#e7e5e4", "#fde68a"), downloadUrl: "/a.jpg",
        open: { onOpen: () => {} }, actions: [{ label: "Umbenennen", icon: "ti ti-pencil", onClick: () => {} }] },
      { name: "Sekretär-bei-Nacht.jpg", meta: "JPG · 3.1 MB", src: photo("#0c0a09", "#1c1917", "#57534e"), downloadUrl: "/b.jpg",
        open: { onOpen: () => {} }, actions: [{ label: "Umbenennen", icon: "ti ti-pencil", onClick: () => {} }] },
      { name: "Angebot-0412.pdf", meta: "PDF · 412 KB", src: "/doc.pdf", downloadUrl: "/doc.pdf", open: { onOpen: () => {} } },
    ];
    const [index, setIndex] = createSignal(Number(new URLSearchParams(location.search).get("index") ?? 0));
    const [open, setOpen] = createSignal(false);
    render(() => [
      createComponent(Button, { size: "sm", variant: "secondary", onClick: () => setOpen(true), children: "View files" }),
      createComponent(Show, { get when() { return open(); }, get children() {
        return createComponent(Lightbox, { items, get index() { return index(); }, onIndexChange: setIndex, onClose: () => setOpen(false) });
      } }),
    ], document.getElementById("app"));
  `,
  },
  target: "browser",
  format: "esm",
  splitting: true,
  naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
});
if (!result.success) throw new AggregateError(result.logs, "Could not build the Lightbox fixture");
const assets = new Map(
  await Promise.all(result.outputs.map(async (output) => [basename(output.path), await output.arrayBuffer()] as const)),
);
const pdf = pdfFixture(4, 3);
/** Set FILES_SHOTS to a folder to keep screenshots of the states the tests reach. */
const shots = process.env.FILES_SHOTS;

setDefaultTimeout(30_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const files = { "light-photo": 0, "dark-photo": 1, pdf: 2 } as const;
type Options = { file: keyof typeof files; width: number; v2?: boolean; dark?: boolean; inside?: boolean };

/** Opens the Lightbox at `file`, on a v2 page in Files' blue (`.k2-ui`) or on a v1 page. */
const withLightbox = async ({ file, width, v2 = true, dark = false, inside = false }: Options, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    reducedMotion: "reduce",
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    ...(shots ? { deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await page.route(`${origin}**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "doc.pdf") return route.fulfill({ body: Buffer.from(pdf), contentType: "application/pdf" });
    const asset = assets.get(path);
    if (asset) return route.fulfill({ body: Buffer.from(asset), contentType: path.endsWith(".js") ? "text/javascript" : undefined });
    if (path.endsWith(".woff2") || path.endsWith(".woff")) return route.fulfill({ path: resolve(ui, "dist", path) });
    const theme = dark ? "dark" : "light";
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${icons}</style><style>body{margin:0;padding:2rem}</style></head>` +
        `<body class="k2b-ui${dark ? " k2b-dark" : ""}" data-theme="${theme}"><main id="app"${v2 ? ` class="k2-ui" data-theme="${theme}" style="--k2-app: #1d4ed8${inside ? "; --k2b-focus-offset: -2px; --k2b-focus-on-fill: currentColor" : ""}"` : ""}></main><script type="module" src="/entry.js"></script></body></html>`,
    });
  });
  const errors = pageErrors(page);
  try {
    await page.goto(`${origin}?index=${files[file]}`);
    await page.getByRole("button", { name: "View files" }).click();
    await page.locator("dialog.k2b-lightbox[open]").waitFor();
    if (file === "pdf") await page.locator('.k2b-lightbox [data-pdf-page="0"] img').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    if (shots) await page.screenshot({ path: `${shots}/${v2 ? "after" : "before"}-${file}-${width}-${dark ? "dark" : "light"}.png` });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The Lightbox's pills of controls, read as floating bars: the actions and the zoom (the arrows hold no controls). */
const readPills = (page: Page) =>
  readFloatingBars(page, {
    bars: ".k2b-lightbox .k2b-pill.k2-floatbar",
    controls: ".k2b-button",
    words: ".k2b-toolbar__label, .k2b-lightbox__action-label",
    marks: ".k2b-button:not([data-variant='primary']) > i",
    filled: ".k2b-button[data-variant='primary']",
  });

/** The paging arrows and the glass parts: the arrows' surface and the contrast of their symbol, the glass's blur. */
const readRest = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgb = (color: string, under = "#ffffff") => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = under;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (channels: number[]) => {
      const [r, g, b] = channels.map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (one: number[], two: number[]) => {
      const [a, b] = [luminance(one), luminance(two)].sort((x, y) => y - x);
      return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
    };
    const arrows = [...document.querySelectorAll<HTMLElement>(".k2b-lightbox__edge")].filter(
      (arrow) => getComputedStyle(arrow).visibility === "visible",
    );
    const glass = (selector: string) => {
      const part = document.querySelector<HTMLElement>(selector);
      return part ? getComputedStyle(part).backdropFilter : null;
    };
    return {
      arrows: arrows.map((arrow) => {
        const style = getComputedStyle(arrow);
        const ground = rgb(style.backgroundColor);
        return {
          look: [style.backgroundColor, style.color, style.boxShadow],
          mark: contrast(rgb(getComputedStyle(arrow.querySelector("i")!).color, style.backgroundColor), ground),
        };
      }),
      name: glass(".k2b-lightbox__name"),
      strip: glass(".k2b-lightbox__strip"),
      actions: glass(".k2b-lightbox__actions"),
    };
  });

for (const width of [1440, 390])
  for (const file of ["light-photo", "dark-photo", "pdf"] as const)
    test(`${width} px, ${file}: the actions, the zoom and the arrows wear the floating bars' one look, readable and concentric`, async () => {
      await withLightbox({ file, width }, async (page) => {
        const pills = await readPills(page);
        expect(pills.map((pill) => pill.bar.includes("k2b-lightbox__actions") || pill.bar.includes("k2b-lightbox__tools"))).toEqual(
          pills.map(() => true),
        );
        expect(pills.length).toBe(2);
        for (const pill of pills) {
          expect(pill.look).toEqual(pills[0]!.look);
          expect(pill.words).toBeGreaterThanOrEqual(4.5);
          expect(pill.marks).toBeGreaterThanOrEqual(3);
          // concentric: the same room above and beside the corner control, and the pill's radius is the control's
          // radius, that room and its 1 px edge. A PDF's zoom ends with its page ("Seite 1 von 4"), words and no
          // control, so there the actions show it.
          if (file === "pdf" && pill.bar.includes("k2b-lightbox__tools")) continue;
          // even room on every side where a control stands at the edge (rule of 06.12.)
          for (const side of [pill.bottom, pill.left ?? pill.right]) expect(Math.abs(side - pill.right)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(pill.top - pill.right)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(pill.radius - (pill.cornerRadius + pill.right + 1))).toBeLessThanOrEqual(0.5);
        }
        // the filled "Öffnen" in the actions
        expect(pills.find((pill) => pill.bar.includes("k2b-lightbox__actions"))!.filled).toBeGreaterThanOrEqual(4.5);
        const rest = await readRest(page);
        expect(rest.arrows.length).toBeGreaterThan(0);
        for (const arrow of rest.arrows) {
          expect(arrow.look).toEqual(pills[0]!.look);
          expect(arrow.mark).toBeGreaterThanOrEqual(3);
        }
        // solid, never glass; the name and the film strip stay glass over a picture
        expect(rest.actions).toBe("none");
        if (file !== "pdf") {
          expect(rest.name).toContain("blur");
          expect(rest.strip).toContain("blur");
        }
      });
    });

test("1440 px, dark: the floating controls stand in the primary blue, the filled action inverted, readable", async () => {
  await withLightbox({ file: "dark-photo", width: 1440, dark: true }, async (page) => {
    const pills = await readPills(page);
    expect(pills.length).toBe(2);
    for (const pill of pills) {
      expect(pill.look).toEqual(pills[0]!.look);
      expect(pill.words).toBeGreaterThanOrEqual(4.5);
      expect(pill.marks).toBeGreaterThanOrEqual(3);
    }
    expect(pills.find((pill) => pill.bar.includes("k2b-lightbox__actions"))!.filled).toBeGreaterThanOrEqual(4.5);
    // the surface is the page's primary, and the filled "Öffnen" is inverted: white, with the primary as its words
    const painted = await page.evaluate(() => {
      const actions = document.querySelector<HTMLElement>(".k2b-lightbox__actions")!;
      const filled = actions.querySelector<HTMLElement>(".k2b-button[data-variant='primary']")!;
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--k2-primary)";
      actions.append(probe);
      const primary = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        surface: getComputedStyle(actions).backgroundColor === primary,
        filled: getComputedStyle(filled).backgroundColor,
        words: getComputedStyle(filled).color === primary,
      };
    });
    expect(painted).toEqual({ surface: true, filled: "rgb(255, 255, 255)", words: true });
  });
});

test("1440 px, a v1 page: the floating controls keep their glass", async () => {
  await withLightbox({ file: "light-photo", width: 1440, v2: false }, async (page) => {
    const rest = await readRest(page);
    expect(rest.actions).toContain("blur");
    expect(rest.name).toContain("blur");
  });
});

/** The keyboard's ring on the filled "Öffnen": its colour against the fill and against the bar beside it. */
const openRing = async (page: Page) => {
  // a key first, so the focus that follows shows its ring as the keyboard's would
  await page.keyboard.press("Shift");
  await page.locator(".k2b-lightbox__open").focus();
  await settled(page);
  return page.locator(".k2b-lightbox__open").evaluate((button) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgb = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (channels: number[]) => {
      const [r, g, b] = channels.map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (one: string, two: string) => {
      const [a, b] = [luminance(rgb(one)), luminance(rgb(two))].sort((x, y) => y - x);
      return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
    };
    const style = getComputedStyle(button);
    const bar = getComputedStyle(button.closest(".k2-floatbar")!);
    const offset = Number.parseFloat(style.outlineOffset);
    // a ring inside lies on the fill, one outside on the bar
    return {
      shown: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0,
      contrast: contrast(style.outlineColor, offset < 0 ? style.backgroundColor : bar.backgroundColor),
    };
  });
};

for (const inside of [false, true])
  test(`1440 px${inside ? ", in a container that moves rings inside" : ""}: the keyboard's ring on the filled "Öffnen" reads`, async () => {
    await withLightbox({ file: "light-photo", width: 1440, inside }, async (page) => {
      const ring = await openRing(page);
      expect(ring.shown).toBe(true);
      expect(ring.contrast).toBeGreaterThanOrEqual(3);
    });
  });
