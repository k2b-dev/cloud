import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { files } from "@k2b/stdlib/browser";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../test/browser";
import { pdfFixture, scanFixture } from "../../test/pdf-fixture";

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
    import { Button, Lightbox, Workspace, Pane } from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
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
    if(query.has("many"))for(let n=7;n<=100;n++)items.push({name:"Photo-"+n+".png",src:picture("#abc",200,200)});
    if(query.has("csv"))items.splice(0,items.length,{name:"Order.csv",load:async()=>({encoding:"utf8",mediaType:"text/csv",content:"Name;Units\\n"+Array.from({length:2000},(_,i)=>'\\x22Box; '+i+'\\x22;10').join("\\n")})});
    if(query.has("wide"))items.splice(0,items.length,{name:"Wide.csv",load:async()=>({encoding:"utf8",mediaType:"text/csv",content:Array.from({length:500},(_,i)=>'Column '+i).join(",")})});
    if(query.has("xlsx"))items.splice(0,items.length,{name:"Cost.xlsx",src:"/workbook.xlsx",load:async()=>{throw new Error("Never read a workbook as text")}});
    if(query.has("large"))items.splice(0,items.length,{name:"Large.csv",src:"/large.csv",downloadUrl:"/original.csv"});
    if(query.has("legacy"))items.splice(0,items.length,{name:"Items.csv",src:"/items.csv"});
    if (query.has("embedded")) items.splice(0, items.length, items[1]);
    if (query.has("converted")) items.splice(0, items.length, {
      name: "Minutes.docx", downloadUrl: "/original.docx",
      open: { onOpen: () => window.done.push("open") },
      preview: async (signal) => {
        if (query.has("refuse")) throw new Error("Cannot convert");
        return (await fetch("/doc.pdf", { signal })).blob();
      },
    });
    if (query.has("renew")) items.splice(0, items.length, {
      name: "Drawing.png", downloadUrl: "/original.png",
      src: async () => window.renewed++ === 0 ? "/missing.png" : picture("#93c5fd", 400, 300),
    });
    if (query.has("gallery")) items.splice(0, items.length, ...["Front","Side","Back"].map(name=>({
      name: name+".jpg", src: picture("#a8a29e",1200,800), thumbnail: picture("#a8a29e",64,64)
    })));
    const [index, setIndex] = createSignal(Number(query.get("index") ?? 0));
    const [entries, setEntries] = createSignal(items);
    window.showFile = setIndex;
    window.keepFirst = () => setEntries(items.slice(0, 1));
    const mode = query.has("embedded") ? { embedded: true } : {
      get index() { return index(); }, onIndexChange: setIndex,
      onClose: () => { window.lightboxClosed++; setOpen(false); }
    };
    const [open, setOpen] = createSignal(false);
    const preview = () => [
      createComponent(Button, { variant: "secondary", onClick: () => setOpen(true), children: "View files" }),
      createComponent(Show, { get when() { return open(); }, get children() {
        return createComponent(Lightbox, {
          get items() { return entries(); },
          get index() { return mode.index; }, onIndexChange: mode.onIndexChange,
          embedded: mode.embedded, onClose: mode.onClose,
          renderers: query.has("renderers") ? renderers : null,
        });
      } }),
    ];
    render(() => query.has("gallery") ? createComponent(Workspace, {touch:true,
      get children(){return createComponent(Pane,{get children(){return preview()}})}
    }) : preview(), document.getElementById("app"));
  `,
  },
  target: "browser",
  conditions: ["browser", "development"],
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
const workbook = await files.createZip(
  [
    {
      filename: "xl/workbook.xml",
      source:
        '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Oak" sheetId="1" r:id="rId1"/><sheet name="Pine" sheetId="2" r:id="rId2"/></sheets></workbook>',
    },
    {
      filename: "xl/_rels/workbook.xml.rels",
      source:
        "<Relationships>" +
        [1, 2]
          .map(
            (n) =>
              `<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`,
          )
          .join("") +
        "</Relationships>",
    },
    ...[1, 2].map((n) => ({
      filename: `xl/worksheets/sheet${n}.xml`,
      source: `<worksheet><sheetData><row r="1"><c r="A1"><v>${n * 14}</v></c></row></sheetData></worksheet>`,
    })),
  ],
  { compressionLevel: 0 },
);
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
  scan?: { name: string; requests: string[]; failDecoder?: boolean };
  clock?: boolean;
};
const load = async ({
  search = "",
  width = 1440,
  full = false,
  phone = false,
  failFrame,
  failPdf,
  scan,
  clock,
}: Options = {}): Promise<Page> => {
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    reducedMotion: "reduce",
    colorScheme: "light",
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  if (scan) {
    context.on("request", (request) => scan.requests.push(request.url()));
    await context.route(
      (url) => /^https?:$/.test(url.protocol) && url.origin !== new URL(origin).origin,
      (route) => route.abort(),
    );
  }
  page.setDefaultTimeout(12_000);
  // a clock the test can move on, for waits of the Lightbox such as the grace of a renewed video address
  if (clock) await page.clock.install();
  await page.route(`${origin}**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "missing.png") return route.fulfill({ status: 403, body: "" });
    if (path === "workbook.xlsx") return route.fulfill({ body: Buffer.from(workbook) });
    if (path === "large.csv") return route.fulfill({ body: Buffer.alloc(2 * 1024 * 1024 + 1, 65) });
    if (path === "items.csv") return route.fulfill({ body: Buffer.from("Name;Count\nMöbel;14", "latin1") });
    if (path === "doc.pdf")
      return failPdf && failPdf.count-- > 0
        ? route.fulfill({ status: 503, body: "" })
        : route.fulfill({ body: scan ? scanFixture(scan.name) : Buffer.from(pdf), contentType: "application/pdf" });
    if (scan?.failDecoder && path.startsWith("pdf-viewer-openjpeg")) {
      scan.failDecoder = false;
      return route.fulfill({ status: 503, body: "" });
    }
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
        `<body${full ? ' class="k2b-ui"' : ""}><main id="app" class="k2-ui" style="height:600px"></main>` +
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

// A loaded image can be an entirely white page. Count the seven distinct dark bands in the actual page bitmap.
const scanBars = (page: Page) =>
  page.locator('[data-pdf-page="0"] img').evaluate(async (image) => {
    if (!(image instanceof HTMLImageElement)) throw new Error("Missing scan");
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 595;
    canvas.height = 842;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let rows = 0;
    let inside = false;
    for (let y = 0; y < canvas.height; y++) {
      let dark = 0;
      for (let x = 0; x < canvas.width; x++) {
        const offset = (y * canvas.width + x) * 4;
        if (pixels[offset]! < 100 && pixels[offset + 3]! > 200) dark++;
      }
      if (dark > 40 && !inside) rows++;
      inside = dark > 40;
    }
    return rows;
  });

describe("v2 Lightbox", () => {
  for (const [name, codec] of [
    ["DCTDecode-850", null],
    ["FlateDecode-850", null],
    ["JPXDecode-850", "openjpeg"],
    ["CCITTFaxDecode-425", "jbig2"],
    ["DCTDecode-4960", null],
    ["FlateDecode-4960", null],
  ] as const)
    test(`the embedded PDF draws the seven bars of ${name} with only the required local decoder`, async () => {
      const requests: string[] = [];
      const page = await load({ search: "?embedded", scan: { name, requests } });
      try {
        expect(await scanBars(page)).toBe(7);
        const decoders = requests.filter((url) => /pdf-viewer-(openjpeg|jbig2)/.test(url));
        expect(decoders).toEqual(codec ? [expect.stringContaining(`${origin}pdf-viewer-${codec}`)] : []);
        expect(requests.filter((url) => /^https?:/.test(url) && !url.startsWith(origin))).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

  test("a missing decoder reports a failed preview and retry redraws the scan", async () => {
    const page = await load({ search: "?embedded", scan: { name: "JPXDecode-850", requests: [], failDecoder: true } });
    try {
      await page.getByRole("alert").getByRole("button", { name: "Try again" }).click();
      expect(await scanBars(page)).toBe(7);
    } finally {
      await page.context().close();
    }
  });

  test("an oversized scan on a later page offers the original PDF on a phone", async () => {
    const page = await load({ width: 390, phone: true, search: "?index=1", scan: { name: "blank-then-oversized", requests: [] } });
    try {
      const notice = page.getByRole("alert");
      await notice.getByText("This PDF is too large to preview here.").waitFor();
      expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/doc.pdf");
      expect(await notice.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.evaluate(() => {
        window.open = (url, target, features) => {
          Object.assign(document.body.dataset, { openedPdf: String(url), target, features });
          return null;
        };
      });
      await notice.getByRole("button", { name: "Open in new tab" }).click();
      const original = await page.evaluate(async () => {
        const { openedPdf, target, features } = document.body.dataset;
        if (!openedPdf?.startsWith("blob:")) throw new Error("Missing local document");
        const blob = await (await fetch(openedPdf)).blob();
        return { target, features, type: blob.type, bytes: blob.size };
      });
      expect(original).toEqual({
        target: "_blank",
        features: "noopener",
        type: "application/pdf",
        bytes: scanFixture("blank-then-oversized").length,
      });
      await page.keyboard.press("Escape");
      await notice.waitFor({ state: "detached" });
      expect(
        await page.evaluate(() =>
          fetch(document.body.dataset.openedPdf!).then(
            () => false,
            () => true,
          ),
        ),
      ).toBe(true);
    } finally {
      await page.context().close();
    }
  });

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
        expect(await page.locator(".k2-lightbox-thumb").count()).toBe(phone ? 5 : 6);
        expect(await page.locator('.k2-lightbox-thumb[aria-current="true"]').getAttribute("aria-label")).toBe(
          "Garden-north-side.jpg, current",
        );
        // the item's own commands: with their words on a wide screen, behind "…" on the phone
        expect(await shown(page, '.k2-lightbox-actions .k2-btn:has-text("Rename")')).toBe(phone ? 0 : 1);
        expect(await shown(page, ".k2-lightbox-narrow .k2-btn")).toBe(phone ? 1 : 0);
        expect(await shown(page, ".k2-lightbox-edge")).toBe(2);
        if (!phone) {
          expect(await edge(page, "previous")).toBe("visible");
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
        await page.locator('.k2-lightbox-thumb[data-k2-tip="Facade.png"]').click();
        await settled(page);
        expect(await name(page)).toBe("Facade.png");
        if (!phone) expect(await edge(page, "next")).toBe("visible");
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
        expect(await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open", exact: true }).count()).toBe(1);
        expect(await page.locator('.k2-lightbox [data-variant="primary"]').count()).toBe(0);
        expect(await page.locator(".k2b-pdf-viewer").count()).toBe(0);
        await shot(page, `lightbox-pdf-light-${width}.png`);
        // the Lightbox's zoom makes the pages wider
        await page.getByRole("button", { name: "Zoom in" }).click();
        await page.waitForFunction(
          (before) => (document.querySelector('[data-pdf-page="0"]')?.getBoundingClientRect().width ?? 0) > before,
          box.width,
        );
        await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open", exact: true }).click();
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
        expect(await page.locator(".k2-lightbox-percent").textContent()).toBe(width === 390 ? "33 %" : "100 %");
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

  test("the stylesheet can be scoped to a local container around the viewer", async () => {
    const page = await load({ full: true, search: "?index=2&renderers" });
    try {
      const warnings: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "warning" && message.text().includes("shows no preview")) warnings.push(message.text());
      });
      const close = async () => {
        await page.keyboard.press("Escape");
        await page.locator("dialog.k2-lightbox").waitFor({ state: "detached" });
      };
      const open = page.getByRole("button", { name: "View files" });
      await page.locator(".k2-lightbox-text").waitFor();
      await close();
      await page.evaluate(() => {
        document.body.classList.remove("k2b-ui");
        document.getElementById("app")!.classList.add("k2b-ui");
      });
      await open.click();
      await page.waitForFunction(() => document.querySelector(".k2-lightbox-text")?.textContent?.includes("The roof is done."));
      expect(warnings).toEqual([]);

      await close();
      await page.evaluate(() => document.getElementById("app")!.classList.remove("k2b-ui"));
      await open.click();
      await page.locator(".k2-lightbox-notice").waitFor();
      expect(warnings).toEqual([expect.stringContaining("needs the stylesheet of @k2b/ui")]);
    } finally {
      await page.context().close();
    }
  });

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

test("the caller can change the index and remove files while the viewer is open", async () => {
  const page = await load({ search: "?index=5", full: true });
  try {
    await page.locator(".k2-lightbox-image").waitFor();
    const select = (index: number) => page.evaluate((n) => Reflect.get(window, "showFile")(n), index);
    await select(99);
    expect(await name(page)).toBe("Facade.png");
    await select(-5);
    expect(await name(page)).toBe("Garden-north-side.jpg");
    await page.getByRole("button", { name: "Previous file" }).click();
    expect(await name(page)).toBe("Facade.png");
    expect(await page.getByRole("button", { name: "Rename", exact: true }).count()).toBe(0);
    await page.evaluate(() => Reflect.get(window, "keepFirst")());
    expect(await name(page)).toBe("Garden-north-side.jpg");
    expect(await page.locator(".k2-lightbox-strip").count()).toBe(0);
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    expect(await page.evaluate(() => Reflect.get(window, "done"))).toEqual(["rename"]);
  } finally {
    await page.context().close();
  }
});

test("a converted document draws its PDF and a failed conversion keeps Open and Download", async () => {
  const page = await load({ search: "?converted" });
  try {
    await page.locator('[data-pdf-page="0"] img').waitFor();
    expect(await name(page)).toBe("Minutes.docx");
    await page.goto(`${origin}?converted&refuse`);
    await page.getByRole("button", { name: "View files" }).click();
    const notice = page.getByRole("alert");
    await notice.getByText("Preview not possible").waitFor();
    expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/original.docx");
    await notice.getByRole("button", { name: "Open" }).click();
    expect(await page.evaluate(() => Reflect.get(window, "done"))).toEqual(["open"]);
  } finally {
    await page.context().close();
  }
});

test("a new attempt resolves the picture address again and a press beside it closes it", async () => {
  const page = await load({ search: "?renew" });
  try {
    await page.getByRole("button", { name: "Try again" }).click();
    await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-image').waitFor();
    expect(await page.evaluate(() => Reflect.get(window, "renewed"))).toBe(2);
    await page.locator(".k2-lightbox-stage").click({ position: { x: 8, y: 120 } });
    await page.locator("dialog.k2-lightbox").waitFor({ state: "detached" });
    expect(await page.evaluate(() => Reflect.get(window, "lightboxClosed"))).toBe(1);
  } finally {
    await page.context().close();
  }
});

test("a hundred files wrap around and keep only the neighbours on the strip", async () => {
  const page = await load({ search: "?many&index=99" });
  try {
    for (const [width, count] of [
      [1440, 9],
      [800, 7],
      [390, 5],
      [320, 3],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction((count) => document.querySelectorAll(".k2-lightbox-thumb").length === count, count);
      expect(await page.locator(".k2-lightbox-strip").evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    }
    await page.keyboard.press("ArrowRight");
    expect(await name(page)).toBe("Garden-north-side.jpg");
    await page.keyboard.press("ArrowLeft");
    expect(await name(page)).toBe("Photo-100.png");
  } finally {
    await page.context().close();
  }
});

test("embedded page keeps its document while expanding, rotating, jumping, searching and shrinking", async () => {
  const page = await load({ search: "?embedded" });
  try {
    const sheet = page.locator('[data-pdf-page="0"]');
    await sheet.locator("img").waitFor();
    expect(await page.locator(".k2-lightbox-pages,.k2-lightbox-strip").count()).toBe(0);
    const original = await sheet.elementHandle();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Full screen").click();
    await button("Page thumbnails").click();
    await page.locator('.k2-lightbox-pages [data-page="2"]').click();
    expect(await page.locator(".k2-lightbox-jump").inputValue()).toBe("3");
    await page.keyboard.press("Home");
    await button("Rotate clockwise").click();
    await button("Fit width").click();
    await settled(page);
    const wide = await sheet.boundingBox();
    expect(wide!.width).toBeGreaterThan(wide!.height);
    await page.setViewportSize({ width: 700, height: 740 });
    await settled(page);
    expect((await sheet.boundingBox())!.width).toBe(wide!.width);
    await page.keyboard.press("Control+f");
    await page.getByRole("searchbox").fill("Line 2 of page 4");
    await page.waitForFunction(() => getSelection()?.toString() === "Line 2 of page 4");
    await page.keyboard.press("Escape");
    await button("Restore size").click();
    expect(await original?.evaluate((e) => e.isConnected)).toBe(true);
    expect(await page.locator("dialog:modal").count()).toBe(0);
  } finally {
    await page.context().close();
  }
});

test("CSV detects quoted fields, windows rows and remembers the chosen delimiter", async () => {
  const page = await load({ search: "?csv" });
  try {
    const grid = page.locator(".k2-lightbox-grid");
    await grid.getByText("Box; 0", { exact: true }).waitFor();
    const count = await grid.locator("[data-virtual-index]").count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(2000);
    await page.getByRole("button", { name: /Delimiter/ }).click();
    await page.getByText("Tab", { exact: true }).last().click();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cloud.csv.v1") ?? "null")?.separator)).toBe("\t");
  } finally {
    await page.context().close();
  }
});

test("the first visible PDF page draws before print and thumbnails, and the print shortcut prints only the original pages", async () => {
  const page = await load();
  try {
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        document.documentElement.dataset.firstDraw = String(this.width);
        HTMLCanvasElement.prototype.toBlob = original;
        original.apply(this, args);
      };
      window.print = () => window.dispatchEvent(new Event("beforeprint"));
    });
    await page.keyboard.press("ArrowRight");
    const first = page.locator('[data-pdf-page="0"] img');
    expect(
      await first.evaluate(async (image) => {
        if (!(image instanceof HTMLImageElement)) throw new Error("Missing PDF page");
        await image.decode();
        return image.naturalWidth === Number(document.documentElement.dataset.firstDraw);
      }),
    ).toBe(true);
    await page.keyboard.press("Control+p");
    await page.locator(".k2-lightbox-paper img").last().waitFor({ state: "attached" });
    expect(await page.locator(".k2-lightbox-paper img").count()).toBe(4);
    await page.emulateMedia({ media: "print" });
    await page.locator("body > main").waitFor({ state: "hidden" });
    if (browserName === "chromium") {
      const document = await page.pdf({ preferCSSPageSize: true });
      if (shots) await Bun.write(`${shots}/mixed.pdf`, document);
      expect(document.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length).toBe(4);
    }
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    expect(await page.locator(".k2-lightbox-paper").count()).toBe(0);
  } finally {
    await page.context().close();
  }
});

test("an XLSX opens from original bytes and switching sheets updates the table", async () => {
  const page = await load({ search: "?xlsx" });
  try {
    await page.getByRole("table", { name: "Oak" }).getByRole("button", { name: "A1 14" }).waitFor();
    await page.getByRole("button", { name: "Pine" }).click();
    await page.getByRole("table", { name: "Pine" }).getByRole("button", { name: "A1 28" }).waitFor();
    expect(await page.getByRole("table", { name: "Oak" }).count()).toBe(0);
  } finally {
    await page.context().close();
  }
});
test("CSV detects the encoding of original bytes and stops oversized responses", async () => {
  const page = await load({ search: "?legacy" });
  try {
    await page.getByRole("button", { name: "A2 Möbel" }).waitFor();
    await page.getByText(/WINDOWS-1252/).waitFor();
  } finally {
    await page.context().close();
  }
  const large = await load({ search: "?large" });
  try {
    await large.locator(".k2-lightbox-notice[role=alert]").waitFor();
    expect(await large.locator("table").count()).toBe(0);
    expect(await large.locator(".k2-lightbox-notice a[download]").count()).toBe(1);
  } finally {
    await large.context().close();
  }
});

test("a wide sheet shows only nearby columns and reaches its last cell", async () => {
  const page = await load({ search: "?wide", width: 390 });
  try {
    const grid = page.locator(".k2-lightbox-grid");
    await grid.getByText("Column 0", { exact: true }).waitFor();
    expect(await grid.locator("thead th").count()).toBeLessThan(12);
    await grid.evaluate((e) => {
      e.scrollLeft = e.scrollWidth;
    });
    await grid.getByText("Column 499", { exact: true }).waitFor();
    expect(await grid.getByText("Column 0", { exact: true }).count()).toBe(0);
  } finally {
    await page.context().close();
  }
});

test("browser print isolates the picture or the text and clears it after printing", async () => {
  const page = await load({ search: "?renderers", full: true });
  try {
    await page.locator(".k2-lightbox-image").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    expect(await page.locator("body > .k2-lightbox-paper > img").count()).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await page.locator('.k2-lightbox-thumb[data-k2-tip="Meeting-notes.md"]').click();
    await page.locator(".k2-lightbox-text").getByText("Gutter").first().waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    expect(await page.locator(".k2-lightbox-paper").textContent()).toContain("Gutter");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    expect(await page.locator(".k2-lightbox-paper").count()).toBe(0);
  } finally {
    await page.context().close();
  }
});
test("the PDF keeps its reading place and scale across file changes", async () => {
  const page = await load({ search: "?index=1" });
  try {
    await page.locator('[data-pdf-page="0"] img').waitFor();
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await page.keyboard.press("End");
    await settled(page);
    const position = () => page.locator(".k2-lightbox-pdf").evaluate((e) => e.scrollTop);
    const y = await position();
    expect(y).toBeGreaterThan(0);
    const zoom = await page.locator(".k2-lightbox-percent").innerText();
    await page.keyboard.press("ArrowLeft");
    await page.locator(".k2-lightbox-image").waitFor();
    await page.keyboard.press("ArrowRight");
    await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
    await settled(page);
    expect(await page.locator(".k2-lightbox-percent").innerText()).toBe(zoom);
    expect(Math.abs((await position()) - y)).toBeLessThan(3);
  } finally {
    await page.context().close();
  }
});

test("a touch gallery fits the whole picture and keeps controls within the viewport after rotation", async () => {
  const page = await load({ search: "?gallery", phone: true, width: 390 });
  try {
    const image = page.locator(".k2-lightbox-image");
    await image.waitFor();
    // The open selector used to outweigh the reduced-motion rule for the dialog alone.
    const transitions = await image.evaluate((element) => {
      const dialog = element.closest("dialog")!;
      return [dialog, element].map((node) => getComputedStyle(node).transitionDuration);
    });
    expect(transitions).toEqual(["0s", "0s"]);
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1180, height: 820 },
      { width: 320, height: 600 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      const box = await image.boundingBox();
      expect(Math.max(box!.width / viewport.width, box!.height / viewport.height)).toBeCloseTo(1, 2);
      expect(await shown(page, ".k2-lightbox-thumb")).toBe(viewport.width >= 600 ? 3 : 0);
      for (const label of ["Previous file", "Next file", "Close", "Zoom in"]) {
        const bounds = await page.getByRole("button", { name: label, exact: true }).boundingBox();
        expect(Math.min(bounds!.width, bounds!.height)).toBeGreaterThanOrEqual(48);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
      }
    }
    await page.keyboard.press("ArrowRight");
    await page.getByRole("img", { name: "Side.jpg" }).waitFor();
    await page.keyboard.press("Escape");
    await image.waitFor({ state: "detached" });
    expect(await page.getByRole("button", { name: "View files" }).evaluate((e) => e === document.activeElement)).toBe(true);
  } finally {
    await page.context().close();
  }
});
