import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { files } from "@k2b/stdlib/browser";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../test/browser";
import { pdfFixture } from "../../test/pdf-fixture";
import { toneFixture } from "../../test/tone-fixture";

// #7013: the panel on the right of the Lightbox, with the pages of a PDF, the sheets or settings of a table, and the
// details of every file. The fixture opens a folder of mixed files from the shipped browser build. All files and names
// are made up here. `LIGHTBOX_SHOTS=<dir>` keeps pictures of the panel at 1440 and 390 px.
const ui = resolve(import.meta.dir, "../..");
const v2Css = readFileSync(resolve(ui, "dist/v2.css"), "utf8");
const origin = "http://k2-lightbox-panel.test/";
const icons = readFileSync(resolve(ui, "dist/tabler.css"), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, `url($1${origin}`);
const entry = resolve(import.meta.dir, "lightbox-panel.fixture.ts");
const result = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
    import { createSignal, Show } from "solid-js";
    import { createComponent, render } from "solid-js/web";
    import { Button, Lightbox, Text } from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
    import { LocaleProvider } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
    const query = new URLSearchParams(location.search);
    const [author, setAuthor] = createSignal();
    window.arrive = () => setAuthor("Mira Sol");
    window.viewerClosed = 0;
    const link = () => createComponent(Text, { href: "#folder", children: "Projects / Farm shop" });
    const facts = query.get("lang") === "de"
      ? [{ label: "Geändert", value: "18. Dezember 2026 um 09:12", icon: "ti ti-calendar" },
         { label: "Geändert von", value: "Mira Sol", icon: "ti ti-pencil" },
         { label: "Ort", value: "Projekte / Hofladen", icon: "ti ti-folder" }]
      : [{ label: "Changed", value: "December 18, 2026 at 9:12 AM", icon: "ti ti-calendar" },
         { label: "Changed by", get value() { return author(); }, icon: "ti ti-pencil" },
         { label: "Folder", value: link, icon: "ti ti-folder" }];
    const preview = async (signal) => (await fetch("/converted.pdf", { signal })).blob();
    const [changed, setChanged] = createSignal();
    const [place, setPlace] = createSignal();
    window.arriveAtPlaces = () => { setChanged("December 18, 2026"); setPlace("Projects / Farm shop"); };
    const heading = { label: "Changed on Friday, 09:12", value: "December 18, 2026", icon: "ti ti-calendar", place: "heading" };
    const foot = { label: "Folder", value: "Projects / Farm shop", icon: "ti ti-folder", place: "foot" };
    const by = { label: "Changed by", value: "Mira Sol", icon: "ti ti-pencil" };
    const placed = [by, foot, heading];
    const archive = (name, facts) => ({ name, file: { path: name, size: 12582912 }, facts });
    const folder = {
      offer: { name: "Offer.pdf", src: "/offer.pdf", file: { path: "Offer.pdf", size: 7 }, facts },
      sheets: { name: "Calculation.xlsx", src: "/calculation.xlsx", facts },
      prices: { name: "Prices.csv", src: "/prices.csv", file: { path: "Prices.csv", size: 7 }, facts },
      photo: { name: "Meadow.png", src: "/meadow.png", file: { path: "Meadow.png", size: 2516582 }, facts },
      archive: { name: "Archive.zip", file: { path: "Archive.zip", size: 12582912 }, facts },
      letter: { name: "Letter.pdf", src: "/letter.pdf" },
      minutes: { name: "Minutes.docx", preview, file: { path: "Minutes.docx", size: 20480 } },
      clip: { name: "Visit.webm", src: "/visit.webm" },
      tone: { name: "Signal.wav", src: "/signal.wav" },
      broken: { name: "Broken.pdf", src: "/missing.pdf", file: { path: "Broken.pdf", size: 4096 } },
      sketch: { name: "Sketch.svg", src: "/sketch.svg" },
      contract: { name: "Contract.pdf", src: "/contract.pdf" },
      book: { name: "Ledger.pdf", src: "/ledger.pdf" },
      stock: { name: "Stock.xlsx", src: "/stock.xlsx" },
      register: { name: "Register.xlsx", src: "/register.xlsx" },
      latin: { name: "Furniture.csv", src: "/furniture.csv" },
      words: { name: "Typed.csv", load: async () => ({ encoding: "utf8", mediaType: "text/csv", content: "a;b\\n1;2" }), file: { path: "Typed.csv", size: 999 } },
      stand: { name: "Plan.pdf", file: { path: "Plan.pdf.png", mediaType: "image/png" }, src: "/meadow.png" },
      own: { name: "Meadow.webp", file: { path: "Meadow.webp.webp", mediaType: "image/webp", size: 73400320 }, src: "/meadow.png" },
      scan: { name: "Scan.tiff", file: { path: "Scan.tiff.webp", mediaType: "image/webp", size: 73400320 }, src: "/meadow.png" },
      ...Object.fromEntries(["Angebot #12.pdf", "Was nun?.docx", "Wiese #3.tiff"].map((name, at) => ["drawn-" + at,
        { name, file: { path: name + ".webp", mediaType: "image/webp", size: 31457280 }, src: "/meadow.png" }])),
      traced: { name: "Logo.svg#2.png", src: "/meadow.png" },
      numbered: { name: "Prices #2.csv", src: "/prices.csv", file: { path: "Budget #1/Prices #2.csv", size: 7 } },
      converted: { name: "Comparison with data.csv", preview, file: { path: "comparison.docx" } },
      calculated: { name: "Costs", preview, file: { path: "Budget #1/costs.ods" } },
      // the names that the Assistant gives: the time of a voice input, the title of a result
      ...Object.fromEntries(["de", "en"].map((locale) => ["voice-" + locale, {
        name: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }).format(new Date(2026, 11, 28, 9, 15, 30)),
        src: "/signal.wav", file: { path: "/dictations/recording.wav", mediaType: "audio/wav", size: 40960 },
      }])),
      ...Object.fromEntries([
        ["sales", "Umsatz 3.2026", "/charts/umsatz.png"],
        ["same", "Umsatz 3.2026", "/charts/Umsatz 3.2026.png"],
        ["compared", "Comparison with data.csv", "/charts/comparison.png"],
      ].map(([key, name, path]) => [key, { name, src: "/meadow.png", file: { path, mediaType: "image/png", size: 40960 } }])),
      spelled: { name: "Photo.jpeg", src: "/meadow.png", file: { path: "charts/photo.jpg", mediaType: "image/jpeg", size: 40960 } },
      film: { name: "Film.webm", src: "/visit.webm", file: { path: "Film.webm", size: 73400320 } },
      quote: { name: "Quote.csv", src: "/quote.csv" },
      chart: { name: "Sales by month", meta: "Chart", content: () => {
        const box = document.createElement("div");
        box.innerHTML = "<input aria-label='Note'><button>Reset</button>";
        return box;
      } },
      mystery: { name: "Notes", facts: [{ label: "Changed by", value: "" }, { label: "Folder" }] },
      framed: archive("Framed.zip", placed),
      crowded: archive("Many.zip", [...placed, ...Array.from({ length: 30 }, (_, n) => ({ label: "Fact " + (n + 1), value: "Value " + (n + 1) }))]),
      bare: archive("Bare.zip", undefined),
      footed: archive("Footed.zip", [by, foot]),
      twice: archive("Twice.zip", [heading, foot, { ...heading, label: "Second heading" }, { ...foot, label: "Second folder" }]),
      awaiting: { name: "Meadow.png", src: "/meadow.png", file: { path: "Meadow.png", size: 2516582 }, facts: [
        { ...heading, get value() { return changed(); } }, by, { ...foot, get value() { return place(); } },
      ] },
      placedPdf: { name: "Placed.pdf", src: "/offer.pdf", facts: placed },
    };
    const items = query.get("files").split(",").map((name) => folder[name]);
    const [index, setIndex] = createSignal(0);
    const [open, setOpen] = createSignal(false);
    window.showFile = setIndex;
    const mode = query.has("embedded")
      ? { embedded: true, compact: query.has("compact") }
      : { onClose: () => { window.viewerClosed++; setOpen(false); } };
    render(() => createComponent(LocaleProvider, { locale: query.get("lang") ?? "en", get children() { return [
      createComponent(Button, { variant: "secondary", onClick: () => setOpen(true), children: "View files" }),
      createComponent(Show, { get when() { return open(); }, get children() {
        return createComponent(Lightbox, {
          items, get index() { return index(); }, onIndexChange: setIndex, renderers: null,
          initialPages: query.get("initial") ?? undefined, ...mode,
        });
      } }),
    ]; } }), document.getElementById("app"));
  `,
  },
  target: "browser",
  conditions: ["browser", "development"],
  format: "esm",
  splitting: true,
  naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
});
if (!result.success) throw new AggregateError(result.logs, "Could not build the Lightbox panel fixture");
const assets = new Map(await Promise.all(result.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));

/** A photo of a meadow, drawn here: a sky, a sun and hills, with a little noise. */
const meadow = (width: number, height: number) => {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [u, v] = [x / width, y / height];
      const hill = 0.62 + 0.07 * Math.sin(u * 7) + 0.03 * Math.sin(u * 19);
      const sun = Math.hypot((u - 0.72) * width, (v - 0.28) * height) < height * 0.08;
      const noise = ((x * 7919 + y * 104_729) % 13) - 6;
      const [red, green, blue] =
        v > hill ? [70 + 60 * (1 - v), 120 + 70 * (1 - v), 50] : sun ? [255, 236, 170] : [140 + 90 * v, 185 + 40 * v, 225 - 10 * v];
      const at = y * (width * 3 + 1) + 1 + x * 3;
      for (const [part, value] of [red, green, blue].entries()) rows[at + part] = Math.max(0, Math.min(255, value + noise));
    }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(Bun.hash.crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, sum]);
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", size),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};
/** A workbook from sheets of plain rows. */
const workbook = (sheets: readonly { name: string; rows: readonly (readonly (string | number)[])[] }[]) =>
  files.createZip([
    {
      filename: "xl/workbook.xml",
      source: `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map(({ name }, n) => `<sheet name="${name}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`)
        .join("")}</sheets></workbook>`,
    },
    {
      filename: "xl/_rels/workbook.xml.rels",
      source: `<Relationships>${sheets
        .map(
          (_, n) =>
            `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`,
        )
        .join("")}</Relationships>`,
    },
    ...sheets.map(({ rows }, n) => ({
      filename: `xl/worksheets/sheet${n + 1}.xml`,
      source: `<worksheet><sheetData>${rows
        .map(
          (cells, row) =>
            `<row r="${row + 1}">${cells
              .map((cell, column) => {
                const at = `${String.fromCharCode(65 + column)}${row + 1}`;
                return typeof cell === "number"
                  ? `<c r="${at}"><v>${cell}</v></c>`
                  : `<c r="${at}" t="inlineStr"><is><t>${cell}</t></is></c>`;
              })
              .join("")}</row>`,
        )
        .join("")}</sheetData></worksheet>`,
    })),
  ]);
const areas = ["Shelves", "Counter", "Cooling", "Checkout", "Light", "Signs", "Work"];
const calculation = await workbook([
  { name: "Overview", rows: [["No.", "Area", "Items", "Net (€)"], ...areas.map((area, n) => [n + 1, area, 3 + n, 1052 + n * 731.5])] },
  { name: "Fittings", rows: Array.from({ length: 40 }, (_, n) => [n + 1, `Board ${n + 1}`, 20 + n]) },
  { name: "Turnover", rows: Array.from({ length: 26 }, (_, n) => [`Week ${n + 1}`, 900 + n * 13]) },
]);
const longName = `Stock ${"of the northern region ".repeat(9)}`.slice(0, 200);
const stock = await workbook([
  { name: longName, rows: [["Article", "Count"]] },
  { name: "Empty", rows: [] },
  ...Array.from({ length: 78 }, (_, n) => ({ name: `Area ${n + 3}`, rows: [[n]] })),
]);
/** Many more rows than fit the view. Not 100,000: `read-excel-file` never finishes those in Chromium. */
const register = await workbook([
  { name: "Notes", rows: [["Article", "Count"]] },
  { name: "All", rows: Array.from({ length: 10_000 }, (_, n) => [n]) },
]);
const goods = ["Potatoes, waxy", "Carrots", "Beetroot", "Parsnips", "Onions, yellow", "Kale"];
const prices = [
  "Article;Name;Group;Pack;Purchase (€);Sale (€);Stock",
  ...Array.from(
    { length: 246 },
    (_, n) => `${1001 + n};${goods[n % goods.length]};Vegetables;${(n % 3) + 1} kg;0,${50 + (n % 49)};1,${10 + (n % 89)};${n % 97}`,
  ),
].join("\n");
const bodies: Record<string, { body: Uint8Array | string; type: string }> = {
  "offer.pdf": { body: pdfFixture(10), type: "application/pdf" },
  "letter.pdf": { body: pdfFixture(1), type: "application/pdf" },
  "converted.pdf": { body: pdfFixture(3), type: "application/pdf" },
  // two upright pages for each one across
  "contract.pdf": { body: pdfFixture(12, 3), type: "application/pdf" },
  "ledger.pdf": { body: pdfFixture(500, 7), type: "application/pdf" },
  "calculation.xlsx": { body: calculation, type: "application/octet-stream" },
  "stock.xlsx": { body: stock, type: "application/octet-stream" },
  "register.xlsx": { body: register, type: "application/octet-stream" },
  "prices.csv": { body: prices, type: "text/csv" },
  "quote.csv": { body: 'Name;Note\nTable;"round\nChair;oak', type: "text/csv" },
  "furniture.csv": { body: Buffer.from("Name;Count\nMöbel;14\n\nBänke;3", "latin1"), type: "text/csv" },
  "meadow.png": { body: meadow(1200, 800), type: "image/png" },
  "visit.webm": { body: readFileSync(resolve(ui, "test/media/landscape-320x180.webm")), type: "video/webm" },
  "signal.wav": { body: toneFixture(), type: "audio/wav" },
  "sketch.svg": {
    body: "<svg xmlns='http://www.w3.org/2000/svg' width='400' height='300'><circle cx='200' cy='150' r='90'/></svg>",
    type: "image/svg+xml",
  },
};
const shots = process.env.LIGHTBOX_SHOTS;

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Options = {
  files: string;
  search?: string;
  width?: number;
  phone?: boolean;
  dark?: boolean;
  /** The files answer only once this settles. */
  hold?: Promise<void>;
  /** Only this file waits for `hold`. */
  held?: string;
  /** The width of the place of an embedded viewer. */
  pane?: number;
  /** What this browser remembers of the CSV files. */
  remembered?: string;
  /** Another browser than the one of the file, such as one that draws its scrollbars. */
  from?: Browser;
};
const load = async ({
  files,
  search = "",
  width = 1440,
  phone,
  dark,
  hold,
  held,
  pane,
  remembered,
  from = browser,
}: Options): Promise<Page> => {
  const context = await from.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  if (remembered) await page.addInitScript((value) => localStorage.setItem("cloud.csv.v1", value), remembered);
  await page.route(`${origin}**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const file = bodies[path];
    if (file) {
      if (!held || held === path) await hold;
      return route.fulfill({ body: typeof file.body === "string" ? file.body : Buffer.from(file.body), contentType: file.type });
    }
    if (path === "missing.pdf") return route.fulfill({ status: 404, body: "" });
    const asset = assets.get(path);
    if (asset) return route.fulfill({ body: asset, contentType: "text/javascript" });
    if (path.endsWith(".woff2") || path.endsWith(".woff")) return route.fulfill({ path: resolve(ui, "dist", path) });
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<style>${v2Css}</style><style>${icons}</style><style>body{margin:0;background:${dark ? "#111" : "#fff"}}</style></head>` +
        `<body><main id="app" class="k2-ui" style="height:700px;width:${pane ? `${pane}px` : "auto"}"></main>` +
        `<script type="module" src="/entry.js"></script></body></html>`,
    });
  });
  const errors = pageErrors(page);
  await page.goto(`${origin}?files=${files}${search}`);
  await page
    .getByRole("button", { name: "View files" })
    .click()
    .catch((error: unknown) => {
      throw new AggregateError([error, ...errors], "The fixture did not start");
    });
  await viewer(page).waitFor();
  return page;
};
const viewer = (page: Page) => page.locator("dialog.k2-lightbox:is([open], [data-inline])");
/** The panel, beside the file or from below. */
const panel = (page: Page) => page.locator('[data-k2-part="Lightbox.Panel"]');
const pages = (page: Page) => page.locator(".k2-lightbox-pages");
const small = (page: Page, number: number) => page.locator(`.k2-lightbox-pages [data-page="${number - 1}"]`);
const infoButton = (page: Page) => page.locator(".k2-lightbox-info button");
const fact = (page: Page) => page.locator(".k2-lightbox-facts [data-file] dd").allTextContents();
/** The file stands on the stage: read, drawn, or with its failure. */
const ready = (page: Page) =>
  page.waitForFunction(() => {
    const content = document.querySelector<HTMLElement>(".k2-lightbox-content");
    if (!content) return document.querySelector(".k2-lightbox-view") !== null;
    return content.dataset.state !== "loading" && !content.querySelector(".k2-lightbox-placeholder");
  });
const current = (page: Page) => page.locator('.k2-lightbox-pages [aria-current="page"]').getAttribute("data-page");
const currentIs = (page: Page, number: number) =>
  page.waitForFunction(
    (at) => document.querySelector('.k2-lightbox-pages [aria-current="page"]')?.getAttribute("data-page") === at,
    String(number - 1),
  );
/** Where the document stands: its scale, and the page at the upper edge (a last strip of the one before does not count) with the share of it that is scrolled away. */
const reading = (page: Page) =>
  page.locator(".k2-lightbox-pdf").evaluate((area) => {
    const top = area.getBoundingClientRect().top;
    const sheets = [...area.querySelectorAll<HTMLElement>("[data-pdf-page]")];
    const sheet = sheets.find((element) => element.getBoundingClientRect().bottom > top + 24) ?? sheets[0]!;
    const box = sheet.getBoundingClientRect();
    return { page: Number(sheet.dataset.pdfPage), y: (top - box.top) / box.height, width: box.width };
  });
const places = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const found = document.querySelector(selector);
      if (!found) return null;
      const { x, y, width, height } = found.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { stage: box(".k2-lightbox-main")!, panel: box("aside.k2-lightbox-panel") };
  });
const shot = async (page: Page, file: string) => {
  if (!shots) return;
  // away from the button that was pressed last: it would show its hover
  await page.mouse.move(4, page.viewportSize()!.height - 4);
  await settled(page);
  await page.screenshot({ path: `${shots}/${file}.png` });
};
/** The small pages with a picture. */
const drawn = (page: Page) => page.locator(".k2-lightbox-pages img").count();
/** Every small page in view has its picture. */
const drawnInView = (page: Page) =>
  page.waitForFunction(() => {
    const list = document.querySelector(".k2-lightbox-pages");
    if (!list) return false;
    const view = list.getBoundingClientRect();
    return [...list.querySelectorAll("button")].every((button) => {
      const box = button.getBoundingClientRect();
      return box.bottom <= view.top || box.top >= view.bottom || button.querySelector("img")?.naturalWidth;
    });
  });

const FOLDER = "offer,sheets,prices,photo,archive,letter,minutes,clip,tone,broken,sketch,chart";
describe("the place of the file and of the panel", () => {
  for (const embedded of [false, true])
    for (const width of [1440, 1121, 1119, 881, 880, 390])
      test(`${width} px${embedded ? ", in the page" : ""}: no file moves the stage or the panel`, async () => {
        const page = await load({ files: FOLDER, width, search: embedded ? "&embedded" : "" });
        try {
          await ready(page);
          // the keys of a viewer in a page count while the focus is in it
          if (embedded) await page.locator(".k2-lightbox-stage").focus();
          await settled(page);
          const wide = width > 880;
          const first = await places(page);
          expect(first.panel === null).toBe(embedded || width <= 1120);
          for (const open of wide ? [false, true] : [false]) {
            if ((await panel(page).count()) !== Number(open)) await page.keyboard.press("i");
            await settled(page);
            const start = await places(page);
            expect(start.panel?.width).toBe(open ? 316 : undefined);
            expect(start.stage.width).toBe(open ? width - 316 : width);
            for (const file of FOLDER.split(",").keys()) {
              // the keys of a video or a sound seek in it, so the strip leads on there
              await page.evaluate((next) => (window as unknown as { showFile: (index: number) => void }).showFile(next), file);
              // settled: the file is still loading, and its place already stands
              const during = await places(page);
              await ready(page);
              await settled(page);
              const after = await places(page);
              for (const at of [during, after]) {
                expect(at.panel).toEqual(start.panel);
                // in a narrow viewer the tools of a file with a scale stand below it, as before
                expect({ ...at.stage, height: 0 }).toEqual({ ...start.stage, height: 0 });
                if (wide) expect(at.stage.height).toBe(start.stage.height);
              }
            }
            await page.evaluate(() => (window as unknown as { showFile: (index: number) => void }).showFile(0));
            await ready(page);
          }
        } finally {
          await page.context().close();
        }
      });

  test("the choice of a person holds for every file and width; without one the width decides", async () => {
    const page = await load({ files: "archive,sheets,photo", width: 1440 });
    const width = async (value: number) => {
      await page.setViewportSize({ width: value, height: 900 });
      await page.waitForFunction((wanted) => document.querySelector(".k2-lightbox-body")?.clientWidth === wanted, value);
      await settled(page);
      return panel(page).count();
    };
    try {
      expect(await panel(page).count()).toBe(1);
      expect(await width(1120)).toBe(0);
      expect(await width(1121)).toBe(1);
      await infoButton(page).click();
      expect(await panel(page).count()).toBe(0);
      await page.keyboard.press("ArrowRight");
      await ready(page);
      expect(await panel(page).count()).toBe(0);
      expect(await width(1000)).toBe(0);
      expect(await width(1440)).toBe(0);
      expect(await width(1000)).toBe(0);
      await page.keyboard.press("i");
      expect(await panel(page).count()).toBe(1);
      await page.keyboard.press("ArrowRight");
      await ready(page);
      expect(await panel(page).count()).toBe(1);
      expect(await width(800)).toBe(0);
      expect(await width(1000)).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("initialPages opens or closes it at first, at every width", async () => {
    for (const [initial, width, count] of [
      ["closed", 1440, 0],
      ["open", 1000, 1],
      ["open", 390, 1],
      ["auto", 1000, 0],
    ] as const) {
      const page = await load({ files: "archive", width, search: `&initial=${initial}` });
      try {
        await ready(page);
        await settled(page);
        expect(await panel(page).count()).toBe(count);
      } finally {
        await page.context().close();
      }
    }
  });

  test("compact has no panel and no key for it", async () => {
    const page = await load({ files: "prices", search: "&embedded&compact&initial=open", width: 1440 });
    try {
      await ready(page);
      await page.locator("[data-cell='0:0']").focus();
      await page.keyboard.press("i");
      await settled(page);
      expect(await panel(page).count()).toBe(0);
      expect(await infoButton(page).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });
});

describe("the small viewer asks to check the settings of a table", () => {
  for (const pane of [420, 1000])
    test(`and offers both above it, at ${pane} px`, async () => {
      const page = await load({ files: "quote,prices", search: "&embedded&compact", pane });
      const row = page.locator(".k2-lightbox-format");
      const field = (name: string) => row.getByRole("button", { name });
      try {
        await ready(page);
        expect(await row.getByRole("status").textContent()).toBe("Check the delimiter and encoding.");
        expect(await page.getByText("Check the delimiter and encoding.").count()).toBe(1);
        expect(await field("Delimiter").textContent()).toBe("Delimiter: Automatic · Semicolon");
        expect(await field("Encoding").textContent()).toBe("Encoding: Automatic · UTF-8");
        await settled(page);
        const [above, grid, place] = await Promise.all([
          row.boundingBox(),
          page.locator(".k2-lightbox-grid").boundingBox(),
          viewer(page).boundingBox(),
        ]);
        expect(above!.y + above!.height).toBeLessThanOrEqual(grid!.y);
        expect(above!.width).toBeLessThanOrEqual(place!.width);
        expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        // each label, menu and sentence has its own place
        const parts = await row.evaluate((element) =>
          [...element.querySelectorAll(".k2-lightbox-field > *, p")].map((part) => part.getBoundingClientRect().toJSON()),
        );
        expect(parts.length).toBe(5);
        for (const [at, a] of parts.entries())
          for (const b of parts.slice(at + 1))
            expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
        await shot(page, `compact-settings-${pane}`);
        await field("Delimiter").click();
        await page.getByRole("menuitemradio", { name: "Comma" }).click();
        await page.getByRole("menu").waitFor({ state: "detached" });
        expect(await field("Delimiter").textContent()).toBe("Delimiter: Comma");
        expect(await page.locator("[data-cell='0:0']").textContent()).toBe("Name;Note");
        // a table that reads well has nothing above it
        await page.evaluate(() => localStorage.clear());
        await page.evaluate(() => (window as unknown as { showFile: (index: number) => void }).showFile(1));
        await page.locator("[data-cell='0:1']").getByText("1001").waitFor();
        expect(await row.count()).toBe(0);
      } finally {
        await page.context().close();
      }
    });
});

/** Safari on a Mac gives a pressed button no focus: it goes to the nearest place around it that takes one. */
describe("the arrow keys go on from a pressed button that got no focus", () => {
  const safari = (page: Page) =>
    page.evaluate(() =>
      window.addEventListener(
        "mousedown",
        (event) => {
          const button = event.target instanceof Element ? event.target.closest("button") : null;
          if (!button) return;
          event.preventDefault();
          button.parentElement?.closest<HTMLElement>("[tabindex]")?.focus();
        },
        true,
      ),
    );
  const name = (page: Page) => page.locator(".k2-lightbox-name b").textContent();

  test("a small page, a tab, the view of a CSV file and a cell of a table", async () => {
    const page = await load({ files: "offer,prices,photo" });
    try {
      await ready(page);
      await safari(page);
      await small(page, 3).click();
      await currentIs(page, 3);
      await page.keyboard.press("ArrowRight");
      expect(await name(page)).toBe("Offer.pdf");
      await currentIs(page, 4);
      await panel(page).getByRole("tab", { name: "Details" }).click();
      await page.keyboard.press("ArrowLeft");
      expect(await name(page)).toBe("Offer.pdf");
      expect(await panel(page).getByRole("tab", { selected: true }).textContent()).toBe("Pages");
      await page.evaluate(() => (window as unknown as { showFile: (index: number) => void }).showFile(1));
      await ready(page);
      await page.locator("[data-cell='1:2']").click();
      await page.keyboard.press("ArrowRight");
      expect(await name(page)).toBe("Prices.csv");
      expect(await page.locator("[data-cell='2:2']").getAttribute("aria-pressed")).toBe("true");
      await panel(page).getByRole("radio", { name: "Text" }).click();
      await page.locator(".k2-lightbox-source").waitFor();
      await page.keyboard.press("ArrowLeft");
      expect(await name(page)).toBe("Prices.csv");
      await page.locator("[data-cell='0:0']").waitFor();
    } finally {
      await page.context().close();
    }
  });
});

describe("the pages of a PDF", () => {
  test("two columns with numbers; a click and the arrow keys go to a page, the ring follows the scrolling", async () => {
    const page = await load({ files: "contract,sheets,offer,letter" });
    try {
      await ready(page);
      expect(await panel(page).getByRole("tab").allTextContents()).toEqual(["Pages", "Details"]);
      const boxes = await Promise.all([1, 2, 3].map((number) => small(page, number).boundingBox()));
      expect(boxes[0]!.y).toBe(boxes[1]!.y);
      expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.width);
      expect(boxes[2]!.x).toBe(boxes[0]!.x);
      expect(await small(page, 3).textContent()).toBe("3");
      await small(page, 6).click();
      await currentIs(page, 6);
      expect((await reading(page)).page).toBe(5);
      const steps: [string, number][] = [
        ["ArrowRight", 7],
        ["ArrowDown", 9],
        ["ArrowLeft", 8],
        ["ArrowUp", 6],
        ["End", 12],
        ["ArrowRight", 12],
        ["ArrowDown", 12],
        ["Home", 1],
        ["ArrowLeft", 1],
      ];
      for (const [key, number] of steps) {
        await page.keyboard.press(key);
        await currentIs(page, number);
        await settled(page);
        expect([key, Number(await current(page)) + 1]).toEqual([key, number]);
        expect(await small(page, number).evaluate((button) => document.activeElement === button)).toBe(true);
        // in view with the room for its ring
        const [list, box] = await Promise.all([pages(page).boundingBox(), small(page, number).boundingBox()]);
        expect(box!.y).toBeGreaterThanOrEqual(list!.y + 5);
        expect(box!.y + box!.height).toBeLessThanOrEqual(list!.y + list!.height);
      }
      expect(await page.locator(".k2-lightbox-name b").textContent()).toBe("Contract.pdf");
      // one stop for Tab
      expect(await pages(page).locator('button[tabindex="0"]').count()).toBe(1);
      await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollTo(0, area.scrollHeight));
      await currentIs(page, 12);
      await page.waitForFunction(() => {
        const list = document.querySelector(".k2-lightbox-pages")!.getBoundingClientRect();
        const box = document.querySelector('.k2-lightbox-pages [data-page="11"]')!.getBoundingClientRect();
        return box.top >= list.top && box.bottom <= list.bottom;
      });
    } finally {
      await page.context().close();
    }
  });

  test("the list stays where a person scrolled it while the document moves", async () => {
    const page = await load({ files: "book" });
    try {
      await ready(page);
      await pages(page).hover();
      await page.mouse.wheel(0, 6000);
      await page.waitForFunction(() => document.querySelector(".k2-lightbox-pages")!.scrollTop > 5000);
      await settled(page);
      const before = await pages(page).evaluate((list) => {
        const { scrollTop } = list;
        // the scroll is the person's own for a moment; the document moves on right behind it
        list.scrollTop = scrollTop + 40;
        return new Promise<number>((done) =>
          list.addEventListener(
            "scroll",
            () => {
              const area = document.querySelector(".k2-lightbox-pdf")!;
              area.scrollTo(0, 3000);
              area.addEventListener(
                "scroll",
                () => requestAnimationFrame(() => requestAnimationFrame(() => done(list.scrollTop - scrollTop))),
                {
                  once: true,
                },
              );
            },
            { once: true },
          ),
        );
      });
      expect(before).toBe(40);
    } finally {
      await page.context().close();
    }
  });

  test("a PDF of 500 pages of different sizes draws only the small pages in view and the row beside them", async () => {
    const page = await load({ files: "book" });
    try {
      await ready(page);
      expect(await pages(page).locator("button").count()).toBe(500);
      await drawnInView(page);
      expect(await drawn(page)).toBeLessThanOrEqual(14);
      await small(page, 251).scrollIntoViewIfNeeded();
      await drawnInView(page);
      await page.waitForFunction(() => document.querySelectorAll(".k2-lightbox-pages img").length <= 16);
      await pages(page).evaluate((list) => list.scrollTo(0, list.scrollHeight));
      await drawnInView(page);
      await page.waitForFunction(() => document.querySelectorAll(".k2-lightbox-pages img").length <= 14);
    } finally {
      await page.context().close();
    }
  });

  test("the chosen tab stays for the next PDF, over a workbook, a photo and a PDF of one page", async () => {
    const page = await load({ files: "offer,sheets,photo,letter,contract" });
    try {
      await ready(page);
      await panel(page).getByRole("tab", { name: "Details" }).click();
      expect(await fact(page)).toEqual(["10 pages", expect.stringMatching(/^PDF · 210 × 297 mm · \d/)]);
      for (const name of ["Calculation.xlsx", "Meadow.png", "Letter.pdf"]) {
        await page.locator(".k2-lightbox-strip").getByRole("button", { name }).first().click();
        await ready(page);
        expect([name, await panel(page).getByRole("tab").count()]).toEqual([name, 0]);
      }
      expect((await fact(page))[0]).toBe("1 page");
      await page.locator(".k2-lightbox-strip").getByRole("button", { name: "Contract.pdf" }).click();
      await ready(page);
      expect(await panel(page).getByRole("tab", { selected: true }).textContent()).toBe("Details");
      // pages of two sizes have no common one
      expect((await fact(page))[1]).toMatch(/^PDF · [\d.]+ KB$/);
      await panel(page).getByRole("tab", { name: "Details" }).focus();
      await page.keyboard.press("ArrowLeft");
      expect(await pages(page).count()).toBe(1);
      expect(await page.locator(".k2-lightbox-name b").textContent()).toBe("Contract.pdf");
    } finally {
      await page.context().close();
    }
  });

  for (const embedded of [false, true])
    test(`opening and closing keeps the page, the place on it and the scale${embedded ? ", in the page" : ""}`, async () => {
      const page = await load({ files: "contract", width: 1300, search: embedded ? "&embedded" : "" });
      const same = async (before: Awaited<ReturnType<typeof reading>>) => {
        await settled(page);
        const now = await reading(page);
        expect(now.page).toBe(before.page);
        expect(Math.abs(now.y - before.y)).toBeLessThan(0.01);
        return now;
      };
      try {
        await ready(page);
        for (const zoomed of [false, true]) {
          if (zoomed) for (let press = 0; press < 3; press++) await page.keyboard.press("+");
          await settled(page);
          await page.locator(".k2-lightbox-pdf").evaluate((area) => {
            const sheet = area.querySelector<HTMLElement>('[data-pdf-page="4"]')!;
            area.scrollTop += sheet.getBoundingClientRect().top - area.getBoundingClientRect().top + sheet.offsetHeight * 0.4;
          });
          await settled(page);
          const before = await reading(page);
          expect(before.page).toBe(4);
          for (let press = 0; press < 4; press++) {
            await infoButton(page).click();
            const now = await same(before);
            if (zoomed) expect(now.width).toBe(before.width);
          }
          expect((await reading(page)).width).toBe(before.width);
        }
      } finally {
        await page.context().close();
      }
    });
});

describe("the sheets of a workbook", () => {
  test("the list and the tabs below the table are one state", async () => {
    const page = await load({ files: "sheets" });
    const rows = () => panel(page).locator(".k2-lightbox-sheets button");
    const pressed = () =>
      page.locator('.k2-lightbox-tabs [aria-pressed="true"], .k2-lightbox-sheets [aria-pressed="true"] span').allTextContents();
    try {
      await ready(page);
      expect(await rows().allTextContents()).toEqual(["Overview8 rows", "Fittings40 rows", "Turnover26 rows"]);
      expect((await fact(page))[0]).toBe("3 sheets");
      expect((await fact(page))[1]).toMatch(/^Excel · [\d.]+ KB$/);
      await rows().nth(1).click();
      expect(await pressed()).toEqual(["Fittings", "Fittings"]);
      expect(await page.locator("[data-cell='1:0']").textContent()).toBe("Board 1");
      await page.locator(".k2-lightbox-tabs button").nth(2).click();
      expect(await pressed()).toEqual(["Turnover", "Turnover"]);
    } finally {
      await page.context().close();
    }
  });

  test("eighty sheets, a name of 200 characters and an empty sheet", async () => {
    const page = await load({ files: "stock" });
    const row = (at: number) => panel(page).locator(".k2-lightbox-sheets button").nth(at);
    try {
      await ready(page);
      expect(await panel(page).locator(".k2-lightbox-sheets button").count()).toBe(80);
      expect(await row(0).textContent()).toBe(`${longName}1 row`);
      await settled(page);
      expect((await row(0).boundingBox())!.height).toBe(34);
      const [shown, list] = await Promise.all([row(0).locator("small").boundingBox(), panel(page).boundingBox()]);
      expect(shown!.x + shown!.width).toBeLessThanOrEqual(list!.x + list!.width);
      expect(await row(1).textContent()).toBe("Empty0 rows");
      await row(1).click();
      expect(await page.locator(".k2-lightbox-blank").textContent()).toBe("Empty sheet");
      await row(79).click();
      // its tab below the table comes into view
      await settled(page);
      const tabs = (await page.locator(".k2-lightbox-tabs").boundingBox())!;
      const tab = (await page.locator('.k2-lightbox-tabs [aria-pressed="true"]').boundingBox())!;
      expect(tab.x).toBeGreaterThanOrEqual(tabs.x - 1);
      expect(tab.x + tab.width).toBeLessThanOrEqual(tabs.x + tabs.width + 1);
    } finally {
      await page.context().close();
    }
  });

  test("a sheet of 10,000 rows says its number and draws only the rows in view", async () => {
    const page = await load({ files: "register" });
    const row = panel(page).locator(".k2-lightbox-sheets button").nth(1);
    try {
      await ready(page);
      expect(await row.textContent()).toBe("All10,000 rows");
      await row.click();
      await page.locator("[data-cell='0:3']").waitFor();
      expect(await page.locator(".k2-lightbox-rows").textContent()).toBe("10,000 rows");
      expect(await page.locator("[data-cell^='0:']").count()).toBeLessThan(200);
      await page.locator(".k2-lightbox-grid").evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await page.locator("[data-cell='0:9999']").waitFor();
    } finally {
      await page.context().close();
    }
  });
});

describe("the settings of a CSV file", () => {
  const field = (page: Page, name: string) => panel(page).getByRole("button", { name });
  const pick = async (page: Page, name: string, value: string) => {
    await field(page, name).click();
    await page.getByRole("menuitemradio", { name: value }).click();
    await page.getByRole("menu").waitFor({ state: "detached" });
  };

  test("Automatic names what it found, and a change keeps the place and the marked cell where they still exist", async () => {
    const page = await load({ files: "prices" });
    const grid = page.locator(".k2-lightbox-grid");
    try {
      await ready(page);
      expect(await fact(page)).toEqual(["247 rows · 7 columns", expect.stringMatching(/^CSV · [\d.]+ KB$/)]);
      expect(await field(page, "Delimiter").textContent()).toBe("Delimiter: Automatic · Semicolon");
      expect(await field(page, "Encoding").textContent()).toBe("Encoding: Automatic · UTF-8");
      // nothing stands above the table
      const [stage, table] = await Promise.all([page.locator(".k2-lightbox-main").boundingBox(), grid.boundingBox()]);
      expect(table!.y).toBe(stage!.y);
      await grid.evaluate((element) => element.scrollTo(0, 3100));
      const cell = page.locator("[data-cell='0:104']");
      await cell.click();
      const top = await grid.evaluate((element) => element.scrollTop);
      await pick(page, "Encoding", "WINDOWS-1252");
      expect(await field(page, "Delimiter").textContent()).toBe("Delimiter: Automatic · Semicolon");
      expect(await field(page, "Encoding").textContent()).toBe("Encoding: WINDOWS-1252");
      await cell.waitFor();
      expect(await grid.evaluate((element) => element.scrollTop)).toBe(top);
      expect(await cell.getAttribute("aria-pressed")).toBe("true");
      await pick(page, "Delimiter", "Vertical bar");
      expect((await fact(page))[0]).toBe("247 rows · 1 column");
      await cell.waitFor();
      expect(await grid.evaluate((element) => element.scrollTop)).toBe(top);
      expect(await cell.getAttribute("aria-pressed")).toBe("true");
      await pick(page, "Delimiter", "Automatic");
      expect(await field(page, "Delimiter").textContent()).toBe("Delimiter: Automatic · Semicolon");
      await page.locator("[data-cell='3:104']").click();
      await pick(page, "Delimiter", "Tab");
      // that column is gone
      expect(await grid.evaluate((element) => element.scrollTop)).toBe(top);
      await grid.evaluate((element) => element.scrollTo(0, 0));
      await page.locator("[data-cell='0:0'][aria-pressed='true']").waitFor();
      expect(await page.evaluate(() => localStorage.getItem("cloud.csv.v1"))).toBe('{"charset":"windows-1252","separator":"\\t"}');
    } finally {
      await page.context().close();
    }
  });

  test("Text shows the characters of the file in the chosen encoding, and what was remembered before still counts", async () => {
    const page = await load({ files: "latin,prices", remembered: '{"charset":"windows-1252","separator":";"}' });
    const text = page.locator(".k2-lightbox-source");
    try {
      await ready(page);
      expect(await field(page, "Delimiter").textContent()).toBe("Delimiter: Semicolon");
      expect(await field(page, "Encoding").textContent()).toBe("Encoding: WINDOWS-1252");
      expect((await fact(page))[0]).toBe("3 rows · 2 columns");
      await panel(page).getByRole("radio", { name: "Text" }).click();
      expect(await text.textContent()).toBe("Name;Count\nMöbel;14\n\nBänke;3");
      expect(await field(page, "Delimiter").isDisabled()).toBe(true);
      await pick(page, "Encoding", "UTF-8");
      expect(await text.textContent()).toContain("M\ufffdbel");
      await panel(page).getByRole("radio", { name: "Table" }).click();
      expect(await page.locator("[data-cell='0:1']").textContent()).toBe("M\ufffdbel");
      expect(await text.count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });
});

describe("the facts", () => {
  test("the application's come first and may arrive later; the file's measure moves nothing", async () => {
    let answer = () => {};
    const hold = new Promise<void>((done) => {
      answer = done;
    });
    const page = await load({ files: "photo", hold });
    const lines = () => panel(page).locator(".k2-lightbox-facts > div");
    const tops = () => lines().evaluateAll((all) => all.map((line) => line.getBoundingClientRect().top));
    try {
      expect(await lines().locator("dt").allTextContents()).toEqual(["Changed", "Folder", "File"]);
      expect(await panel(page).getByRole("link", { name: "Projects / Farm shop" }).count()).toBe(1);
      expect(await fact(page)).toEqual(["\u00a0", "Image · 2.4 MB"]);
      const before = await tops();
      const height = await lines()
        .last()
        .evaluate((line) => line.getBoundingClientRect().height);
      answer();
      await ready(page);
      expect(await fact(page)).toEqual(["1200 × 800 px", "Image · 2.4 MB"]);
      expect(await tops()).toEqual(before);
      expect(
        await lines()
          .last()
          .evaluate((line) => line.getBoundingClientRect().height),
      ).toBe(height);
      await page.evaluate(() => (window as unknown as { arrive: () => void }).arrive());
      expect(await lines().locator("dt").allTextContents()).toEqual(["Changed", "Changed by", "Folder", "File"]);
    } finally {
      answer();
      await page.context().close();
    }
  });

  for (const [late, held] of [
    ["clip", "visit.webm"],
    ["tone", "signal.wav"],
  ] as const)
    test(`a late answer of ${held} says nothing about the file that shows now`, async () => {
      let answer = () => {};
      const hold = new Promise<void>((done) => {
        answer = done;
      });
      const page = await load({ files: `${late},photo`, hold, held });
      try {
        const media = page.locator("video, audio");
        // a sound shows its player only once it answered
        await media.waitFor({ state: "attached" });
        const read = media.evaluate(
          (element) =>
            new Promise<void>((done) =>
              element.addEventListener("loadedmetadata", () => requestAnimationFrame(() => done()), { once: true }),
            ),
        );
        // the listener stands before the file leaves
        await media.evaluate(() => {});
        await page.evaluate(() => (window as unknown as { showFile: (index: number) => void }).showFile(1));
        await ready(page);
        const before = await fact(page);
        expect(before[0]).toBe("1200 × 800 px");
        answer();
        await read;
        await settled(page);
        expect(await fact(page)).toEqual(before);
        expect(await page.locator(".k2-lightbox-name b").textContent()).toBe("Meadow.png");
        expect(await page.locator(".k2-lightbox-picture img").count()).toBe(1);
      } finally {
        answer();
        await page.context().close();
      }
    });

  test("every kind says what it knows, and leaves out what it does not", async () => {
    const files = {
      archive: ["Archive", "12 MB"],
      minutes: ["3 pages", "Document · 210 × 297 mm · 20 KB"],
      clip: ["320 × 180 px", expect.stringMatching(/^Video( · Length \d+:\d\d)?$/)],
      tone: ["Length 0:01", "Audio"],
      broken: ["PDF", "4 KB"],
      sketch: ["Image"],
      chart: ["Sales by month", "Chart"],
      mystery: ["File"],
      // the application gave 7 bytes for the first, the loaded file is right; words it decoded itself have no bytes
      prices: ["247 rows · 7 columns", expect.stringMatching(/^CSV · [\d.]+ KB$/)],
      words: ["2 rows · 2 columns", "CSV · 999 B"],
      // a picture of the file says nothing about the file
      stand: ["PDF"],
      // also when both are of one kind, and the size of the file does not keep its picture away
      own: ["Image", "70 MB"],
      scan: ["TIFF", "70 MB"],
      // "#" and "?" belong to a name, also of a large file
      "drawn-0": ["PDF", "30 MB"],
      "drawn-1": ["Document", "30 MB"],
      "drawn-2": ["TIFF", "30 MB"],
      numbered: ["247 rows · 7 columns", expect.stringMatching(/^CSV · [\d.]+ KB$/)],
      // it gets no tab, because it could be an SVG, but the ending says it is a picture with pixels
      traced: ["1200 × 800 px", "Image"],
      // a name for people says nothing about the file
      "voice-de": ["Length 0:01", "Audio · 40 KB"],
      "voice-en": ["Length 0:01", "Audio · 40 KB"],
      sales: ["1200 × 800 px", "Image · 40 KB"],
      same: ["1200 × 800 px", "Image · 40 KB"],
      compared: ["1200 × 800 px", "Image · 40 KB"],
      spelled: ["1200 × 800 px", "Image · 40 KB"],
      // a video streams, so its size keeps nothing away
      film: ["320 × 180 px", expect.stringMatching(/^Video · (Length \d+:\d\d · )?70 MB$/)],
    };
    const page = await load({ files: Object.keys(files).join(",") });
    try {
      for (const [at, [name, expected]] of Object.entries(files).entries()) {
        await page.evaluate((next) => (window as unknown as { showFile: (index: number) => void }).showFile(next), at);
        await ready(page);
        // pages come first
        if (name === "minutes") await panel(page).getByRole("tab", { name: "Details" }).click();
        if (["own", "scan", "drawn-0", "drawn-1", "drawn-2"].includes(name))
          expect(await page.locator(".k2-lightbox-picture img").count()).toBe(1);
        if (name === "clip" || name === "film")
          await page.waitForFunction(() => document.querySelector(".k2-lightbox-facts dd")?.textContent?.includes("px"));
        expect([name, await fact(page)]).toEqual([name, expected]);
        if (name === "mystery") expect(await panel(page).locator("dt").allTextContents()).toEqual(["File"]);
      }
    } finally {
      await page.context().close();
    }
  });
});

describe("a heading and a foot among the facts", () => {
  const list = (page: Page) => panel(page).locator(".k2-lightbox-details .k2-lightbox-facts");
  const foot = (page: Page) => panel(page).locator("[data-foot]");
  const box = async (locator: ReturnType<typeof panel>) => (await locator.boundingBox())!;
  const details = async (width: number, files: string, height?: number) => {
    const page = await load({ files, width, phone: width === 390 });
    if (height) await page.setViewportSize({ width, height });
    await ready(page);
    if (width === 390) await infoButton(page).click();
    await panel(page).waitFor();
    await settled(page);
    return page;
  };

  for (const width of [1440, 390])
    test(`${width} px: the heading stands first and no larger than the name, the foot at the lower edge, also with 30 facts and with none`, async () => {
      const page = await details(width, "framed,crowded,bare,mystery");
      // a label for screen readers alone takes no room, so a short list and a foot of one line have nothing to scroll
      const overflow = () =>
        panel(page)
          .locator(".k2-lightbox-facts")
          .evaluateAll((all) => all.map((element) => element.scrollHeight - element.clientHeight));
      const show = async (at: number) => {
        await page.evaluate((next) => (window as unknown as { showFile: (index: number) => void }).showFile(next), at);
        await ready(page);
        await settled(page);
      };
      try {
        const first = list(page).locator("> div").first();
        expect(await list(page).locator("> div > dt").allTextContents()).toEqual(["Changed on Friday, 09:12", "Changed by", "File"]);
        expect(await first.locator(".k2-icon").count()).toBe(0);
        const [value, label] = [first.locator("dd"), first.locator("dt")];
        const type = (locator: typeof value) =>
          locator.evaluate((element) => {
            const { fontSize, lineHeight, fontWeight } = getComputedStyle(element);
            return { size: parseFloat(fontSize), line: lineHeight, weight: fontWeight };
          });
        // the size of the other facts, semibold, and never larger than the name at the top
        const [read, other] = [await type(value), await type(list(page).locator("> div:not([data-heading]) > dd").first())];
        expect(read).toEqual({ ...other, weight: "600" });
        expect(await type(label)).toMatchObject({ size: other.size, line: other.line, weight: "400" });
        expect(read.size).toBeLessThanOrEqual((await type(page.locator(".k2-lightbox-name b"))).size);
        expect((await box(label)).y).toBeGreaterThanOrEqual((await box(value)).y + (await box(value)).height - 1);
        // a term and its value, and no heading; the foot says its label too
        const names = await panel(page).ariaSnapshot();
        expect(names).not.toContain("heading");
        expect(names).toMatch(/term: Changed on Friday, 09:12\n\s*- definition: December 18, 2026/);
        expect(names).toMatch(/term: Folder\n\s*- definition: Projects \/ Farm shop/);
        const lower = async () => {
          const [area, at] = [await box(panel(page)), await box(foot(page))];
          expect(Math.abs(at.y + at.height - (area.y + area.height))).toBeLessThanOrEqual(1);
          return at;
        };
        const few = await lower();
        expect(await overflow()).toEqual([0, 0]);
        expect(await foot(page).evaluate((element) => !!element.closest(".k2-lightbox-details"))).toBe(false);
        expect(await foot(page).evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("solid");
        await shot(page, `places-${width}`);

        await show(1);
        const area = panel(page).locator(".k2-lightbox-details");
        expect(await area.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
        expect(await lower()).toEqual(few);
        await area.evaluate((element) => element.scrollTo(0, element.scrollHeight));
        expect(await lower()).toEqual(few);
        await shot(page, `places-many-${width}`);

        await show(2);
        expect(await foot(page).count()).toBe(0);
        expect(await list(page).locator("[data-heading]").count()).toBe(0);
        expect(await list(page).locator("dt").allTextContents()).toEqual(["File"]);
        // the line of the file without a second one is the shortest there is
        await show(3);
        expect(await overflow()).toEqual([0]);
      } finally {
        await page.context().close();
      }
    });

  test("a window 420 px high keeps the foot and room to scroll above it", async () => {
    for (const width of [1440, 390]) {
      const page = await details(width, "crowded", 420);
      try {
        const [area, scrolled, at] = [
          await box(panel(page)),
          await box(panel(page).locator(".k2-lightbox-details")),
          await box(foot(page)),
        ];
        expect(at.y + at.height).toBeLessThanOrEqual(area.y + area.height + 1);
        expect(scrolled.height).toBeGreaterThan(100);
      } finally {
        await page.context().close();
      }
    }
  });

  test("of two facts for a place the first stands there, the other stays a row, and development says so", async () => {
    const page = await load({ files: "bare,twice" });
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    try {
      await page.evaluate(() => (window as unknown as { showFile: (index: number) => void }).showFile(1));
      await ready(page);
      expect(await list(page).locator("> div > dt").allTextContents()).toEqual([
        "Changed on Friday, 09:12",
        "Second heading",
        "Second folder",
        "File",
      ]);
      expect(await list(page).locator("[data-heading]").count()).toBe(1);
      expect(await foot(page).locator("dt").allTextContents()).toEqual(["Folder"]);
      expect(warnings.filter((text) => text.startsWith("Lightbox:")).sort()).toEqual([
        'Lightbox: "Twice.zip" has two facts for the foot; the first stands there, the others stay rows.',
        'Lightbox: "Twice.zip" has two facts for the heading; the first stands there, the others stay rows.',
      ]);
    } finally {
      await page.context().close();
    }
  });

  for (const width of [1440, 390])
    test(`${width} px: a heading and a foot on the way show nothing, and no row moves while the file loads`, async () => {
      let answer = () => {};
      const hold = new Promise<void>((done) => {
        answer = done;
      });
      const page = await load({ files: "awaiting", width, phone: width === 390, hold });
      const rows = () => list(page).locator("> div");
      const places = () =>
        rows().evaluateAll((all) => all.map((row) => [row.getBoundingClientRect().top, row.getBoundingClientRect().height]));
      try {
        if (width === 390) await infoButton(page).click();
        await panel(page).waitFor();
        await settled(page);
        await list(page).locator("[data-heading]").waitFor({ state: "hidden" });
        expect(await panel(page).ariaSnapshot()).not.toContain("Changed on Friday");
        expect(await foot(page).count()).toBe(0);
        const before = await places();
        expect(before.length).toBe(3);
        await page.evaluate(() => (window as unknown as { arriveAtPlaces: () => void }).arriveAtPlaces());
        answer();
        await ready(page);
        await foot(page).waitFor();
        await settled(page);
        expect(await list(page).locator("[data-heading] dd").textContent()).toBe("December 18, 2026");
        expect(await places()).toEqual(before);
      } finally {
        answer();
        await page.context().close();
      }
    });

  test("the pages of a PDF have no foot", async () => {
    const page = await load({ files: "placedPdf" });
    try {
      await ready(page);
      await pages(page).waitFor();
      expect(await foot(page).count()).toBe(0);
      await panel(page).getByRole("tab", { name: "Details" }).click();
      await foot(page).waitFor();
    } finally {
      await page.context().close();
    }
  });
});

// headless Chromium hides scrollbars, which would take away what a person sees of a box that scrolls
describe("what fits has nothing to scroll, with scrollbars drawn", () => {
  let barred: Browser;
  beforeAll(async () => {
    barred = await launchBrowser({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  }, 30_000);
  afterAll(async () => {
    await barred?.close();
  });

  for (const width of [1440, 390])
    test(`${width} px: a foot of one line, with a heading and without one, and the details above it`, async () => {
      // the last two have no foot: the shortest line of a file, and the settings of a table below the facts
      const page = await load({ files: "framed,footed,mystery,prices", width, phone: width === 390, from: barred });
      const boxes = () =>
        panel(page)
          .locator(".k2-lightbox-details, [data-foot]")
          .evaluateAll((all) =>
            all.map((element) => [element.scrollHeight - element.clientHeight, (element as HTMLElement).offsetWidth - element.clientWidth]),
          );
      try {
        await ready(page);
        if (width === 390) await infoButton(page).click();
        await panel(page).waitFor();
        for (const [at, count] of [2, 2, 1, 1].entries()) {
          await page.evaluate((next) => (window as unknown as { showFile: (index: number) => void }).showFile(next), at);
          await ready(page);
          await settled(page);
          expect([at, await boxes()]).toEqual([at, Array.from({ length: count }, () => [0, 0])]);
          // only Chromium makes a box that scrolls a stop of its own
          if (browserName !== "chromium" || count === 1) continue;
          await panel(page).getByRole("button", { name: "Close details" }).focus();
          for (let press = 0; press < 3; press++) {
            await page.keyboard.press("Tab");
            expect(await page.evaluate(() => !!document.activeElement?.closest("[data-foot]"))).toBe(false);
          }
        }
      } finally {
        await page.context().close();
      }
    });
});

test("a converted workbook counts sheets by its path, not by a name for people", async () => {
  const page = await load({ files: "converted,calculated" });
  const says = (words: string) =>
    page.locator(".k2-lightbox-head").getByText(words, { exact: true }).first().waitFor({ state: "attached" });
  try {
    await ready(page);
    await says("Page 1 / 3");
    await page.evaluate(() => (window as unknown as { showFile: (index: number) => void }).showFile(1));
    await ready(page);
    await says("Sheet 1 / 3");
  } finally {
    await page.context().close();
  }
});

describe("keys and focus", () => {
  test("i opens and closes it, never in a field, and the focus of a closed panel goes to its button", async () => {
    const page = await load({ files: "offer,chart" });
    const count = () => panel(page).count();
    const focused = () => infoButton(page).evaluate((button) => document.activeElement === button);
    try {
      await ready(page);
      await page.keyboard.press("i");
      expect(await count()).toBe(0);
      await page.keyboard.press("i");
      expect(await count()).toBe(1);
      await page.getByRole("textbox", { name: "Page" }).focus();
      await page.keyboard.press("i");
      expect(await count()).toBe(1);
      await page.getByRole("button", { name: "Find in document" }).click();
      await page.getByRole("searchbox").press("i");
      expect(await count()).toBe(1);
      await page.keyboard.press("Escape");
      await small(page, 1).focus();
      await page.keyboard.press("i");
      expect([await count(), await focused()]).toEqual([0, true]);
      await page.keyboard.press("Enter");
      expect(await count()).toBe(1);
      await panel(page).getByRole("button", { name: "Close details" }).click();
      expect([await count(), await focused()]).toEqual([0, true]);
      await page.keyboard.press("i");
      // the document keeps its own keys; in the panel they belong to the panel
      await panel(page).getByRole("tab", { name: "Details" }).click();
      await page.keyboard.press("PageDown");
      await settled(page);
      expect(await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollTop)).toBe(0);
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => (window as unknown as { viewerClosed: number }).viewerClosed)).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  test("Tab goes from the head to the file, the panel and the strip", async () => {
    const page = await load({ files: "offer,photo" });
    try {
      await ready(page);
      await infoButton(page).focus();
      const seen: string[] = [];
      for (let press = 0; press < 12; press++) {
        await page.keyboard.press("Tab");
        const part = await page.evaluate(() =>
          document.activeElement
            ?.closest(".k2-lightbox-head, .k2-lightbox-main, .k2-lightbox-panel, .k2-lightbox-strip")
            ?.classList.item(0),
        );
        if (part && seen.at(-1) !== part) seen.push(part);
      }
      expect(seen.slice(0, 4)).toEqual(["k2-lightbox-head", "k2-lightbox-main", "k2-lightbox-panel", "k2-lightbox-strip"]);
    } finally {
      await page.context().close();
    }
  });

  test("the keys stay in the panel when the file under the focus leaves", async () => {
    const page = await load({ files: "sheets,photo", search: "&embedded&initial=open" });
    try {
      await ready(page);
      await panel(page).locator(".k2-lightbox-sheets button").first().focus();
      await page.keyboard.press("ArrowRight");
      await ready(page);
      expect(await panel(page).evaluate((element) => document.activeElement === element)).toBe(true);
      await page.keyboard.press("ArrowLeft");
      expect(await page.locator(".k2-lightbox-name b").textContent()).toBe("Calculation.xlsx");
    } finally {
      await page.context().close();
    }
  });
});

describe("from below", () => {
  const closed = (page: Page) => panel(page).waitFor({ state: "detached" });
  const open = async (page: Page) => {
    await infoButton(page).click();
    await panel(page).waitFor();
    await settled(page);
  };
  const viewerOpen = (page: Page) => page.evaluate(() => (window as unknown as { viewerClosed: number }).viewerClosed === 0);

  test("a phone shows both tabs of a PDF; a page closes it and shows that page", async () => {
    const page = await load({ files: "offer,sheets", width: 390, phone: true });
    try {
      await ready(page);
      expect(await panel(page).count()).toBe(0);
      await open(page);
      expect(await panel(page).getByRole("tab").allTextContents()).toEqual(["Pages", "Details"]);
      const box = (await panel(page).boundingBox())!;
      expect([box.x, box.width, box.y + box.height]).toEqual([0, 390, 844]);
      expect(box.height).toBeLessThanOrEqual(560);
      await small(page, 4).click();
      await closed(page);
      expect(await page.locator(".k2-lightbox-jump").inputValue()).toBe("4");
      expect((await reading(page)).page).toBe(3);
      await open(page);
      await panel(page).getByRole("tab", { name: "Details" }).click();
      await settled(page);
      const other = (await panel(page).boundingBox())!;
      expect([other.y, other.height]).toEqual([box.y, box.height]);
      await panel(page).getByRole("button", { name: "Close details" }).click();
      await closed(page);
      await page.locator(".k2-lightbox-strip").getByRole("button", { name: "Calculation.xlsx" }).first().click();
      await ready(page);
      await open(page);
      await panel(page)
        .getByRole("button", { name: /Fittings/ })
        .click();
      await closed(page);
      expect(await page.locator("[data-cell='1:0']").textContent()).toBe("Board 1");
      expect(await viewerOpen(page)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  test("Escape, a press beside it and i close it alone, and its keys stay in it", async () => {
    const page = await load({ files: "offer,photo", width: 800 });
    const focused = () => infoButton(page).evaluate((button) => document.activeElement === button);
    try {
      await ready(page);
      await open(page);
      await page.keyboard.press("Escape");
      await closed(page);
      expect([await viewerOpen(page), await focused()]).toEqual([true, true]);
      await open(page);
      await page.mouse.click(400, 120);
      await closed(page);
      expect(await viewerOpen(page)).toBe(true);
      await page.keyboard.press("i");
      await panel(page).waitFor();
      await settled(page);
      await panel(page).getByRole("tab", { name: "Pages" }).focus();
      await page.keyboard.press("ArrowRight");
      expect(await panel(page).getByRole("tab", { selected: true }).textContent()).toBe("Details");
      await panel(page).getByRole("button", { name: "Close details" }).focus();
      await page.keyboard.press("ArrowRight");
      expect(await page.locator(".k2-lightbox-name b").textContent()).toBe("Offer.pdf");
      await page.keyboard.press("i");
      await closed(page);
      expect([await viewerOpen(page), await focused()]).toEqual([true, true]);
    } finally {
      await page.context().close();
    }
  });

  test("a narrow viewer in a wide page uses it too, by its own width", async () => {
    const page = await load({ files: "offer", width: 1440, pane: 480, search: "&embedded&initial=open" });
    try {
      await ready(page);
      await settled(page);
      // a viewer in a page does not cover the page by itself
      expect(await panel(page).count()).toBe(0);
      await open(page);
      const box = (await panel(page).boundingBox())!;
      expect([box.x, box.width, box.y + box.height]).toEqual([400, 640, 900]);
      await page.keyboard.press("Escape");
      await closed(page);
      expect(await viewer(page).count()).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  /** A finger that goes down over the sheet, from `from` px below its top. */
  const swipeDown = async (page: Page, from: number) => {
    const box = (await panel(page).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const at = (y: number) => [{ x: 120, y: box.y + from + y }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
    for (let step = 1; step <= 8; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(step * 40) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  test.if(browserName === "chromium")("a swipe down closes it and not the viewer, over its head and over its content", async () => {
    const page = await load({ files: "photo", width: 390, phone: true });
    try {
      await ready(page);
      for (const from of [20, 160]) {
        await open(page);
        await swipeDown(page, from);
        await closed(page);
        expect(await viewerOpen(page)).toBe(true);
      }
    } finally {
      await page.context().close();
    }
  });
});

describe("how it looks", () => {
  // forced colours drop backgrounds and shadows; WebKit has no such mode
  test.if(browserName === "chromium")("forced colours still mark the page, the tab and the sheet", async () => {
    const page = await load({ files: "offer,sheets", width: 1440 });
    const line = (selector: string, pseudo?: string) =>
      page.locator(selector).evaluate((element, of) => {
        const style = getComputedStyle(element, of);
        return of ? `${style.borderBottomWidth} ${style.borderBottomStyle}` : `${style.outlineWidth} ${style.outlineStyle}`;
      }, pseudo);
    try {
      await page.emulateMedia({ forcedColors: "active" });
      await ready(page);
      await drawnInView(page);
      await settled(page);
      expect(await line('.k2-lightbox-pages [aria-current="page"] > span')).toBe("2px solid");
      expect(await line('.k2-lightbox-panel-tabs [aria-selected="true"]', "::after")).toBe("2px solid");
      await shot(page, "chromium-1440-forced-offer-open");
      await page.keyboard.press("ArrowRight");
      await ready(page);
      await settled(page);
      expect(await line('.k2-lightbox-sheets [aria-pressed="true"]')).toBe("2px solid");
      await shot(page, "chromium-1440-forced-sheets-open");
    } finally {
      await page.context().close();
    }
  });

  const five = ["offer", "sheets", "prices", "photo", "archive"];
  for (const { width, phone, dark, lang } of [
    { width: 1440, lang: "de" },
    { width: 1440, dark: true, lang: "en" },
    { width: 1100, lang: "en" },
    { width: 390, phone: true, lang: "de" },
    { width: 390, phone: true, dark: true, lang: "en" },
    { width: 360, phone: true, lang: "en" },
  ] as { width: number; phone?: boolean; dark?: boolean; lang: string }[])
    test.if(Boolean(shots))(`${width} px${dark ? " in dark mode" : ""}`, async () => {
      const page = await load({ files: five.join(","), width, phone, dark, search: `&lang=${lang}` });
      const file = (name: string) => `${browserName}-${width}${dark ? "-dark" : ""}-${name}`;
      try {
        await ready(page);
        for (const [at, name] of five.entries()) {
          await page.evaluate((next) => (window as unknown as { showFile: (index: number) => void }).showFile(next), at);
          await ready(page);
          if (await panel(page).count()) await infoButton(page).click();
          await shot(page, file(`${name}-closed`));
          await infoButton(page).click();
          await panel(page).waitFor();
          if (name === "offer") await drawnInView(page);
          await shot(page, file(`${name}-open`));
          if (name === "offer") {
            await panel(page).getByRole("tab").nth(1).click();
            await shot(page, file(`${name}-details`));
            await panel(page).getByRole("tab").nth(0).click();
          }
          if (name === "prices") {
            await panel(page).locator(".k2-lightbox-field button").first().click();
            await page.getByRole("menuitemradio").nth(2).click();
            await page.getByRole("menu").waitFor({ state: "detached" });
            await shot(page, file(`${name}-wrong`));
            await panel(page).getByRole("radio").nth(1).click();
            await shot(page, file(`${name}-text`));
            await page.evaluate(() => localStorage.clear());
          }
          if (phone) {
            await panel(page).locator(".k2-lightbox-panel-head > button").click();
            await panel(page).waitFor({ state: "detached" });
          }
        }
      } finally {
        await page.context().close();
      }
    });
});
