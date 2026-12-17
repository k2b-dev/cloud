import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../test/browser";
import { pdfFixture } from "../../test/pdf-fixture";

// #6121: the v2 Lightbox. A page offers it with its shell; the frame loads when one opens, from the shipped browser
// build with its chunks, as in an app. It draws pictures, video, audio, content and PDFs itself (#6153), a PDF's pages
// from a chunk of their own. A text file draws with the renderers of @k2b/ui the caller passes (`?renderers`) on a page
// with the full stylesheet of @k2b/ui beside v2.css; on a page with v2.css alone, or without them, it shows its icon,
// facts and Download. `LIGHTBOX_SHOTS=<dir>` keeps light pictures of the states at 1440 and 390 px.
const ui = resolve(import.meta.dir, "../..");
const v2Css = readFileSync(resolve(ui, "dist/v2.css"), "utf8");
const fullCss = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const origin = "http://k2-lightbox.test/";
// the icon font, served from the package, so the controls show their icons in the pictures
const icons = readFileSync(resolve(ui, "dist/tabler.css"), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, `url($1${origin}`);
const entry = resolve(import.meta.dir, "lightbox.fixture.ts");
const result = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
    import { createSignal, Show } from "solid-js";
    import { createComponent, render } from "solid-js/web";
    import { Button, Lightbox } from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
    import { lightboxRenderers } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
    const picture = (fill, width, height) => "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='" + width + "' height='" + height + "'><rect width='100%' height='100%' fill='" + fill + "'/><circle cx='50%' cy='50%' r='20%' fill='#fff7'/></svg>");
    const query = new URLSearchParams(location.search);
    window.done = [];
    window.lightboxClosed = 0;
    window.renewed = 0;
    // renderers that cannot load the first time (\`?failRenderers\`), as when the network drops
    let rendererFailures = query.has("failRenderers") ? 1 : 0;
    const renderers = () => rendererFailures-- > 0 ? Promise.reject(new Error("offline")) : lightboxRenderers();
    const later = (value) => new Promise((done) => setTimeout(() => done(value), 0));
    const items = [
      { name: "Garden-north-side.jpg", meta: "JPG · 2.4 MB", src: picture("#a8a29e", 1200, 800), thumbnail: picture("#a8a29e", 64, 64),
        downloadUrl: "/garden.jpg",
        actions: [
          { label: "Rename", icon: "ti ti-pencil", onClick: () => window.done.push("rename") },
          { label: "Copy link", icon: "ti ti-link", onClick: () => window.done.push("link") },
        ] },
      { name: "Quarterly-report-of-the-northern-region-2026.pdf", meta: "PDF · 412 KB", src: "/doc.pdf", downloadUrl: "/doc.pdf",
        open: { onOpen: () => window.done.push("open") } },
      { name: "Meeting-notes.md", meta: "Markdown · 2 KB", file: { path: "Meeting-notes.md", mediaType: "text/markdown" }, downloadUrl: "/notes.md",
        load: () => later({ encoding: "utf8", mediaType: "text/markdown", content: "# Meeting notes\\n\\nThe roof is **done**.\\n\\n- Gutter\\n- Chimney\\n" }) },
      // a short-lived address: it runs out, the Lightbox asks once more, and the second one fails too
      { name: "Site-visit.webm", meta: "Video · 8 MB", src: () => later((query.has("clip") ? "/clip.webm?n=" : "/expired.webm?n=") + window.renewed++), downloadUrl: "/site-visit.webm" },
      { name: "Archive.zip", meta: "ZIP · 12 MB", downloadUrl: "/archive.zip" },
      { name: "Facade.png", meta: "PNG · 1 MB", src: picture("#93c5fd", 800, 600), thumbnail: picture("#93c5fd", 64, 64) },
    ];
    const [index, setIndex] = createSignal(Number(query.get("index") ?? 0));
    const [open, setOpen] = createSignal(false);
    render(() => [
      createComponent(Button, { variant: "secondary", onClick: () => setOpen(true), children: "View files" }),
      createComponent(Show, { get when() { return open(); }, get children() {
        return createComponent(Lightbox, { items, renderers: query.has("renderers") ? renderers : null,
          get index() { return index(); }, onIndexChange: setIndex,
          onClose: () => { window.lightboxClosed++; setOpen(false); } });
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
const assets = new Map(await Promise.all(result.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));
/** The chunk that holds the frame: the shell's import loads it when a Lightbox opens. */
const frameChunk = [...assets].find(([, text]) => text.includes("k2-lightbox-edge"))?.[0];
/** The chunk that holds a PDF's pages: the frame's import loads it when a PDF opens. */
const pdfChunk = [...assets].find(([, text]) => text.includes("k2-lightbox-pdf-stack"))?.[0];
const pdf = pdfFixture(4, 3);
// a short video that plays (`?clip`): each address the item gives (`/clip.webm?n=0`, `?n=1`, …) answers it
const clip = new Uint8Array(readFileSync(resolve(ui, "test/media/landscape-320x180.webm")));
const shots = process.env.LIGHTBOX_SHOTS;

// pdf.js and the dialog take a moment; a flow takes a few seconds
setDefaultTimeout(30_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Options = {
  search?: string;
  width?: number;
  full?: boolean;
  phone?: boolean;
  failFrame?: { count: number };
  failPdf?: { count: number };
  clock?: boolean;
};
const load = async ({ search = "", width = 1440, full = false, phone = false, failFrame, failPdf, clock }: Options = {}): Promise<Page> => {
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    reducedMotion: "reduce",
    colorScheme: "light",
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  // a clock the test can move on, for waits of the Lightbox such as the grace of a renewed video address
  if (clock) await page.clock.install();
  await page.route(`${origin}**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "doc.pdf")
      return failPdf && failPdf.count-- > 0
        ? route.fulfill({ status: 503, body: "" })
        : route.fulfill({ body: Buffer.from(pdf), contentType: "application/pdf" });
    if (path === "expired.webm") return route.fulfill({ status: 403, body: "" });
    if (path === "clip.webm") {
      // the ranges a video asks for, as a real server answers them
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
      const headers = { "accept-ranges": "bytes" };
      if (!range) return route.fulfill({ body: Buffer.from(clip), contentType: "video/webm", headers });
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
      return route.fulfill({
        status: 206,
        body: Buffer.from(clip.slice(start, end + 1)),
        contentType: "video/webm",
        headers: { ...headers, "content-range": `bytes ${start}-${end}/${clip.length}` },
      });
    }
    if (path === frameChunk && failFrame && failFrame.count-- > 0) return route.fulfill({ status: 503, body: "" });
    const asset = assets.get(path);
    if (asset) return route.fulfill({ body: asset, contentType: "text/javascript" });
    if (path.endsWith(".woff2") || path.endsWith(".woff")) return route.fulfill({ path: resolve(ui, "dist", path) });
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `${full ? `<style>${fullCss}</style>` : ""}<style>${v2Css}</style><style>${icons}</style><style>body{margin:0;padding:32px}</style></head>` +
        `<body${full ? ' class="k2b-ui"' : ""}><main id="app" class="k2-ui"></main>` +
        `<p style="max-width:40rem">Behind the veil: a list of files from a site visit.</p><script type="module" src="/entry.js"></script></body></html>`,
    });
  });
  const errors = pageErrors(page);
  await page.goto(`${origin}${search}`);
  await page
    .getByRole("button", { name: "View files" })
    .click()
    .catch((error: unknown) => {
      throw new AggregateError([error, ...errors], "The fixture did not start");
    });
  if (!failFrame) await page.locator("dialog.k2-lightbox[open]").waitFor();
  return page;
};
const name = (page: Page) => page.locator(".k2-lightbox-name b").textContent();
const edge = (page: Page, direction: "previous" | "next") =>
  page.locator(`.k2-lightbox-edge[data-direction="${direction}"]`).evaluate((button) => getComputedStyle(button).visibility);
const shot = async (page: Page, file: string) => {
  if (!shots) return;
  await settled(page);
  await page.screenshot({ path: `${shots}/${file}` });
};
const shown = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((all) => all.filter((element) => element.getClientRects().length > 0).length);

describe("v2 Lightbox", () => {
  test("the frame is a chunk of its own, apart from the page's first script", () => {
    expect(frameChunk).toBeDefined();
    expect(frameChunk).not.toBe("entry.js");
    // a PDF's pages come with the first PDF, not with the frame
    expect(pdfChunk).toBeDefined();
    expect(pdfChunk).not.toBe(frameChunk);
    expect(pdfChunk).not.toBe("entry.js");
  });

  for (const width of [1440, 390])
    test(`${width}: a picture opens with its name, commands, zoom and film strip; the arrows and the strip step`, async () => {
      const phone = width < 1024;
      const page = await load({ width, phone });
      try {
        await page.locator(".k2-lightbox-image").waitFor();
        expect(await name(page)).toBe("Garden-north-side.jpg");
        expect(await page.locator(".k2-lightbox-percent").textContent()).toBe("100 %");
        expect(await page.locator(".k2-lightbox-thumb").count()).toBe(6);
        expect(await page.locator('.k2-lightbox-thumb[aria-current="true"]').getAttribute("aria-label")).toBe(
          "Garden-north-side.jpg, current",
        );
        // the item's own commands: with their words on a wide screen, behind "…" on the phone
        expect(await shown(page, '.k2-lightbox-actions .k2-btn:has-text("Rename")')).toBe(phone ? 0 : 1);
        expect(await shown(page, ".k2-lightbox-narrow .k2-btn")).toBe(phone ? 1 : 0);
        expect(await shown(page, ".k2-lightbox-edge")).toBe(phone ? 0 : 2);
        if (!phone) {
          expect(await edge(page, "previous")).toBe("hidden");
          expect(await edge(page, "next")).toBe("visible");
        }
        // the dialog has the whole screen, and nothing scrolls sideways
        const box = (await page.locator("dialog.k2-lightbox").boundingBox())!;
        expect([box.width, box.height]).toEqual([width, phone ? 844 : 900]);
        await shot(page, `lightbox-open-light-${width}.png`);

        await page.getByRole("button", { name: "Zoom in" }).click();
        expect(await page.locator(".k2-lightbox-percent").textContent()).toBe("125 %");
        await page.keyboard.press("0");
        expect(await page.locator(".k2-lightbox-percent").textContent()).toBe("100 %");

        await page.keyboard.press("ArrowRight");
        await settled(page);
        expect(await name(page)).toBe("Quarterly-report-of-the-northern-region-2026.pdf");
        await page.locator(".k2-lightbox-thumb").nth(5).click();
        await settled(page);
        expect(await name(page)).toBe("Facade.png");
        if (!phone) expect(await edge(page, "next")).toBe("hidden");
        await page.locator(".k2-lightbox-image").waitFor();
        await shot(page, `lightbox-paging-light-${width}.png`);
      } finally {
        await page.context().close();
      }
    });

  for (const width of [1440, 390])
    test(`${width}: the item's commands do their deed, with their words or from the "…" menu`, async () => {
      const phone = width < 1024;
      const page = await load({ width, phone });
      try {
        await page.locator(".k2-lightbox-image").waitFor();
        if (phone) {
          await page.locator(".k2-lightbox-narrow .k2-btn").click();
          await page.getByRole("menuitem", { name: "Copy link" }).waitFor();
          await shot(page, `lightbox-menu-light-${width}.png`);
          await page.getByRole("menuitem", { name: "Copy link" }).click();
        } else {
          await shot(page, `lightbox-menu-light-${width}.png`);
          await page.locator(".k2-lightbox-actions .k2-btn", { hasText: "Copy link" }).click();
        }
        await settled(page);
        expect(await page.evaluate(() => (window as unknown as { done: string[] }).done)).toEqual(["link"]);
        // the menu's own keys never step the Lightbox; the Lightbox is still open on its first file
        expect(await name(page)).toBe("Garden-north-side.jpg");
        expect(await page.locator("dialog.k2-lightbox[open]").count()).toBe(1);
      } finally {
        await page.context().close();
      }
    });

  for (const width of [1440, 390])
    test(`${width}: on a page with v2.css alone a PDF draws its pages below the head, with its text, and zooms`, async () => {
      const page = await load({ width, phone: width < 1024, search: "?index=1" });
      try {
        const first = page.locator('.k2-lightbox-pdf-page[data-pdf-page="0"]');
        await first.locator("img").waitFor();
        expect(await page.locator(".k2-lightbox-page").textContent()).toBe("Page 1 / 4");
        const head = (await page.locator(".k2-lightbox-head").boundingBox())!;
        const box = (await first.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(head.y + head.height);
        // the fitted page fills the stage's width up to its own size, and never scrolls sideways
        const stage = (await page.locator(".k2-lightbox-pdf").boundingBox())!;
        expect(box.width).toBeLessThanOrEqual(stage.width - 24);
        expect(await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollWidth <= area.clientWidth)).toBe(true);
        // the page's text lies over its image, so it can be selected and found
        await page.waitForFunction(() => document.querySelector(".k2-lightbox-pdf-text")?.textContent?.includes("Line 1 of page 1"));
        // Open stays neutral in the head: nothing on the stage is a main deed
        expect(await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open" }).count()).toBe(1);
        expect(await page.locator('.k2-lightbox [data-variant="primary"]').count()).toBe(0);
        expect(await page.locator(".k2b-pdf-viewer").count()).toBe(0);
        await shot(page, `lightbox-pdf-light-${width}.png`);
        // the Lightbox's zoom makes the pages wider
        await page.getByRole("button", { name: "Zoom in" }).click();
        await page.waitForFunction(
          (before) => (document.querySelector('[data-pdf-page="0"]')?.getBoundingClientRect().width ?? 0) > before,
          box.width,
        );
        await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open" }).click();
        expect(await page.evaluate(() => (window as unknown as { done: string[] }).done)).toEqual(["open"]);
      } finally {
        await page.context().close();
      }
    });

  for (const width of [1440, 390])
    test(`${width}: on a page with v2.css alone a text file shows its icon, facts and Download`, async () => {
      const page = await load({ width, phone: width < 1024, search: "?index=2&renderers" });
      try {
        const notice = page.locator(".k2-lightbox-notice");
        await notice.waitFor();
        expect(await name(page)).toBe("Meeting-notes.md");
        expect(await notice.locator("b").textContent()).toBe("There is no preview for this file");
        // the facts stand in the head; the notice says what to do
        expect(await notice.textContent()).toContain("Download it and open it with a suitable program.");
        expect(await notice.textContent()).not.toContain("Markdown · 2 KB");
        expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/notes.md");
        // one main deed: Download in the notice
        expect(await page.locator('.k2-lightbox [data-variant="primary"]').count()).toBe(1);
        await shot(page, `lightbox-text-fallback-light-${width}.png`);
      } finally {
        await page.context().close();
      }
    });

  test("with the full stylesheet of @k2b/ui a PDF draws its pages and a Markdown file its text, its heading lifted into the head", async () => {
    const page = await load({ full: true, search: "?index=1&renderers" });
    try {
      await page.locator('.k2-lightbox [data-pdf-page="0"]').waitFor();
      await page.locator(".k2-lightbox-page").waitFor();
      expect(await page.locator(".k2-lightbox-page").textContent()).toBe("Page 1 / 4");
      // the first page starts below the head
      const head = (await page.locator(".k2-lightbox-head").boundingBox())!;
      const first = (await page.locator('.k2-lightbox [data-pdf-page="0"]').boundingBox())!;
      expect(first.y).toBeGreaterThanOrEqual(head.y + head.height);
      await shot(page, "lightbox-pdf-full-light-1440.png");
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => document.querySelector(".k2-lightbox-name b")?.textContent === "Meeting notes");
      expect(await name(page)).toBe("Meeting notes");
      expect(await page.locator(".k2-lightbox-name span").textContent()).toBe("Meeting-notes.md · Markdown · 2 KB");
    } finally {
      await page.context().close();
    }
  });

  for (const width of [1440, 390]) {
    test(`${width}: a PDF that cannot load says so with Try again and Download, hides zoom meanwhile, and Try again draws its pages`, async () => {
      const page = await load({ width, phone: width < 1024, search: "?index=1", failPdf: { count: 1 } });
      try {
        const notice = page.locator('.k2-lightbox-notice[role="alert"]');
        const bar = page.locator(".k2-lightbox-bar");
        await notice.waitFor();
        expect(await notice.textContent()).toContain("The preview could not be loaded");
        expect(await notice.textContent()).not.toContain("You can still download");
        expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/doc.pdf");
        // a file that failed has nothing to zoom: the pill steps aside, keeps its place, and + does nothing
        expect(await bar.evaluate((element) => getComputedStyle(element).visibility)).toBe("hidden");
        const strip = (await page.locator(".k2-lightbox-strip").boundingBox())!;
        await page.keyboard.press("+");
        await shot(page, `lightbox-pdf-failed-light-${width}.png`);
        await notice.getByRole("button", { name: "Try again" }).click();
        await page.locator('.k2-lightbox-pdf-page[data-pdf-page="0"] img').waitFor();
        expect(await notice.count()).toBe(0);
        expect(await page.locator(".k2-lightbox-page").textContent()).toBe("Page 1 / 4");
        expect(await bar.evaluate((element) => getComputedStyle(element).visibility)).toBe("visible");
        expect(await page.locator(".k2-lightbox-percent").textContent()).toBe("100 %");
        expect(await page.locator(".k2-lightbox-strip").boundingBox()).toEqual(strip);
      } finally {
        await page.context().close();
      }
    });

    test(`${width}: with the full stylesheet of @k2b/ui a Markdown file shows its text in the text view of @k2b/ui`, async () => {
      const page = await load({ width, phone: width < 1024, full: true, search: "?index=2&renderers" });
      try {
        await page.waitForFunction(() => document.querySelector(".k2-lightbox-text")?.textContent?.includes("The roof is done."));
        expect(await name(page)).toBe("Meeting notes");
        await shot(page, `lightbox-text-light-${width}.png`);
      } finally {
        await page.context().close();
      }
    });
  }

  test("renderers that cannot load say so with Try again, which loads them anew and draws the file", async () => {
    const page = await load({ full: true, search: "?index=2&renderers&failRenderers" });
    try {
      const notice = page.locator('.k2-lightbox-notice[role="alert"]');
      await notice.waitFor();
      expect(await notice.textContent()).toContain("could not be loaded");
      await notice.getByRole("button", { name: "Try again" }).click();
      await page.waitForFunction(() => document.querySelector(".k2-lightbox-name b")?.textContent === "Meeting notes");
      expect(await page.locator(".k2-lightbox-text").textContent()).toContain("The roof is done.");
      expect(await notice.count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  test("a video whose short-lived address runs out asks once more, then offers Try again and Download", async () => {
    const page = await load({ search: "?index=3" });
    try {
      const notice = page.locator('.k2-lightbox-notice[role="alert"]');
      await notice.waitFor();
      expect(await page.evaluate(() => (window as unknown as { renewed: number }).renewed)).toBe(2);
      expect(await notice.getByRole("button", { name: "Try again" }).count()).toBe(1);
      expect(await notice.getByRole("link", { name: "Download" }).count()).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("Escape closes, and the focus returns to the opener", async () => {
    const page = await load();
    try {
      await page.locator(".k2-lightbox-image").waitFor();
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await page.locator("dialog.k2-lightbox").count()).toBe(0);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("View files");
      expect(await page.evaluate(() => (window as unknown as { lightboxClosed: number }).lightboxClosed)).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("a frame that cannot load says so with Retry, which opens the Lightbox", async () => {
    const page = await load({ failFrame: { count: 1 } });
    try {
      const failed = page.locator("dialog.k2-lightbox-failed[open]");
      await failed.waitFor();
      expect(await failed.textContent()).toContain("The preview could not be opened.");
      await failed.getByRole("button", { name: "Retry" }).click();
      await page.locator("dialog.k2-lightbox[open]").waitFor();
      expect(await name(page)).toBe("Garden-north-side.jpg");
      expect(await page.locator("dialog.k2-lightbox-failed").count()).toBe(0);
      // the notice gave the focus back before the frame took it, so closing returns it to the opener
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("View files");
    } finally {
      await page.context().close();
    }
  });

  test("a frame that cannot load closes with Close, and the focus returns to the opener", async () => {
    const page = await load({ failFrame: { count: 1 } });
    try {
      const failed = page.locator("dialog.k2-lightbox-failed[open]");
      await failed.waitFor();
      // one name for the notice: its text, said once
      expect(await failed.getAttribute("aria-label")).toBeNull();
      await failed.getByRole("button", { name: "Close" }).click();
      await settled(page);
      expect(await page.locator("dialog.k2-lightbox-failed").count()).toBe(0);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("View files");
      expect(await page.evaluate(() => (window as unknown as { lightboxClosed: number }).lightboxClosed)).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("the film strip is one stop for Tab; the arrows, Home and End move along it, and Enter shows the file", async () => {
    const page = await load();
    try {
      await page.locator(".k2-lightbox-image").waitFor();
      const thumbs = page.locator(".k2-lightbox-thumb");
      expect(await page.locator("nav.k2-lightbox-strip").getAttribute("aria-label")).toBe("Files");
      expect(await page.locator('.k2-lightbox-thumb[tabindex="0"]').count()).toBe(1);
      expect(await thumbs.first().getAttribute("aria-label")).toBe("Garden-north-side.jpg, current");
      await thumbs.first().focus();
      await page.keyboard.press("ArrowRight");
      // the focus moves; the shown file stays until Enter
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
        "Quarterly-report-of-the-northern-region-2026.pdf",
      );
      expect(await name(page)).toBe("Garden-north-side.jpg");
      await page.keyboard.press("End");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Facade.png");
      await page.keyboard.press("Home");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Garden-north-side.jpg, current");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".k2-lightbox-name b")?.textContent === "Facade.png");
      expect(await page.locator('.k2-lightbox-thumb[tabindex="0"]').getAttribute("aria-label")).toBe("Facade.png, current");
    } finally {
      await page.context().close();
    }
  });

  // Seek to a known playback position. In WebKit a playing or timeupdate callback can arrive only once
  // this short clip has ended. Dispatch the expiry in the same turn as play, then verify actual playback
  // at the renewed URL before continuing.
  const expireAt = (page: Page, at: number) =>
    page.locator("video.k2-lightbox-video").evaluate(async (element, seconds) => {
      const video = element as HTMLVideoElement;
      video.muted = true;
      video.pause();
      const sought = new Promise<void>((resolve) => video.addEventListener("seeked", () => resolve(), { once: true }));
      video.currentTime = seconds;
      await sought;
      void video.play().catch((error) => {
        if (error.name !== "AbortError") throw error;
      });
      const expired = video.currentTime;
      if (video.paused || video.ended || Math.abs(expired - seconds) > 0.1)
        throw new Error("Cannot expire clip at " + seconds + ", at " + expired);
      video.dispatchEvent(new Event("error"));
      return expired;
    }, at);
  /** The video shows address `n` at `time` or later, with a picture. */
  const shownFrom = (page: Page, n: number, time: number) =>
    page.waitForFunction(
      ([address, from]) => {
        const video = document.querySelector<HTMLVideoElement>("video.k2-lightbox-video");
        return Boolean(video?.currentSrc.endsWith(address) && !video.seeking && video.readyState >= 2 && video.currentTime >= from - 0.05);
      },
      [`?n=${n}`, time] as const,
    );

  test("a video address that runs out twice is renewed twice, and the video plays on where it stopped", async () => {
    const page = await load({ search: "?index=3&clip", clock: true });
    try {
      await page.locator("video.k2-lightbox-video").waitFor();
      await shownFrom(page, 0, 0);
      const first = await expireAt(page, 0.4);
      await shownFrom(page, 1, first);
      await page.waitForFunction((time) => {
        const video = document.querySelector<HTMLVideoElement>("video.k2-lightbox-video");
        return video && !video.paused && video.currentTime > time;
      }, first);
      // the renewed address held for longer than the grace: the next expiry is one again, not a broken video
      await page.clock.fastForward(11_000);
      const second = await expireAt(page, 0.8);
      await shownFrom(page, 2, second);
      await page.waitForFunction(() => !document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.paused);
      expect(await page.evaluate(() => (window as unknown as { renewed: number }).renewed)).toBe(3);
      expect(await page.locator('.k2-lightbox-notice[role="alert"]').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  test("the focused video takes the keys of the player in every engine: k, Space, the arrows and m", async () => {
    const page = await load({ search: "?index=3&clip" });
    try {
      const video = page.locator("video.k2-lightbox-video");
      await video.waitFor();
      await shownFrom(page, 0, 0);
      await video.evaluate((element) => {
        (element as HTMLVideoElement).muted = true;
      });
      await video.focus();
      const state = () =>
        video.evaluate((element) => {
          const shown = element as HTMLVideoElement;
          return { paused: shown.paused, muted: shown.muted, time: shown.currentTime };
        });
      await page.keyboard.press("k");
      await page.waitForFunction(() => !document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.paused);
      await page.keyboard.press(" ");
      await page.waitForFunction(() => document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.paused);
      const before = (await state()).time;
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        (from) => (document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.currentTime ?? 0) > from,
        before,
      );
      await page.keyboard.press("m");
      expect((await state()).muted).toBe(false);
      // the keys stay with the video: the Lightbox neither stepped nor closed
      expect(await name(page)).toBe("Site-visit.webm");
    } finally {
      await page.context().close();
    }
  });

  test("a phone: a swipe steps and a pull down closes", async () => {
    const page = await load({ width: 390, phone: true });
    try {
      await page.locator(".k2-lightbox-image").waitFor();
      // Chromium takes a real touch through the driver; WebKit on Linux has no touch input, so there the same sequence
      // arrives as touch events carrying their points, which is all the Lightbox reads.
      const swipe = async (from: [number, number], to: [number, number]) => {
        if (browserName === "chromium") {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1] }] });
          for (let step = 1; step <= 5; step++)
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              touchPoints: [{ x: from[0] + ((to[0] - from[0]) * step) / 5, y: from[1] + ((to[1] - from[1]) * step) / 5 }],
            });
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          return;
        }
        await page.evaluate(
          ([from, to]) => {
            const stage = document.elementFromPoint(from[0], from[1]) ?? document.querySelector(".k2-lightbox-stage")!;
            const send = (type: string, touches: [number, number][], changed: [number, number]) => {
              const event = new Event(type, { bubbles: true });
              const point = ([clientX, clientY]: [number, number]) => ({ identifier: 1, target: stage, clientX, clientY });
              Object.defineProperties(event, { touches: { value: touches.map(point) }, changedTouches: { value: [point(changed)] } });
              stage.dispatchEvent(event);
            };
            send("touchstart", [from], from);
            send("touchmove", [to], to);
            send("touchend", [], to);
          },
          [from, to] as const,
        );
      };
      await swipe([320, 400], [80, 410]);
      await settled(page);
      expect(await name(page)).toBe("Quarterly-report-of-the-northern-region-2026.pdf");
      await swipe([200, 300], [205, 600]);
      await settled(page);
      expect(await page.locator("dialog.k2-lightbox").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });
});
