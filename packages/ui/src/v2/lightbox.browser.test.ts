import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { files } from "@k2b/stdlib/browser";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../test/browser";
import { emptyPageFixture, pdfFixture, scanFixture, whiteScanFixture } from "../../test/pdf-fixture";
import { toneFixture } from "../../test/tone-fixture";
import { explained, recordVideos } from "../../test/video-events";
import type { LightboxItem } from "./lightbox";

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
/** A picture of one pixel. */
const dot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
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
    window.pagesShown = [];
    window.submitted = 0;
    window.ownSubmitted = 0;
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
      { name: "Site-visit.webm", meta: "Video · 8 MB", src: () => later((query.has("clip") ? "/clip.webm?n=" : "/expired.webm?n=") + (window.renewed++ && query.has("same") ? 0 : window.renewed - 1)), downloadUrl: "/site-visit.webm" },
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
    if (query.has("emptyFile")) items[1].file = {path:"Empty.pdf",size:0};
    if (query.has("compact")) items.splice(0, items.length, items[Number(query.get("compact"))]);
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
    if (query.has("locked")) items.splice(0, items.length, { name: "Contract.pdf", src: "/locked.pdf", downloadUrl: "/locked.pdf" });
    if (query.has("tone")) items.splice(0, items.length, { name: "Tone.wav", src: "/tone.wav", downloadUrl: "/tone.wav" }, items[1]);
    // a picture the page holds as data, one whose data could run scripts, and a sound its server only offers as a download
    if (query.has("held")) items.splice(0, items.length,
      { name: "Chart.png", src: async () => { window.renewed++; return ${JSON.stringify(dot)}; } },
      { name: "Sketch.png", src: async () => picture("#93c5fd", 400, 300) },
      { name: "Voice.wav", src: "/tone.wav", newTab: false });
    // files whose server answers with an SVG; the test names them
    if (query.has("drawings")) items.splice(0, items.length, ...JSON.parse(query.get("drawings")).map((item) => ({ ...item, src: "/drawing" })));
    // an address that opens once
    if (query.has("once")) items.splice(0, items.length, { name: "Voice.wav", src: async () => {
      if (window.renewed++) throw new Error("offline");
      return "/tone.wav";
    } });
    if (query.has("danger")) for (const item of items) item.actions = [
      { label: "Delete", icon: "ti ti-trash", danger: true, onClick: () => window.done.push("delete") },
      { label: "Rename", icon: "ti ti-pencil", onClick: () => window.done.push("rename") },
    ];
    if (query.has("offer")) items.splice(0, items.length, { name: "Offer.csv", load: async () => ({ encoding: "utf8", mediaType: "text/csv",
      content: "Article;Length (mm);Price (€);Note\\n001;2400;1.258,00;A remark that is far longer than the least width of a column\\n002;640;12,50;Short\\n" }) });
    if (query.has("gallery")) items.splice(0, items.length, ...["Front","Side","Back"].map(name=>({
      name: name+".jpg", src: picture("#a8a29e",1200,800), thumbnail: picture("#a8a29e",64,64)
    })));
    // content of the application with a form of its own, and fields that belong to a form around the viewer
    if (query.has("ownForm")) items.splice(0, items.length, { name: "Reply", content: () => {
      const box = document.createElement("div");
      box.innerHTML = "<form id='own'><input aria-label='Own field'><button>Send own</button></form><input aria-label='Loose field'><input aria-label='Named field' form='around'>";
      box.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); window.ownSubmitted++; });
      return box;
    } });
    if (query.has("page")) for (const item of items) item.page = Number(query.get("page"));
    if (query.has("noPrint")) for (const at of query.get("noPrint").split(",")) items[Number(at)].print = false;
    const [index, setIndex] = createSignal(Number(query.get("index") ?? 0));
    const [entries, setEntries] = createSignal(items);
    window.showFile = setIndex;
    window.keepFirst = () => setEntries(items.slice(0, 1));
    const compact = { embedded: true, compact: true, onOpen: () => window.done.push("large"), onPageChange: (page) => window.pagesShown.push(page) };
    const mode = query.has("compact") ? compact : query.has("embedded") ? { embedded: true } : {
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
          compact: mode.compact, onOpen: mode.onOpen, onPageChange: mode.onPageChange,
          renderers: query.has("renderers") ? renderers : null,
        });
      } }),
    ];
    // \`?form\`: the application's form around the viewer, which hears every submit that reaches it
    const around = document.createElement("form");
    around.id = "around";
    around.style.display = "contents";
    around.addEventListener("submit", (event) => { event.preventDefault(); window.submitted++; });
    render(() => query.has("gallery") ? createComponent(Workspace, {touch:true,
      get children(){return createComponent(Pane,{get children(){return preview()}})}
    }) : preview(), query.has("form") ? document.getElementById("app").appendChild(around) : document.getElementById("app"));
    // the form's own button: with it, Enter in any of its fields submits
    if (query.has("form")) around.appendChild(Object.assign(document.createElement("button"), { textContent: "Review" }));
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
/** The pages of the fixture are A4: 595 points, at 96 pixels for 72 points. */
const PAGE_WIDTH = (595 * 96) / 72;
/** The chunk that holds the frame: the shell's import loads it when a Lightbox opens. */
const frameChunk = [...assets].find(([, text]) => text.includes("k2-lightbox-edge"))?.[0];
/** The chunk that holds a PDF's pages: the frame's import loads it when a PDF opens. The frame names the same class to
 * find the room beside a file, so it is not the one looked for. */
const pdfChunk = [...assets].find(([name, text]) => name !== frameChunk && text.includes("k2-lightbox-pdf-stack"))?.[0];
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
      source:
        `<worksheet><sheetData><row r="1"><c r="A1"><v>${n * 14}</v></c><c r="B1" t="inlineStr"><is><t>Price (€)</t></is></c></row>` +
        `<row r="2"><c r="B2"><v>1.2345</v></c></row><row r="3"><c r="B3"><v>12.5</v></c></row></sheetData></worksheet>`,
    })),
  ],
  { compressionLevel: 0 },
);
const pdf = pdfFixture(4, 3);
// the same pages behind a password: no key opens them, so pdf.js asks for the password as for every protected file
const locked = Buffer.from(
  Buffer.from(pdf)
    .toString("latin1")
    .replace(
      "trailer\n<<",
      `trailer\n<< /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${"5a".repeat(32)}> /U <${"a5".repeat(32)}> >> /ID [<${"01".repeat(16)}> <${"01".repeat(16)}>]`,
    ),
  "latin1",
);
const tone = toneFixture();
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
  /** The PDF to show in place of the usual four pages. */
  document?: Uint8Array;
  clock?: boolean;
  /** How the browser fails to play the renewed address of the clip on. */
  fault?: NonNullable<Parameters<typeof recordVideos>[1]>["kind"];
  /** The PDF answers only once this settles. */
  hold?: Promise<void>;
  /** Opens the viewer with Enter on its button in place of a press. */
  byKey?: boolean;
};
const load = async ({
  search = "",
  width = 1440,
  full = false,
  phone = false,
  failFrame,
  failPdf,
  scan,
  document,
  clock,
  fault,
  hold,
  byKey,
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
  if (search.includes("clip")) await recordVideos(page, fault && { kind: fault, address: "?n=1" });
  await page.route(`${origin}**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "doc.pdf") await hold;
    if (path === "locked.pdf") return route.fulfill({ body: locked, contentType: "application/pdf" });
    if (path === "tone.wav") return route.fulfill({ body: tone, contentType: "audio/wav" });
    if (path === "drawing")
      return route.fulfill({
        body: "<svg xmlns='http://www.w3.org/2000/svg' width='400' height='300'><circle cx='200' cy='150' r='90'/></svg>",
        contentType: "image/svg+xml",
      });
    if (path === "missing.png") return route.fulfill({ status: 403, body: "" });
    if (path === "workbook.xlsx") return route.fulfill({ body: Buffer.from(workbook) });
    if (path === "large.csv") return route.fulfill({ body: Buffer.alloc(2 * 1024 * 1024 + 1, 65) });
    if (path === "items.csv") return route.fulfill({ body: Buffer.from("Name;Count\nMöbel;14", "latin1") });
    if (path === "doc.pdf")
      return failPdf && failPdf.count-- > 0
        ? route.fulfill({ status: 503, body: "" })
        : route.fulfill({ body: scan ? scanFixture(scan.name) : Buffer.from(document ?? pdf), contentType: "application/pdf" });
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
  const opener = page.getByRole("button", { name: "View files" });
  await (byKey ? opener.press("Enter") : opener.click()).catch((error: unknown) => {
    throw new AggregateError([error, ...errors], "The fixture did not start");
  });
  if (!failFrame) await page.locator("dialog.k2-lightbox:is([open], [data-inline])").waitFor();
  return page;
};
const name = (page: Page) => page.locator(".k2-lightbox-name b").textContent();
const percent = (page: Page) => page.locator(".k2-lightbox-percent").textContent();
/** Chooses an entry of the open menu; every menu of the viewer closes with the choice. */
const pick = async (page: Page, entry: string) => {
  await page
    .getByRole("menuitem", { name: entry })
    .or(page.getByRole("menuitemradio", { name: entry }))
    .first()
    .click();
  await page.getByRole("menu").waitFor({ state: "detached" });
};
/** Chooses a command from "…" or from another menu of the viewer. */
const choose = async (page: Page, menu: string, entry: string) => {
  await page.locator(".k2-lightbox").getByRole("button", { name: menu }).first().click();
  await pick(page, entry);
};
/** The words the search marks as its current match: a highlight where the browser has one, a selection elsewhere. */
const marked = (page: Page) =>
  page.evaluate(() => {
    const current = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights.get("k2-lightbox-current-match") : undefined;
    return current ? [...current].map((range) => range.toString()).join("") : (getSelection()?.toString() ?? "");
  });
/**
 * One finger from one point to another. Chromium takes a real touch through the driver; WebKit on Linux has no touch
 * input, so there the same sequence arrives as touch events carrying their points, which is all the Lightbox reads.
 */
const swipe = async (page: Page, from: [number, number], to: [number, number]) => {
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
const boxOf = async (page: Page, selector: string) => {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} has no box`);
  return box;
};
const shot = async (page: Page, file: string) => {
  if (!shots) return;
  await settled(page);
  await page.screenshot({ path: `${shots}/${file}` });
};
const shown = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((all) => all.filter((element) => element.getClientRects().length > 0).length);

/**
 * What the first page's picture holds: its distinct dark bands, because a loaded picture can be an entirely white page,
 * and its lowest color or alpha value, 255 for a page that is white everywhere.
 */
const pagePicture = (page: Page) =>
  page.locator('[data-pdf-page="0"] img').evaluate(async (image) => {
    if (!(image instanceof HTMLImageElement)) throw new Error("Missing scan");
    await image.decode();
    // Read the packed picture, not the element: while WebKit decodes a picture to paint it on the page, `drawImage` of
    // that element draws nothing and reports no error, even right after `decode()` (#6566).
    const picture = await createImageBitmap(await (await fetch(image.src)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = 595;
    canvas.height = 842;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let bars = 0;
    let inside = false;
    for (let y = 0; y < canvas.height; y++) {
      let dark = 0;
      for (let x = 0; x < canvas.width; x++) {
        const offset = (y * canvas.width + x) * 4;
        if (pixels[offset]! < 100 && pixels[offset + 3]! > 200) dark++;
      }
      if (dark > 40 && !inside) bars++;
      inside = dark > 40;
    }
    return { bars, lowest: pixels.reduce((lowest, value) => Math.min(lowest, value), 255) };
  });
const scanBars = async (page: Page) => (await pagePicture(page)).bars;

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

  test("the bars are counted while the browser cannot draw the picture on the page to a canvas", async () => {
    const page = await load({ search: "?embedded", scan: { name: "DCTDecode-4960", requests: [] } });
    try {
      // WebKit does this now and then, while it decodes the picture for the page; here it happens every time (#6566)
      await page.evaluate(() => {
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...args: unknown[]) {
          if (!(args[0] instanceof HTMLImageElement && args[0].isConnected)) Reflect.apply(draw, this, args);
        };
      });
      expect(await scanBars(page)).toBe(7);
    } finally {
      await page.context().close();
    }
  });

  for (const [name, document] of [
    ["an empty page", emptyPageFixture],
    ["the scan of a white sheet", whiteScanFixture],
  ] as const)
    test(`${name} appears white and never as a failed preview`, async () => {
      const page = await load({ search: "?embedded", document: document() });
      try {
        expect(await pagePicture(page)).toEqual({ bars: 0, lowest: 255 });
        expect(await page.getByRole("alert").count()).toBe(0);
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
        // the scale counts from the picture's own size: it opens fitted into its view
        const drawn = async () => `${Math.round(((await boxOf(page, ".k2-lightbox-image")).width / 1200) * 100)} %`;
        const fitted = await percent(page);
        expect(fitted).toBe(await drawn());
        expect(await page.locator(".k2-lightbox-thumb").count()).toBe(phone ? 5 : 6);
        expect(await page.locator('.k2-lightbox-thumb[aria-current="true"]').getAttribute("aria-label")).toBe(
          "Garden-north-side.jpg, current",
        );
        // the item's own commands stand in "…" at every width, and no command of the head is written out
        expect(await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Rename", exact: true }).count()).toBe(0);
        expect(await page.locator(".k2-lightbox-actions").innerText()).toBe("");
        expect(await page.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).count()).toBe(1);
        expect(await shown(page, ".k2-lightbox-edge")).toBe(2);
        // the counter names its list for assistive technology, then the place of the file
        expect(await page.locator(".k2-lightbox-count").getByRole("button", { name: "Files: 1 / 6", exact: true }).count()).toBe(1);
        // the dialog has the whole screen, and nothing scrolls sideways
        const box = (await page.locator("dialog.k2-lightbox").boundingBox())!;
        expect([box.width, box.height]).toEqual([width, phone ? 844 : 900]);
        await shot(page, `lightbox-open-light-${width}.png`);

        await page.getByRole("button", { name: "Zoom in" }).click();
        await settled(page);
        expect(await percent(page)).not.toBe(fitted);
        expect(await percent(page)).toBe(await drawn());
        await page.keyboard.press("0");
        await settled(page);
        expect(await percent(page)).toBe("100 %");
        expect(await drawn()).toBe("100 %");

        await page.keyboard.press("ArrowRight");
        await settled(page);
        expect(await name(page)).toBe("Quarterly-report-of-the-northern-region-2026.pdf");
        await page.locator('.k2-lightbox-thumb[data-k2-tip="Facade.png"]').click();
        await settled(page);
        expect(await name(page)).toBe("Facade.png");
        await page.locator(".k2-lightbox-image").waitFor();
        await shot(page, `lightbox-paging-light-${width}.png`);
      } finally {
        await page.context().close();
      }
    });

  for (const width of [1440, 390])
    test(`${width}: the item's commands do their deed from the "…" menu`, async () => {
      const phone = width < 1024;
      const page = await load({ width, phone });
      try {
        await page.locator(".k2-lightbox-image").waitFor();
        await page.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "Copy link" }).waitFor();
        // a narrow head shows no button for the download, so the menu holds every command
        expect(await page.getByRole("menuitem", { name: "Download" }).count()).toBe(1);
        await shot(page, `lightbox-menu-light-${width}.png`);
        await page.getByRole("menuitem", { name: "Copy link" }).click();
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
        expect(box.width).toBeLessThanOrEqual(stage.width - 20);
        expect(await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollWidth <= area.clientWidth)).toBe(true);
        // the page's text lies over its image, so it can be selected and found
        await page.waitForFunction(() => document.querySelector(".k2-lightbox-pdf-text")?.textContent?.includes("Line 1 of page 1"));
        // Open stays neutral: a sign in a wide head and an entry of "…"; nothing on the stage is a main deed
        expect(await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open", exact: true }).count()).toBe(
          width < 1024 ? 0 : 1,
        );
        expect(await page.locator('.k2-lightbox [data-variant="primary"]').count()).toBe(0);
        expect(await page.locator(".k2b-pdf-viewer").count()).toBe(0);
        await shot(page, `lightbox-pdf-light-${width}.png`);
        // the Lightbox's zoom makes the pages wider
        await page.getByRole("button", { name: "Zoom in" }).click();
        await page.waitForFunction(
          (before) => (document.querySelector('[data-pdf-page="0"]')?.getBoundingClientRect().width ?? 0) > before,
          box.width,
        );
        await page.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "Open", exact: true }).click();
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
        expect(await notice.locator("b").textContent()).toBe("Meeting-notes.md");
        expect(await notice.textContent()).toContain("There is no preview for this file.");
        // the head names the file alone, so its facts stand with the notice
        expect(await notice.textContent()).toContain("Markdown · 2 KB");
        expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/notes.md");
        await shot(page, `lightbox-text-fallback-light-${width}.png`);
      } finally {
        await page.context().close();
      }
    });

  test("with the full stylesheet of @k2b/ui a PDF draws its pages and a Markdown file its text, its heading on the sheet", async () => {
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
      await page.locator(".k2-lightbox-text h1", { hasText: "Meeting notes" }).waitFor();
      expect(await name(page)).toBe("Meeting-notes.md");
      expect(await page.locator(".k2-lightbox-name").getAttribute("title")).toBe("Meeting-notes.md · Markdown · 2 KB");
    } finally {
      await page.context().close();
    }
  });

  for (const width of [1440, 390]) {
    test(`${width}: a PDF that cannot load says so with Try again and Download, hides zoom meanwhile, and Try again draws its pages`, async () => {
      const page = await load({ width, phone: width < 1024, search: "?index=1", failPdf: { count: 1 } });
      try {
        const notice = page.locator('.k2-lightbox-notice[role="alert"]');
        const tools = page.locator(".k2-lightbox-tools");
        await notice.waitFor();
        expect(await notice.textContent()).toContain("This file cannot be opened");
        expect(await notice.textContent()).toContain("Check the file or download the original.");
        expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/doc.pdf");
        // a file that failed has nothing to zoom: no empty tool bar, and + does nothing
        expect(await tools.count()).toBe(0);
        const strip = (await page.locator(".k2-lightbox-strip").boundingBox())!;
        await page.keyboard.press("+");
        await shot(page, `lightbox-pdf-failed-light-${width}.png`);
        await notice.getByRole("button", { name: "Try again" }).click();
        await page.locator('.k2-lightbox-pdf-page[data-pdf-page="0"] img').waitFor();
        expect(await notice.count()).toBe(0);
        expect(await page.locator(".k2-lightbox-page").textContent()).toBe("Page 1 / 4");
        expect(await tools.evaluate((element) => getComputedStyle(element).visibility)).toBe("visible");
        expect(await percent(page)).toBe(`${Math.round(((await boxOf(page, '[data-pdf-page="0"]')).width / PAGE_WIDTH) * 100)} %`);
        expect(await page.locator(".k2-lightbox-strip").boundingBox()).toEqual(strip);
      } finally {
        await page.context().close();
      }
    });

    test(`${width}: with the full stylesheet of @k2b/ui a Markdown file shows its text in the text view of @k2b/ui`, async () => {
      const page = await load({ width, phone: width < 1024, full: true, search: "?index=2&renderers" });
      try {
        await page.waitForFunction(() => document.querySelector(".k2-lightbox-text")?.textContent?.includes("The roof is done."));
        expect(await name(page)).toBe("Meeting-notes.md");
        // the sheet reads like a page: its own heading at its head, in the type of a page, and no scale beside it
        const sheet = await boxOf(page, ".k2-lightbox-text");
        const heading = await boxOf(page, ".k2-lightbox-text h1");
        expect(Math.round(sheet.width)).toBe(width === 1440 ? 780 : 370);
        expect(heading.y).toBeGreaterThan(sheet.y);
        expect(heading.x).toBeGreaterThan(sheet.x);
        expect(heading.y + heading.height).toBeLessThan(sheet.y + sheet.height);
        // WebKit computes the size through the sheet's scale and adds a rounding of its own (31.200001px)
        const type = await page.locator(".k2-lightbox-text h1").evaluate((element) => getComputedStyle(element).fontSize);
        expect(Number.parseFloat(type)).toBeCloseTo(31.2, 3);
        expect(await page.locator(".k2-lightbox-tools").count()).toBe(0);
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
      expect(await notice.textContent()).toContain("This file cannot be opened");
      await notice.getByRole("button", { name: "Try again" }).click();
      await page.locator(".k2-lightbox-text h1", { hasText: "Meeting notes" }).waitFor();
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
  // at the renewed URL before continuing. `paused` leaves the video paused; `stopped` is a browser that
  // stops the video over the failing address before it says so.
  const expireAt = (page: Page, at: number, how: "playing" | "paused" | "stopped" = "playing") =>
    page.locator("video.k2-lightbox-video").evaluate(
      async (element, [seconds, how]) => {
        const video = element as HTMLVideoElement;
        const next = (event: string) => new Promise<void>((resolve) => video.addEventListener(event, () => resolve(), { once: true }));
        video.pause();
        const sought = next("seeked");
        video.currentTime = seconds;
        await sought;
        if (how !== "paused")
          void video.play().catch((error) => {
            if (error.name !== "AbortError") throw error;
          });
        if (how === "stopped") {
          await next("play");
          Object.defineProperty(video, "error", { configurable: true, value: { code: MediaError.MEDIA_ERR_NETWORK } });
          const stopped = next("pause");
          video.pause();
          await stopped;
        }
        const expired = video.currentTime;
        if (video.paused !== (how !== "playing") || video.ended || Math.abs(expired - seconds) > 0.1)
          throw new Error("Cannot expire clip at " + seconds + ", at " + expired);
        video.dispatchEvent(new Event("error"));
        Reflect.deleteProperty(video, "error");
        return expired;
      },
      [at, how] as const,
    );
  /** The video shows address `n` at `time` or later, with a picture. */
  const shownFrom = (page: Page, n: number, time: number) =>
    explained(
      page,
      `address ${n} shows ${time} s`,
      page.waitForFunction(
        ([address, from]) => {
          const video = document.querySelector<HTMLVideoElement>("video.k2-lightbox-video");
          return Boolean(
            video?.currentSrc.endsWith(address) && !video.seeking && video.readyState >= 2 && video.currentTime >= from - 0.05,
          );
        },
        [`?n=${n}`, time] as const,
      ),
    );
  /**
   * The video went on after `time`, further than the engine moves it before it stands still. On a slow machine this short
   * clip is over before the question.
   */
  const playedOn = (page: Page, time: number) =>
    explained(
      page,
      `it plays on after ${time} s`,
      page.waitForFunction((from) => {
        const video = document.querySelector<HTMLVideoElement>("video.k2-lightbox-video");
        return Boolean(video && (video.ended || (!video.paused && video.currentTime > from + 0.2)));
      }, time),
    );
  const videoState = (page: Page) =>
    page.locator("video.k2-lightbox-video").evaluate((element) => {
      const { paused, controls, muted, volume, currentTime } = element as HTMLVideoElement;
      return { paused, controls, muted, volume, currentTime };
    });
  /** The video stands at `time`, paused, with its controls, and one press plays it on. */
  const waitsForPress = async (page: Page, time: number) => {
    const { currentTime, ...shown } = await videoState(page);
    expect(shown).toMatchObject({ paused: true, controls: true });
    expect(Math.abs(currentTime - time)).toBeLessThan(0.1);
    expect(await page.locator('.k2-lightbox-notice[role="alert"]').count()).toBe(0);
    await page.locator("video.k2-lightbox-video").focus();
    await page.keyboard.press("k");
    await playedOn(page, currentTime);
  };
  const startsAt = (page: Page, n: number) =>
    explained(
      page,
      `play() at address ${n}`,
      page.waitForFunction(
        (address) =>
          (window as unknown as { videoEvents: string[] }).videoEvents.some(
            (event) => event.startsWith("play()") && event.endsWith(address),
          ),
        `?n=${n}`,
      ),
    );

  const eventsAfterRefusal = (page: Page) =>
    page.evaluate(() => {
      const names = (window as unknown as { videoEvents: string[] }).videoEvents.map((event) => event.split(":")[0]);
      return names.slice(names.indexOf("play() NotAllowedError") + 1).filter((name) => name === "play" || name === "pause");
    });

  test("a video address that runs out twice is renewed twice, and the video plays on where it stopped", async () => {
    const page = await load({ search: "?index=3&clip", clock: true });
    try {
      await page.locator("video.k2-lightbox-video").waitFor();
      await shownFrom(page, 0, 0);
      const first = await expireAt(page, 0.4);
      await shownFrom(page, 1, first);
      await playedOn(page, first);
      // the renewed address held for longer than the grace: the next expiry is one again, not a broken video
      await page.clock.fastForward(11_000);
      const second = await expireAt(page, 0.8);
      await shownFrom(page, 2, second);
      await playedOn(page, second);
      expect(await page.evaluate(() => (window as unknown as { renewed: number }).renewed)).toBe(3);
      expect(await page.locator('.k2-lightbox-notice[role="alert"]').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  test("a video that plays plays on after its address ran out, also when the browser stopped it before it said so", async () => {
    const page = await load({ search: "?index=3&clip" });
    try {
      await shownFrom(page, 0, 0);
      const expired = await expireAt(page, 0.4, "stopped");
      await shownFrom(page, 1, expired);
      await playedOn(page, expired);
    } finally {
      await page.context().close();
    }
  });

  test("a video whose renewal brings the same address again loads it anew and plays on", async () => {
    const page = await load({ search: "?index=3&clip&same" });
    try {
      await shownFrom(page, 0, 0);
      const expired = await expireAt(page, 0.4);
      await explained(
        page,
        "the address loads a second time",
        page.waitForFunction(
          () =>
            (window as unknown as { videoEvents: string[] }).videoEvents.filter((event) => event.startsWith("loadedmetadata")).length === 2,
        ),
      );
      await playedOn(page, expired);
    } finally {
      await page.context().close();
    }
  });

  test("a video that counts as playing and stands still after its address was renewed is started again", async () => {
    const page = await load({ search: "?index=3&clip", fault: "stands" });
    try {
      await shownFrom(page, 0, 0);
      const expired = await expireAt(page, 0.4);
      await playedOn(page, expired);
    } finally {
      await page.context().close();
    }
  });

  test("a video the browser refuses to play on waits paused where it stopped, with its sound, and one press plays it", async () => {
    const page = await load({ search: "?index=3&clip", fault: "refused" });
    try {
      await shownFrom(page, 0, 0);
      await page.locator("video.k2-lightbox-video").evaluate((element) => {
        (element as HTMLVideoElement).volume = 0.5;
      });
      const expired = await expireAt(page, 0.4);
      await startsAt(page, 1);
      expect(await videoState(page)).toMatchObject({ muted: false, volume: 0.5 });
      // the controls of WebKit offer Play only once the video has said that it is paused
      expect(await eventsAfterRefusal(page)).toEqual(["pause"]);
      await waitsForPress(page, expired);
    } finally {
      await page.context().close();
    }
  });

  test("a video that stands still again and again after its address was renewed ends up paused, and one press plays it", async () => {
    const page = await load({ search: "?index=3&clip", fault: "stands-for-good" });
    try {
      await shownFrom(page, 0, 0);
      const expired = await expireAt(page, 0.4);
      await startsAt(page, 1);
      await explained(
        page,
        "it is left paused after three restarts",
        page.waitForFunction(() => {
          const events = (window as unknown as { videoEvents: string[] }).videoEvents;
          const starts = events.filter((event) => event.startsWith("play():") && event.endsWith("?n=1")).length;
          return starts === 4 && document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.paused;
        }),
      );
      await waitsForPress(page, expired);
    } finally {
      await page.context().close();
    }
  });

  test("a paused video whose address ran out stays paused where it stood, and one press plays it", async () => {
    const page = await load({ search: "?index=3&clip" });
    try {
      await shownFrom(page, 0, 0);
      const expired = await expireAt(page, 0.4, "paused");
      await shownFrom(page, 1, expired);
      await waitsForPress(page, expired);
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
      await swipe(page, [320, 400], [80, 410]);
      await settled(page);
      expect(await name(page)).toBe("Quarterly-report-of-the-northern-region-2026.pdf");
      await swipe(page, [200, 300], [205, 600]);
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
    await page.evaluate(() => Reflect.get(window, "keepFirst")());
    expect(await name(page)).toBe("Garden-north-side.jpg");
    expect(await page.locator(".k2-lightbox-strip").count()).toBe(0);
    await choose(page, "More actions", "Rename");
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
    // In its pane the viewer is a part of the page; a dialog only while it fills the screen.
    expect(await page.getByRole("dialog").count()).toBe(0);
    await button("Full screen").click();
    expect(await page.getByRole("dialog").count()).toBe(1);
    await button("Details").click();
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
    await page.waitForFunction(() => document.querySelector(".k2-lightbox-search")?.textContent?.includes("1 / 1"));
    expect(await marked(page)).toBe("Line 2 of page 4");
    await page.keyboard.press("Escape");
    expect(await page.locator(".k2-lightbox-search").count()).toBe(0);
    // Escape leaves the search first, then the full screen
    await button("Restore size").click();
    expect(await original?.evaluate((e) => e.isConnected)).toBe(true);
    expect(await page.locator("dialog:modal").count()).toBe(0);
  } finally {
    await page.context().close();
  }
});

describe("the compact viewer of a column that names its file", () => {
  for (const [search, label] of [
    ["?compact=4", "There is no preview for this file."],
    ["?compact=1&emptyFile", "This file is empty."],
  ] as const)
    test(`keeps the file name in the surrounding head for ${search}`, async () => {
      const page = await load({ search, width: 390 });
      try {
        expect(await page.locator(".k2-lightbox-notice").textContent()).toContain(label);
        expect(await page.locator(".k2-lightbox-notice b").count()).toBe(0);
      } finally {
        await page.close();
      }
    });
  for (const width of [256, 480, 1200])
    test(`has no head and one strip of tools, and keeps its place among the page's own content at ${width} px`, async () => {
      const page = await load({ search: "?compact=1", width: width + 64 });
      try {
        await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
        await settled(page);
        expect(await page.locator(".k2-lightbox-name, .k2-lightbox-actions, .k2-lightbox-strip").count()).toBe(0);
        const [viewer, tools] = [await page.locator(".k2-lightbox").boundingBox(), await page.locator(".k2-lightbox-tools").boundingBox()];
        expect(viewer!.width).toBe(width);
        expect(Math.round(tools!.y + tools!.height)).toBe(Math.round(viewer!.y + viewer!.height));
        await page.locator(".k2-lightbox-fit button").waitFor({ state: "visible" });
        expect(await page.locator(".k2-lightbox-tools").evaluate((strip) => strip.scrollWidth <= strip.clientWidth)).toBe(true);
        expect(
          await page
            .locator(".k2-lightbox-sheet")
            .first()
            .evaluate((sheet) => getComputedStyle(sheet).borderTopLeftRadius),
        ).toBe("0px");
        if (shots) await page.screenshot({ path: `${shots}/compact-pdf-light-${width}.png` });
      } finally {
        await page.context().close();
      }
    });

  test("a press on a picture that fits asks for the large view; an enlarged one is dragged instead", async () => {
    const page = await load({ search: "?compact=0", width: 480 });
    try {
      const picture = page.locator(".k2-lightbox-image");
      await picture.waitFor();
      await settled(page);
      await picture.click();
      expect(await page.evaluate(() => Reflect.get(window, "done"))).toEqual(["large"]);
      await page.getByRole("button", { name: "Zoom in", exact: true }).click();
      await settled(page);
      await picture.click();
      expect(await page.evaluate(() => Reflect.get(window, "done"))).toEqual(["large"]);
    } finally {
      await page.context().close();
    }
  });

  test("a document opens on the page it is given and tells which one is in view", async () => {
    const page = await load({ search: "?compact=1&page=3", width: 480 });
    try {
      await page.locator('[data-pdf-page="2"] img').waitFor();
      expect(await page.locator(".k2-lightbox-jump").inputValue()).toBe("3");
      await page.locator(".k2-lightbox-jump").fill("2");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => Reflect.get(window, "pagesShown").at(-1) === 2);
    } finally {
      await page.context().close();
    }
  });
});

test("CSV detects quoted fields, windows rows and remembers the chosen delimiter", async () => {
  const page = await load({ search: "?csv" });
  try {
    const grid = page.locator(".k2-lightbox-grid");
    await grid.getByText("Box; 0", { exact: true }).waitFor();
    const count = await grid.locator("[data-virtual-index]").count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(2000);
    await page.getByRole("button", { name: "Delimiter: Automatic · Semicolon" }).click();
    await pick(page, "Tab");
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
    await page.getByRole("button", { name: "Pine", exact: true }).click();
    await page.getByRole("table", { name: "Pine" }).getByRole("button", { name: "A1 28" }).waitFor();
    expect(await page.getByRole("table", { name: "Oak" }).count()).toBe(0);
    // an amount keeps every decimal of the file, because the cell is also what copying takes
    await page.getByRole("button", { name: "B2 1.2345", exact: true }).waitFor();
    await page.getByRole("button", { name: "B3 12.50", exact: true }).waitFor();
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
    expect(await page.locator("html > .k2-lightbox-paper > img").count()).toBe(1);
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
// #7030: `print: false` takes the command out, per item
for (const width of [1440, 390])
  test(`a file with print: false has no print of the viewer, and the next file has its own, at ${width} px`, async () => {
    const page = await load({ search: "?renderers&noPrint=0,1,2", full: true, width, phone: width === 390 });
    try {
      await page.evaluate(() => {
        // what the viewer starts, and whether it keeps the key from the browser
        window.print = () => document.body.setAttribute("data-printed", "");
        window.addEventListener("keydown", (event) => {
          if (event.key === "p") document.body.dataset.kept = `${document.body.dataset.kept ?? ""}${event.defaultPrevented ? 1 : 0}`;
        });
      });
      const dialog = page.locator("dialog.k2-lightbox");
      const offered = async () => {
        const more = dialog.getByRole("button", { name: "More actions", exact: true });
        let entries = 0;
        if (await more.count()) {
          await more.click();
          await page.getByRole("menu").waitFor();
          entries = await page.getByRole("menuitem", { name: /^Print/ }).count();
          await page.keyboard.press("Escape");
          await page.getByRole("menu").waitFor({ state: "hidden" });
        }
        return entries + (await dialog.getByRole("button", { name: "Print", exact: true }).count());
      };
      const withoutPrint = async () => {
        expect(await offered()).toBe(0);
        await page.evaluate(() => delete document.body.dataset.kept);
        await page.keyboard.press("Control+p");
        await page.keyboard.press("Meta+p");
        expect(await page.evaluate(() => [document.body.dataset.kept, "printed" in document.body.dataset])).toEqual(["00", false]);
        // nor does the print of the browser's own menu get the viewer's paper
        await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
        expect(await page.locator(".k2-lightbox-paper").count()).toBe(0);
        await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
      };
      await page.locator(".k2-lightbox-image").waitFor();
      await withoutPrint();
      await page.keyboard.press("ArrowRight");
      await page.locator('[data-pdf-page="0"] img').waitFor();
      await withoutPrint();
      await page.keyboard.press("ArrowRight");
      await page.locator(".k2-lightbox-text").getByText("Gutter").first().waitFor();
      await withoutPrint();
      // the last file of the series has its print
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await page.locator('.k2-lightbox-image[alt="Facade.png"]').waitFor();
      expect(await offered()).toBe(1);
      await page.evaluate(() => delete document.body.dataset.kept);
      await page.keyboard.press("Control+p");
      expect(await page.evaluate(() => [document.body.dataset.kept, "printed" in document.body.dataset])).toEqual(["1", true]);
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
      // the panel stands beside the picture where there is room for both
      const room = { ...viewport, width: viewport.width - (viewport.width > 1120 ? 316 : 0) };
      const box = await image.boundingBox();
      expect(Math.max(box!.width / room.width, box!.height / room.height)).toBeCloseTo(1, 2);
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

test("in a touch gallery a finger moves an enlarged picture, and steps between pictures that fit", async () => {
  const page = await load({ search: "?gallery", phone: true, width: 390 });
  try {
    await page.getByRole("img", { name: "Front.jpg" }).waitFor();
    for (let n = 0; n < 5; n++) await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await settled(page);
    const across = () => page.locator(".k2-lightbox-picture").evaluate((area) => area.scrollLeft);
    const before = await across();
    if (browserName === "chromium") {
      await swipe(page, [300, 420], [120, 420]);
      await settled(page);
      expect(await across()).toBeGreaterThan(before + 100);
    } else {
      // no touch input there: the viewer leaves the drag to the browser, which moves the picture
      const taken = await page.locator(".k2-lightbox-image").evaluate((image) => {
        const event = new Event("touchmove", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "touches", { value: [{ identifier: 1, target: image, clientX: 120, clientY: 420 }] });
        image.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(taken).toBe(false);
    }
    expect(await page.getByRole("img", { name: "Front.jpg" }).count()).toBe(1);
    await choose(page, "Scale", "Fit page");
    await settled(page);
    await swipe(page, [300, 420], [80, 420]);
    await page.getByRole("img", { name: "Side.jpg" }).waitFor();
  } finally {
    await page.context().close();
  }
});

test("a single photo fills the touch gallery to its last pixel", async () => {
  const page = await load({ search: "?gallery", phone: true, width: 390 });
  try {
    await page.locator(".k2-lightbox-image").waitFor();
    await page.evaluate(() => Reflect.get(window, "keepFirst")());
    await page.locator(".k2-lightbox-strip").waitFor({ state: "detached" });
    await settled(page);
    expect(await page.locator("dialog[data-touch-gallery]").count()).toBe(1);
    expect(await boxOf(page, ".k2-lightbox-main")).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  } finally {
    await page.context().close();
  }
});

describe("the look of the viewer", () => {
  /** What the design fixes: one flat head, the tools in its middle or as a strip, one strip of files. */
  const measure = (page: Page) =>
    page.evaluate(() => {
      const box = (selector: string) => {
        const element = [...document.querySelectorAll(selector)].find((found) => found.getClientRects().length > 0);
        if (!element) return null;
        const { x, y, width, height } = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { x, y, width, height, radius: style.borderTopLeftRadius, shadow: style.boxShadow };
      };
      const tools = document.querySelector(".k2-lightbox-tools");
      const inner = tools
        ? [...tools.children]
            .filter((child) => getComputedStyle(child).position !== "absolute")
            .flatMap((child) => [...(child.getClientRects().length ? [child] : child.children)])
        : [];
      const edges = inner.map((child) => child.getBoundingClientRect());
      return {
        viewer: box("dialog.k2-lightbox")!,
        head: box(".k2-lightbox-head")!,
        name: box(".k2-lightbox-name")!,
        actions: box(".k2-lightbox-actions")!,
        main: box(".k2-lightbox-main")!,
        tools: box(".k2-lightbox-tools"),
        toolsMiddle: edges.length ? (Math.min(...edges.map((edge) => edge.left)) + Math.max(...edges.map((edge) => edge.right))) / 2 : null,
        strip: box(".k2-lightbox-strip"),
      };
    });

  for (const width of [1440, 390])
    test(`${width}: every kind of file has the same flat head and strip, and tools only where there is something to scale`, async () => {
      const phone = width < 1024;
      const page = await load({ width, phone, full: true, search: "?renderers&clip" });
      try {
        const height = phone ? 844 : 900;
        const [headHeight, toolsHeight, stripHeight] = phone ? [49, 50, 53] : [54, 44, 57];
        let first: Awaited<ReturnType<typeof measure>> | undefined;
        for (const [file, tools, drawn] of [
          ["Garden-north-side.jpg", true, '[data-state="ready"] .k2-lightbox-image'],
          ["Quarterly-report-of-the-northern-region-2026.pdf", true, ".k2-lightbox-pdf[data-drawn]"],
          ["Meeting-notes.md", false, ".k2-lightbox-text h1"],
          ["Site-visit.webm", false, ".k2-lightbox-video[data-sized]"],
          ["Archive.zip", false, ".k2-lightbox-notice"],
        ] as const) {
          await page.locator(`.k2-lightbox-thumb[data-k2-tip="${file}"]`).click();
          await page.locator(drawn).waitFor();
          await settled(page);
          const now = await measure(page);
          first ??= now;
          // the head: flat, across the whole width, and in one line with its commands
          expect([now.head.x, now.head.y, now.head.width, now.head.height]).toEqual([0, 0, width, headHeight]);
          for (const part of [now.head, now.actions, now.main, now.strip!, ...(now.tools ? [now.tools] : [])]) {
            expect(part.radius).toBe("0px");
            expect(part.shadow).toBe("none");
          }
          expect(now.actions.y).toBeGreaterThanOrEqual(0);
          expect(now.actions.y + now.actions.height).toBeLessThanOrEqual(headHeight);
          expect(now.name.x + now.name.width).toBeLessThanOrEqual(now.actions.x + 1);
          // the files: one strip at the very bottom, the only one on a wide screen
          expect([now.strip!.x, now.strip!.width]).toEqual([0, width]);
          expect(Math.round(now.strip!.height)).toBe(stripHeight);
          expect(Math.round(now.strip!.y + now.strip!.height)).toBe(height);
          // nothing moves from file to file
          expect(now.strip).toEqual(first.strip);
          expect(now.head).toEqual(first.head);
          expect(now.actions.x + now.actions.width).toBe(first.actions.x + first.actions.width);
          if (!tools) {
            expect(now.tools).toBeNull();
            expect(Math.round(now.main.y + now.main.height)).toBe(Math.round(now.strip!.y));
            continue;
          }
          expect(now.tools!.height).toBe(toolsHeight);
          // in the head the group stands in the middle with its margins, in the strip its controls do
          const middle = phone ? now.toolsMiddle! : now.tools!.x + now.tools!.width / 2;
          expect(Math.abs(middle - width / 2)).toBeLessThanOrEqual(1.5);
          if (phone) {
            // the tools: a strip of their own between the file and the files
            expect([now.tools!.x, now.tools!.width]).toEqual([0, width]);
            expect(Math.round(now.tools!.y + now.tools!.height)).toBe(Math.round(now.strip!.y));
            expect(Math.round(now.main.y + now.main.height)).toBe(Math.round(now.tools!.y));
          } else {
            // the tools: in the head, so the file reaches down to the only strip
            expect(now.tools!.y + now.tools!.height).toBeLessThanOrEqual(headHeight);
            expect(Math.round(now.main.y + now.main.height)).toBe(Math.round(now.strip!.y));
          }
        }
      } finally {
        await page.context().close();
      }
    });

  test("one file has no strip and its name opens no list; a text alone has no bar at all below the head", async () => {
    const page = await load({ width: 390, phone: true });
    try {
      await page.locator(".k2-lightbox-image").waitFor();
      await page.evaluate(() => Reflect.get(window, "keepFirst")());
      await settled(page);
      const single = await measure(page);
      expect(single.strip).toBeNull();
      expect(await page.locator(".k2-lightbox-name button").count()).toBe(0);
      expect(Math.round(single.tools!.y + single.tools!.height)).toBe(844);
      await page.goto(`${origin}?offer`);
      await page.getByRole("button", { name: "View files" }).click();
      await page.locator(".k2-lightbox-grid").waitFor();
      const table = await measure(page);
      expect([table.strip, table.tools]).toEqual([null, null]);
      expect(Math.round(table.main.y + table.main.height)).toBe(844);
    } finally {
      await page.context().close();
    }
  });

  for (const width of [1440, 390])
    test(`${width}: the blue frame of the shown file lies over its small picture`, async () => {
      const page = await load({ width, phone: width < 1024 });
      try {
        await page.locator(".k2-lightbox-image").waitFor();
        const thumb = page.locator('.k2-lightbox-thumb[aria-current="true"]');
        expect(await thumb.locator("img").count()).toBe(1);
        const png = (await thumb.screenshot()).toString("base64");
        // from the middle of each edge inwards: within 6 px the frame is painted and nothing covers it (the small picture
        // may stand on half a pixel, so the picture of it starts beside it)
        const edges = await page.evaluate(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          const [right, bottom] = [canvas.width - 1, canvas.height - 1];
          const framed = (x: number, y: number) => {
            const [red, green, blue] = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
            return blue! > 200 && red! < 110 && green! < 150;
          };
          const inwards = [0, 1, 2, 3, 4, 5];
          return {
            left: inwards.some((n) => framed(n, bottom / 2)),
            right: inwards.some((n) => framed(right - n, bottom / 2)),
            top: inwards.some((n) => framed(right / 2, n)),
            bottom: inwards.some((n) => framed(right / 2, bottom - n)),
          };
        }, png);
        expect(edges).toEqual({ left: true, right: true, top: true, bottom: true });
      } finally {
        await page.context().close();
      }
    });

  for (const width of [1440, 390])
    test(`${width}: nothing moves while a PDF loads and when its tools appear`, async () => {
      let answer = () => {};
      const hold = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const page = await load({ width, phone: width < 1024, search: "?index=1", hold });
      try {
        await page.locator(".k2-lightbox-placeholder").waitFor();
        expect(await page.locator(".k2-lightbox-placeholder").innerText()).toContain("Loading file");
        const places = () =>
          page.evaluate(() =>
            [
              ...document.querySelectorAll(
                ".k2-lightbox-head, .k2-lightbox-main, .k2-lightbox-tools, .k2-lightbox-strip, .k2-lightbox-head .k2-btn",
              ),
            ]
              .filter((element) => !element.closest(".k2-lightbox-scale"))
              .map((element) => {
                const { x, y, width, height } = element.getBoundingClientRect();
                return [element.getAttribute("aria-label") ?? element.className, x, y, width, height];
              }),
          );
        const before = await places();
        answer();
        await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
        await settled(page);
        expect(await places()).toEqual(before);
      } finally {
        await page.context().close();
      }
    });

  test("a long name yields to the commands at every width and keeps them all in view", async () => {
    const page = await load({ search: "?index=1" });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      for (const width of [1440, 1000, 881, 880, 600, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        await settled(page);
        const { name: title, actions, tools } = await measure(page);
        expect(actions.x + actions.width).toBeLessThanOrEqual(width);
        expect(title.width).toBeGreaterThan(40);
        expect(title.x + title.width).toBeLessThanOrEqual((width > 880 ? tools!.x : actions.x) + 1);
        const inside = await page
          .locator(".k2-lightbox-head .k2-btn, .k2-lightbox-tools .k2-btn")
          .evaluateAll((all) =>
            all.every(
              (element) =>
                !element.getClientRects().length || element.getBoundingClientRect().right <= document.documentElement.clientWidth,
            ),
          );
        expect(inside).toBe(true);
      }
    } finally {
      await page.context().close();
    }
  });

  test("a table reads like one: numbers at the end, a strong first row, columns by their content, the chosen axis and the rows counted", async () => {
    const page = await load({ search: "?offer" });
    try {
      const cell = (at: string) => page.locator(`.k2-lightbox-grid [data-cell="${at}"]`);
      await cell("0:0").waitFor();
      const look = (at: string) =>
        cell(at).evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            align: style.textAlign,
            weight: Number(style.fontWeight),
            width: element.getBoundingClientRect().width,
            clipped: element.scrollWidth > element.clientWidth,
          };
        });
      expect((await look("1:1")).align).toBe("end");
      expect((await look("2:1")).align).toBe("end");
      expect((await look("3:1")).align).toBe("start");
      expect((await look("0:0")).weight).toBeGreaterThanOrEqual(600);
      expect((await look("0:1")).weight).toBeLessThan(600);
      // the long remark widens its column and is read in full; a short column keeps the least width
      expect((await look("3:1")).clipped).toBe(false);
      expect((await look("3:1")).width).toBeGreaterThan(200);
      expect((await look("0:1")).width).toBeLessThanOrEqual(121);
      expect(await page.locator(".k2-lightbox-facts").innerText()).toContain("3 rows · 4 columns");
      await cell("2:1").click();
      expect(await page.locator(".k2-lightbox-grid th[data-axis]").allInnerTexts()).toEqual(["C", "2"]);
    } finally {
      await page.context().close();
    }
  });

  test("a video has its own ratio and an audio file its sign, its name and the player", async () => {
    const page = await load({ search: "?index=3&clip" });
    try {
      await page.locator(".k2-lightbox-video[data-sized]").waitFor();
      const video = await boxOf(page, ".k2-lightbox-video");
      expect(Math.round(video.width)).toBe(980);
      expect(video.width / video.height).toBeCloseTo(320 / 180, 1);
      await page.goto(`${origin}?tone`);
      await page.getByRole("button", { name: "View files" }).click();
      const audio = page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-audio');
      await audio.waitFor();
      expect(await audio.locator("> span").innerText()).toBe("Tone.wav");
      expect(await audio.locator("audio").getAttribute("src")).toBe("/tone.wav");
      expect((await boxOf(page, ".k2-lightbox-audio > .k2-icon")).height).toBe(64);
    } finally {
      await page.context().close();
    }
  });

  test("an embedded viewer in a narrow pane has its tools as one strip below, and fills the screen on demand", async () => {
    const page = await load({ search: "?embedded", width: 800 });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      const inline = await measure(page);
      expect([inline.tools!.x, inline.tools!.width]).toEqual([inline.viewer.x, inline.viewer.width]);
      expect(Math.round(inline.tools!.y + inline.tools!.height)).toBe(Math.round(inline.viewer.y + inline.viewer.height));
      expect([inline.tools!.radius, inline.tools!.shadow, inline.strip]).toEqual(["0px", "none", null]);
      expect(await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Close" }).count()).toBe(0);
      await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Full screen" }).click();
      await settled(page);
      const full = await measure(page);
      expect([full.viewer.x, full.viewer.y, full.viewer.width, full.viewer.height]).toEqual([0, 0, 800, 900]);
      await page.keyboard.press("Escape");
      await settled(page);
      expect((await measure(page)).viewer).toEqual(inline.viewer);
    } finally {
      await page.context().close();
    }
  });
});

describe("the functions of the viewer", () => {
  /** Two fingers on the stage that move apart; both engines read the same events. */
  const pinch = (page: Page, from: number, to: number) =>
    page.locator(".k2-lightbox-stage").evaluate(
      (stage, [from, to]) => {
        const box = stage.getBoundingClientRect();
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        const send = (type: string, apart: number | null) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          const touches =
            apart === null ? [] : [-1, 1].map((side) => ({ identifier: side, target: stage, clientX: x + (side * apart) / 2, clientY: y }));
          Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: touches } });
          stage.dispatchEvent(event);
        };
        send("touchstart", from!);
        send("touchmove", to!);
        send("touchend", null);
      },
      [from, to],
    );
  const wheel = (page: Page, turned: number) =>
    page.locator(".k2-lightbox-stage").evaluate((stage, deltaY) => {
      const box = stage.getBoundingClientRect();
      const event = new WheelEvent("wheel", {
        deltaY,
        ctrlKey: true,
        clientX: box.x + box.width / 2,
        clientY: box.y + box.height / 2,
        bubbles: true,
        cancelable: true,
      });
      stage.dispatchEvent(event);
      return event.defaultPrevented;
    }, turned);

  for (const [kind, index, drawn, sized] of [
    ["a picture", 0, ".k2-lightbox-image", ".k2-lightbox-image"],
    ["a PDF", 1, ".k2-lightbox-pdf[data-drawn]", '[data-pdf-page="0"]'],
  ] as const)
    test(`${kind} scales with the buttons, the menu, the keys, the wheel and two fingers, and turns`, async () => {
      const page = await load({ search: `?index=${index}` });
      try {
        await page.locator(drawn).waitFor();
        const width = async () => (await boxOf(page, sized)).width;
        await choose(page, "Scale", "100 %");
        expect(await percent(page)).toBe("100 %");
        const natural = await width();
        const scaled = async (value: number) => {
          await settled(page);
          expect(await percent(page)).toBe(`${Math.round(value * 100)} %`);
          expect(Math.abs((await width()) - natural * value)).toBeLessThanOrEqual(2);
        };
        await page.getByRole("button", { name: "Zoom in" }).click();
        await scaled(1.2);
        await page.getByRole("button", { name: "Zoom out" }).click();
        await scaled(1);
        await page.keyboard.press("+");
        await scaled(1.2);
        await page.keyboard.press("-");
        await scaled(1);
        await page.keyboard.press("+");
        await page.keyboard.press("0");
        await scaled(1);
        await choose(page, "Scale", "50 %");
        await scaled(0.5);
        await pinch(page, 100, 200);
        await scaled(1);
        // one notch of the wheel with Ctrl is one step, and the page itself does not scale
        expect(await wheel(page, -18)).toBe(true);
        await scaled(1.2);
        await wheel(page, 18);
        await scaled(1);
        // whole page, then the width: the page of the document or the picture touches its view
        await choose(page, "Scale", "Fit page");
        const whole = await boxOf(page, sized);
        const view = await boxOf(page, ".k2-lightbox-main");
        expect(whole.height).toBeLessThanOrEqual(view.height);
        await page.getByRole("button", { name: "Fit width" }).click();
        await settled(page);
        expect(await width()).toBeGreaterThan(view.width - 260);
        await page.getByRole("button", { name: "Rotate clockwise" }).click();
        await settled(page);
        const turned = await boxOf(page, sized);
        const before = await page.locator(sized).evaluate((element) => element.isConnected);
        expect(before).toBe(true);
        await page.keyboard.press("r");
        await page.keyboard.press("r");
        await page.keyboard.press("r");
        await settled(page);
        const back = await boxOf(page, sized);
        expect(turned.width / turned.height).toBeCloseTo(back.height / back.width, 1);
      } finally {
        await page.context().close();
      }
    });

  test("a PDF goes to a page by number, by its small picture, and to the first and last page from the menu", async () => {
    const page = await load({ search: "?index=1" });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      const jump = page.locator(".k2-lightbox-jump");
      const at = (n: number) =>
        page.waitForFunction((value) => document.querySelector<HTMLInputElement>(".k2-lightbox-jump")?.value === value, String(n));
      // a wide viewer opens the panel with the small pages by itself; the shown page has a frame
      expect(await page.locator(".k2-lightbox-pages button").count()).toBe(4);
      await jump.fill("3");
      await jump.press("Enter");
      await at(3);
      await page.waitForFunction(
        () => document.querySelector('.k2-lightbox-pages [aria-current="page"]')?.getAttribute("data-page") === "2",
      );
      const frame = await page
        .locator(".k2-lightbox-pages [aria-current] span")
        .evaluate((element) => [getComputedStyle(element).outlineStyle, getComputedStyle(element).outlineWidth]);
      expect(frame).toEqual(["solid", "2px"]);
      await choose(page, "More actions", "First page");
      await at(1);
      await choose(page, "More actions", "Last page");
      await at(4);
      await page.locator('.k2-lightbox-pages [data-page="1"]').click();
      await at(2);
      // Escape leaves the field and puts the number back; only the next one closes
      await jump.fill("9");
      await jump.press("Escape");
      expect(await jump.inputValue()).toBe("2");
      expect(await page.locator("dialog.k2-lightbox[open]").count()).toBe(1);
      await page.keyboard.press("Escape");
      await page.locator("dialog.k2-lightbox").waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  });

  test("the search counts its matches, steps both ways, says when there are none, and closes before the viewer", async () => {
    const page = await load({ search: "?index=1" });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      await page.waitForFunction(
        () => [...document.querySelectorAll(".k2-lightbox-pdf-text")].filter((layer) => layer.textContent?.includes("Line 1")).length === 4,
      );
      await page.getByRole("button", { name: "Find in document" }).click();
      const status = page.locator(".k2-lightbox-search [role=status]");
      await page.getByRole("searchbox").fill("Line 1 of page");
      const says = (text: string) =>
        page.waitForFunction((value) => document.querySelector(".k2-lightbox-search [role=status]")?.textContent === value, text);
      await says("1 / 4");
      await page.getByRole("button", { name: "Next match" }).click();
      await says("2 / 4");
      await page.getByRole("button", { name: "Previous match" }).click();
      await page.getByRole("button", { name: "Previous match" }).click();
      await says("4 / 4");
      expect(await marked(page)).toBe("Line 1 of page");
      await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".k2-lightbox-jump")?.value === "4");
      await page.getByRole("searchbox").fill("nowhere");
      await says("No matches");
      await page.keyboard.press("Escape");
      await status.waitFor({ state: "detached" });
      expect(await page.locator("dialog.k2-lightbox[open]").count()).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("a protected PDF says so and opens in the browser's own viewer, which asks for the password", async () => {
    const page = await load({ search: "?locked" });
    try {
      const notice = page.getByRole("alert");
      await notice.getByText("Protected PDF").waitFor();
      expect(await notice.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/locked.pdf");
      await page.evaluate(() => {
        window.open = (url) => {
          document.body.dataset.opened = String(url);
          return null;
        };
      });
      // the head and the notice open the same file
      await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open in new tab" }).click();
      const fromHead = await page.evaluate(() => document.body.dataset.opened);
      await notice.getByRole("button", { name: "Open in new tab" }).click();
      expect(await page.evaluate(() => document.body.dataset.opened)).toBe(fromHead);
      const opened = await page.evaluate(async () => (await (await fetch(document.body.dataset.opened!)).blob()).size);
      expect(opened).toBe(locked.length);
    } finally {
      await page.context().close();
    }
  });

  test("a PDF and a sound open in a new tab; a PDF prints and downloads from the head", async () => {
    const page = await load({ search: "?tone&index=1" });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      await page.evaluate(() => {
        const opened: string[] = [];
        Object.assign(window, { opened });
        window.open = (url, target, features) => {
          opened.push([url, target, features].join(" "));
          return null;
        };
      });
      const head = page.locator(".k2-lightbox-actions");
      expect(await head.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/doc.pdf");
      expect(await head.getByRole("button", { name: "Print" }).isEnabled()).toBe(true);
      await head.getByRole("button", { name: "Open in new tab" }).click();
      await page.locator('.k2-lightbox-thumb[data-k2-tip="Tone.wav"]').click();
      await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-audio').waitFor();
      await head.getByRole("button", { name: "Open in new tab" }).click();
      const opened = await page.evaluate(() => Reflect.get(window, "opened") as string[]);
      expect(opened[0]).toMatch(/^blob:.* _blank noopener$/);
      expect(opened[1]).toBe("/tone.wav _blank noopener");
    } finally {
      await page.context().close();
    }
  });

  test("the panel takes its width from the pages, which keep the fit they opened with", async () => {
    const page = await load({ search: "?index=1", width: 960 });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      await settled(page);
      const scale = async () => Number.parseInt((await percent(page)) ?? "", 10);
      // the widest page, one on its side, stands in view as a whole
      const opened = await scale();
      expect(opened).toBeLessThan(100);
      const panel = page.getByRole("button", { name: "Details", exact: true });
      await panel.click();
      await settled(page);
      expect(await scale()).toBeLessThan(opened);
      expect(await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollWidth - area.clientWidth)).toBe(0);
      await panel.click();
      await settled(page);
      expect(await scale()).toBe(opened);
    } finally {
      await page.context().close();
    }
  });

  test("a text scales with the keys alone, and 0 gives it its size back", async () => {
    const page = await load({ search: "?renderers&index=2", full: true });
    try {
      const heading = ".k2-lightbox-text h1";
      await page.locator(heading).waitFor();
      await settled(page);
      expect(await page.locator(".k2-lightbox-tools").count()).toBe(0);
      const height = async () => {
        await settled(page);
        return (await boxOf(page, heading)).height;
      };
      const own = await height();
      await page.keyboard.press("+");
      expect((await height()) / own).toBeCloseTo(1.2, 1);
      await page.keyboard.press("-");
      await page.keyboard.press("-");
      expect((await height()) / own).toBeCloseTo(1 / 1.2, 1);
      await page.keyboard.press("0");
      expect(await height()).toBe(own);
    } finally {
      await page.context().close();
    }
  });

  test("a resolved address is asked for again when the file opens in a tab, which keeps no way back", async () => {
    const page = await load({ search: "?index=3&clip" });
    try {
      await page.locator(".k2-lightbox-video[data-sized]").waitFor();
      await page.context().route(`${origin}clip.webm?n=1`, (route) => route.fulfill({ body: "fresh", contentType: "text/plain" }));
      const opened = page.context().waitForEvent("page");
      await page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open in new tab" }).click();
      const tab = await opened;
      await tab.waitForURL(`${origin}clip.webm?n=1`);
      expect(await tab.evaluate(() => window.opener)).toBeNull();
    } finally {
      await page.context().close();
    }
  });

  test("a picture the page holds as data opens in a tab as a copy; data that could run scripts does not", async () => {
    const page = await load({ search: "?held" });
    try {
      const button = page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open in new tab" });
      await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-image').waitFor();
      const opened = page.context().waitForEvent("page");
      await button.click();
      const tab = await opened;
      await tab.waitForURL(/^blob:/);
      await tab.waitForFunction(() => document.images[0]?.naturalWidth === 1);
      // the bytes are here already, so the file is not read again
      expect(await page.evaluate(() => Reflect.get(window, "renewed"))).toBe(1);
      await page.locator('.k2-lightbox-thumb[data-k2-tip="Sketch.png"]').click();
      await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-image').waitFor();
      expect(await button.isDisabled()).toBe(true);
      // a file its server only offers as a download has no such button at all
      await page.locator('.k2-lightbox-thumb[data-k2-tip="Voice.wav"]').click();
      await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-audio').waitFor();
      expect(await button.count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  test("a file that can be an SVG by its path, name or type gets no tab, whatever follows a # or a ?", async () => {
    const names = [
      "drawing.svg",
      "drawing.SVG#1",
      "drawing.svg?token=1",
      "drawing.svg#a.png",
      "drawing.svg?name=a.png",
      "drawing.SVG?x=1.webp",
      "drawing.svg#1.png?2",
      "folder/drawing.svg?next=/a.png",
      "Drawings #1/drawing.svg",
    ];
    const kept: LightboxItem[] = [
      ...names.map((name) => ({ name })),
      ...names.map((path) => ({ name: "Drawing", file: { path } })),
      ...[...names, "drawing.svg#1.2"].map((path) => ({ name: "Drawing", file: { path, mediaType: "image/png" } })),
      ...names.map((path) => ({ name: "Drawing", file: { path, mediaType: "application/octet-stream" } })),
      ...["image/svg+xml", "Image/SVG+XML; charset=utf-8"].map((mediaType) => ({ name: "Drawing", file: { path: "blob/42", mediaType } })),
    ];
    // a picture made of an SVG, and names that only have a # or the letters
    const opened: LightboxItem[] = [
      { name: "Logo.svg", file: { path: "Logo.svg.png" } },
      { name: "Meadow #1.png" },
      { name: "Drawing", file: { path: "svg #1/Offer svg?.png" } },
    ];
    const items = [...kept, ...opened];
    const page = await load({ search: `?drawings=${encodeURIComponent(JSON.stringify(items))}` });
    try {
      const button = page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open in new tab" });
      const offered: string[] = [];
      for (const [at, { name, file }] of items.entries()) {
        await page.evaluate((next) => (Reflect.get(window, "showFile") as (index: number) => void)(next), at);
        await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-image').waitFor();
        if (await button.count()) offered.push(file?.path ?? name);
      }
      expect(offered).toEqual(["Logo.svg.png", "Meadow #1.png", "svg #1/Offer svg?.png"]);
    } finally {
      await page.context().close();
    }
  });

  test("a tab that cannot open closes again, and the viewer says why until the next press", async () => {
    const page = await load({ search: "?once" });
    try {
      await page.locator('.k2-lightbox-content[data-state="ready"] .k2-lightbox-audio').waitFor();
      const button = page.locator(".k2-lightbox-actions").getByRole("button", { name: "Open in new tab" });
      const opened = page.context().waitForEvent("page");
      await button.click();
      const tab = await opened;
      if (!tab.isClosed()) await tab.waitForEvent("close");
      const message = page.getByRole("alert");
      expect(await message.innerText()).toBe("The file could not be opened in a new tab. Try again.");
      // a press on the message keeps it and the viewer
      await message.click();
      expect(await message.count()).toBe(1);
      await page.evaluate(() => {
        window.open = () => null;
      });
      await button.click();
      await message.getByText("The browser blocked the new tab.").waitFor();
      await page.locator(".k2-lightbox-name").click();
      await message.waitFor({ state: "detached" });
      expect(await page.locator("dialog.k2-lightbox[open]").count()).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("a command that destroys stands in red at the end of the menu, after a line", async () => {
    const page = await load({ search: "?danger" });
    try {
      for (const [file, drawn, before] of [
        ["Garden-north-side.jpg", ".k2-lightbox-image", "Download"],
        ["Quarterly-report-of-the-northern-region-2026.pdf", ".k2-lightbox-pdf[data-drawn]", "Last page"],
      ] as const) {
        await page.locator(`.k2-lightbox-thumb[data-k2-tip="${file}"]`).click();
        await page.locator(drawn).waitFor();
        await page.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
        const last = page.getByRole("menuitem").last();
        await last.waitFor();
        expect((await page.getByRole("menuitem").allInnerTexts()).slice(-2)).toEqual([before, "Delete"]);
        expect(await last.getAttribute("data-danger")).toBe("");
        expect(await last.evaluate((entry) => entry.previousElementSibling?.className)).toBe("k2-msep");
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "detached" });
      }
      await choose(page, "More actions", "Delete");
      expect(await page.evaluate(() => Reflect.get(window, "done"))).toEqual(["delete"]);
    } finally {
      await page.context().close();
    }
  });

  test("an open menu has the keys before the focus reaches it: Escape closes the menu alone, not the search and not the viewer", async () => {
    const page = await load({ search: "?index=1" });
    try {
      await page.locator(".k2-lightbox-pdf[data-drawn]").waitFor();
      const file = await name(page);
      await page.getByRole("button", { name: "Find in document" }).click();
      await page.getByRole("searchbox").waitFor();
      const more = page.locator('.k2-lightbox-actions [aria-haspopup="menu"]');
      await more.click();
      await page.getByRole("menuitem").last().waitFor();
      // a pressed menu shows a moment before it takes the focus; a key in between lands on its button
      await more.evaluate((button) => {
        for (const key of ["ArrowRight", "Escape"])
          button.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(await page.locator("dialog.k2-lightbox[open]").count()).toBe(1);
      expect(await name(page)).toBe(file);
      expect(await page.getByRole("searchbox").count()).toBe(1);
      // without a menu the next Escape is the search's, the one after it the viewer's
      await page.keyboard.press("Escape");
      await page.getByRole("searchbox").waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await page.locator("dialog.k2-lightbox").waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  });

  test("the name and the counter open the list of files, and choosing one shows it", async () => {
    const page = await load();
    try {
      await page.locator(".k2-lightbox-image").waitFor();
      await page.getByRole("button", { name: "Switch file: Garden-north-side.jpg", exact: true }).click();
      expect(await page.locator('[role="menuitemradio"][aria-checked="true"]').innerText()).toBe("Garden-north-side.jpg");
      await pick(page, "Archive.zip");
      expect(await name(page)).toBe("Archive.zip");
      await page.locator(".k2-lightbox-count button").click();
      await pick(page, "Facade.png");
      expect(await name(page)).toBe("Facade.png");
    } finally {
      await page.context().close();
    }
  });

  test("the phone's back gesture asks the dialog to close, once", async () => {
    const page = await load({ width: 390, phone: true });
    try {
      await page.locator(".k2-lightbox-image").waitFor();
      // Android sends the back gesture to the open dialog as its cancel event
      await page.locator("dialog.k2-lightbox").evaluate((dialog) => dialog.dispatchEvent(new Event("cancel", { cancelable: true })));
      await page.locator("dialog.k2-lightbox").waitFor({ state: "detached" });
      expect(await page.evaluate(() => Reflect.get(window, "lightboxClosed"))).toBe(1);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("View files");
    } finally {
      await page.context().close();
    }
  });
});

// #7032: the viewer draws its dialog in place, so inside an application's form its fields belong to that form.
describe("a form around the viewer hears nothing of it", () => {
  /** Enter on the control, with the real keyboard. */
  const enter = async (page: Page, control: Locator, key = "Enter") => {
    await control.focus();
    await page.keyboard.press(key);
  };
  const submits = (page: Page) => page.evaluate(() => Reflect.get(window, "submitted") as number);
  /** Every field that is there now, also one added later, and no button that would submit. */
  const sweep = async (page: Page) => {
    for (const field of await page.locator(".k2-lightbox input:visible").all()) await enter(page, field);
    expect(await page.locator(".k2-lightbox button:not([type=button])").count()).toBe(0);
  };
  const stub = (page: Page) =>
    page.evaluate(() => {
      window.print = () => {};
      window.open = () => null;
    });

  for (const search of ["?form&index=1", "?form&embedded"]) {
    test(`the fields and buttons of a PDF with ${search}`, async () => {
      const page = await load({ search });
      try {
        await stub(page);
        await page.locator('[data-pdf-page="0"] img').waitFor();
        const button = (name: string) => page.locator(".k2-lightbox").getByRole("button", { name, exact: true }).first();
        const press = async (name: string) => enter(page, button(name));
        const from = async (menu: string, entry: string) => {
          await enter(page, page.locator(".k2-lightbox").getByRole("button", { name: menu }).first());
          await enter(
            page,
            page
              .getByRole("menuitem", { name: entry })
              .or(page.getByRole("menuitemradio", { name: entry }))
              .first(),
          );
          await page.getByRole("menu").waitFor({ state: "detached" });
        };
        const jumped = () => page.locator(".k2-lightbox-jump").inputValue();

        await press("Find in document");
        const query = page.getByRole("searchbox");
        await query.fill("Line");
        const found = page.locator(".k2-lightbox-search [role=status]");
        await found.filter({ hasText: /^1 \/ / }).waitFor();
        await enter(page, query);
        await found.filter({ hasText: /^2 \/ / }).waitFor();
        await enter(page, query, "Shift+Enter");
        await found.filter({ hasText: /^1 \/ / }).waitFor();
        await sweep(page);
        // the search of the issue, before anything else is pressed
        expect(await submits(page)).toBe(0);
        await press("Next match");
        await press("Previous match");
        await press("Close search");

        await page.locator(".k2-lightbox-jump").fill("3");
        await enter(page, page.locator(".k2-lightbox-jump"));
        expect(await jumped()).toBe("3");

        // the panel: open beside a wide overlay already, closed in a pane
        await press("Details");
        if (!(await page.locator(".k2-lightbox-pages").count())) await press("Details");
        await enter(page, page.locator('.k2-lightbox-pages [data-page="1"]'));
        expect(await jumped()).toBe("2");
        await enter(page, page.getByRole("tab", { name: "Details" }));
        await press("Close details");
        const before = await percent(page);
        await press("Zoom in");
        expect(await percent(page)).not.toBe(before);
        await press("Zoom out");
        await enter(page, page.locator(".k2-lightbox-scale button"));
        await enter(page, page.getByRole("menuitem", { name: "Fit width" }));
        await page.getByRole("menu").waitFor({ state: "detached" });
        await press("Fit width");
        await press("Rotate clockwise");
        await press("Print");
        await from("More actions", "Last page");
        expect(await jumped()).toBe("4");
        await press("Open in new tab");
        await enter(page, page.locator(".k2-lightbox-download a"));
        if (search.includes("embedded")) {
          await press("Full screen");
          await sweep(page);
          await press("Restore size");
        } else {
          await press("Open");
          expect(await page.evaluate(() => Reflect.get(window, "done"))).toContain("open");
          // the other files: the arrows, the film strip and both menus of the files
          await press("Next file");
          await press("Previous file");
          await enter(page, page.locator(".k2-lightbox-thumb").first());
          await from("Switch file", "Facade.png");
          await enter(page, page.locator(".k2-lightbox-count button"));
          await enter(page, page.getByRole("menuitemradio").first());
          await press("Close");
          await page.locator(".k2-lightbox").waitFor({ state: "detached" });
        }
        expect(await submits(page)).toBe(0);
      } finally {
        await page.context().close();
      }
    });
  }

  test("the separator, encoding, cells and sheets of a table", async () => {
    for (const search of ["?form&offer", "?form&xlsx"]) {
      const page = await load({ search });
      try {
        const cell = page.locator(".k2-lightbox-grid td button").first();
        await cell.waitFor();
        await enter(page, cell);
        if (search.includes("offer"))
          for (const [menu, entry] of [
            [/Delimiter/, "Semicolon"],
            [/Encoding/, "UTF-8"],
          ] as const) {
            await enter(page, page.getByRole("button", { name: menu }));
            await enter(page, page.getByRole("menuitemradio", { name: entry }));
            await page.getByRole("menu").waitFor({ state: "detached" });
          }
        else {
          await enter(page, page.locator(".k2-lightbox-sheets button").first());
          await enter(page, page.getByRole("button", { name: "Pine", exact: true }));
          await page.getByRole("table", { name: "Pine" }).waitFor();
        }
        await sweep(page);
        expect(await submits(page)).toBe(0);
      } finally {
        await page.context().close();
      }
    }
  });

  test("a form of the content submits with Enter, and only that one hears it", async () => {
    const page = await load({ search: "?form&ownForm" });
    try {
      const own = () => page.evaluate(() => Reflect.get(window, "ownSubmitted") as number);
      await enter(page, page.getByRole("textbox", { name: "Own field" }));
      await enter(page, page.getByRole("button", { name: "Send own" }));
      expect(await own()).toBe(2);
      await enter(page, page.getByRole("textbox", { name: "Loose field" }));
      await enter(page, page.getByRole("textbox", { name: "Named field" }));
      expect(await submits(page)).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  test("the Enter that opens the viewer does not reach the form", async () => {
    const page = await load({ search: "?form&index=1", byKey: true });
    try {
      await page.locator('[data-pdf-page="0"] img').waitFor();
      expect(await submits(page)).toBe(0);
    } finally {
      await page.context().close();
    }
  });
});
