import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { files as archive } from "@k2b/stdlib/browser";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../ui/test/browser";
import { pdfFixture, scanFixture } from "../../../ui/test/pdf-fixture";

// Files shows a file small in its details and large in the Lightbox of @k2b/ui: pictures and videos from a short-lived
// lease, PDFs from Files' own inline address, texts and tables read through Cloud, and the commands the preview dialog
// had. pdf.js, the top layer and range requests need a real engine, so the harness is an ES module with its chunks, as
// in the app. The page and the storage are two servers: as in an installation, the storage has an origin of its own
// and sends no CORS headers. A route of Playwright cannot stand in for it, because it adds those headers by itself.
const ui = new URL("../../../ui/", import.meta.url).pathname;
const appCss = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8").replace(
  /^@(import|source|custom-variant)[^\n]*\n/gm,
  "",
);

const buildHarness = async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./FileLightbox.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "harness.js", chunk: "chunk-[hash].js", asset: "[name]-[hash].[ext]" },
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-file-lightbox-test",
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
  if (!build.success) throw new AggregateError(build.logs, "File Lightbox harness build failed");
  return new Map(
    await Promise.all(
      build.outputs.map(
        async (output): Promise<[string, [string, Buffer]]> => [
          `/${basename(output.path)}`,
          [output.path.endsWith(".js") ? "text/javascript; charset=utf-8" : output.type, Buffer.from(await output.arrayBuffer())],
        ],
      ),
    ),
  );
};

const assets = await buildHarness();
const sheets: Record<string, [string, string]> = {
  "/app.css": ["text/css", appCss],
  "/styles.css": ["text/css", readFileSync(`${ui}dist/styles.css`, "utf8") + readFileSync(`${ui}dist/v2.css`, "utf8")],
  "/tabler.css": ["text/css", readFileSync(`${ui}dist/tabler.css`, "utf8")],
};
const html = (lang: string) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/styles.css">` +
  `</head><body class="k2b-ui" data-theme="light"><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`;

const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const workbook = await archive.createZip([
  {
    filename: "xl/workbook.xml",
    source: `<workbook xmlns:r="${relationships}"><sheets><sheet name="Tents" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  },
  {
    filename: "xl/_rels/workbook.xml.rels",
    source: `<Relationships><Relationship Id="rId1" Type="${relationships}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  },
  {
    filename: "xl/worksheets/sheet1.xml",
    // the table starts in B3, as it often does in a workbook made to be printed
    source: `<worksheet><sheetData><row r="3">${["Item", "Count", "Price"].map((word, at) => `<c r="${"BCD"[at]}3" t="inlineStr"><is><t>${word}</t></is></c>`).join("")}</row><row r="4"><c r="B4" t="inlineStr"><is><t>Pavilion</t></is></c><c r="C4"><v>3</v></c><c r="D4"><v>4711</v></c></row></sheetData></worksheet>`,
  },
]);
/** Invented demo files. */
const files: Record<string, [string, string | Buffer]> = {
  "README.md": [
    "text/markdown",
    "# Summer party 2026\n\nEverything the organising team needs.\n\n- Grill\n- Drinks\n\nVenue: [Riverside meadow](https://example.org/meadow)\n",
  ],
  "Packing_list.txt": ["text/plain", "Packing list\n\n- Pavilion 6 x 3 m\n- Stage platforms (4)\n"],
  "Stock.csv": ["text/csv", "Item;Count\nPavilion;3\nStage platform;4\nExtension lead;12\n"],
  "Settings.json": ["application/json", JSON.stringify({ venue: "Riverside meadow", guests: 180 }, null, 2)],
  "Costs.xlsx": ["application/octet-stream", Buffer.from(workbook)],
  "Minutes.docx": ["application/octet-stream", "PK"],
  "Song.mp3": ["audio/mpeg", "ID3"],
  "Poster.svg": [
    "image/svg+xml",
    `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#0e7490"/></svg>`,
  ],
  "Report.pdf": ["application/pdf", Buffer.from(pdfFixture(3, 2))],
  "Clip.webm": ["video/webm", readFileSync(`${ui}test/media/landscape-320x180.webm`)],
  "Archive.zip": ["application/zip", "PK"],
  "Fax.pdf": ["application/pdf", scanFixture("CCITTFaxDecode-425")],
  "Scan.pdf": ["application/pdf", scanFixture("JPXDecode-850")],
};
const all = Object.entries(files).map(([name, [, body]]) => ({ name, size: Buffer.byteLength(body) }));

setDefaultTimeout(30_000);
const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
/** Set FILES_SHOTS to a folder to keep screenshots of the states the tests reach. */
const shots = process.env.FILES_SHOTS;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Session = {
  tab: Page;
  errors: string[];
  /** The leases a page asked for, with why. */
  leases: { name: string; intent: string }[];
  /** The bytes a page read through Cloud. */
  contents: string[];
  failing: Set<string>;
  /** Settles with the first `Range` header the video's lease answered with 206 and part of the clip. */
  ranged: PromiseWithResolvers<string>;
};
/** What the two servers remember of the running test; the tests of a file run one after another. */
let session: Omit<Session, "tab" | "errors">;
const body = (name: string) => (files[name] ? new Uint8Array(Buffer.from(files[name][1])) : undefined);

/** The object storage: its own origin, no CORS headers. */
const storageServer = () =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const name = Buffer.from(new URL(request.url).pathname.slice("/objects/".length), "hex").toString();
      const bytes = body(name);
      if (!bytes) return new Response(null, { status: 404 });
      const video = files[name]![0].startsWith("video/");
      const type = video ? "application/octet-stream" : files[name]![0];
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "");
      if (!range) return new Response(bytes, { headers: { "content-type": type, "accept-ranges": "bytes" } });
      const first = Number(range[1]);
      const last = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
      if (video) session.ranged.resolve(range[0]);
      return new Response(bytes.subarray(first, last + 1), {
        status: 206,
        headers: { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${first}-${last}/${bytes.length}` },
      });
    },
  });
/** Cloud: the page, and Files' answers to it. */
const cloudServer = () =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = decodeURIComponent(url.pathname);
      if (path === "/") return new Response(html("en"), { headers: { "content-type": "text/html" } });
      if (path === "/api/filesv2/bases/personal/download") {
        const input: { path: string; intent: string } = await request.json();
        const name = input.path.split("/").at(-1)!;
        session.leases.push({ name, intent: input.intent });
        if (session.failing.delete(name)) return Response.json({ code: "unavailable", message: "Storage is unavailable" }, { status: 503 });
        return Response.json({
          url: new URL(`/objects/${Buffer.from(name).toString("hex")}`, storage.url).href,
          method: "GET",
          expires: "2026-09-28T11:00:00.000Z",
        });
      }
      if (path === "/api/filesv2/bases/personal/content") {
        const input: { path: string; intent: string } = await request.json();
        const name = input.path.split("/").at(-1)!;
        session.contents.push(input.intent === "open" ? name : `${name} (${input.intent})`);
        if (session.failing.delete(name)) return Response.json({ code: "unavailable", message: "Storage is unavailable" }, { status: 503 });
        return new Response(body(name) ?? "PK", {
          headers: { "content-type": files[name]?.[0] ?? "application/octet-stream", etag: '"r-1"' },
        });
      }
      if (path.startsWith("/app/filesv2/pdf/personal/"))
        return new Response(body(path.split("/").at(-1)!), { headers: { "content-type": "application/pdf" } });
      if (path === "/api/filesv2/bases/personal/preview") {
        const name = url.searchParams.get("path")!.split("/").at(-1)!;
        // The service keeps the first 2 KB of a text and draws pages and pictures; here only the text is asked for.
        if (url.searchParams.get("size") === "text" && files[name])
          return new Response(body(name)!.subarray(0, 2048), { headers: { "content-type": "text/plain; charset=utf-8" } });
        if (name === "Report.pdf" || name === "Minutes.docx")
          return new Response(firstPage, { headers: { "content-type": "image/svg+xml" } });
        if (name === "Ledger.xls") return new Response(printedTable, { headers: { "content-type": "image/svg+xml" } });
        if (name === "Welcome.pptx") return new Response(slide, { headers: { "content-type": "image/svg+xml" } });
        // still being drawn: the browser is told to ask again
        if (name === "Draft.docx") return new Response(null, { status: 202, headers: { "retry-after": "8" } });
        return Response.json({ code: "preview_unsupported", message: "" }, { status: 404 });
      }
      const asset = sheets[path] ?? assets.get(path);
      if (asset)
        return new Response(typeof asset[1] === "string" ? asset[1] : new Uint8Array(asset[1]), { headers: { "content-type": asset[0] } });
      if (path.endsWith(".woff2")) return new Response(Bun.file(`${ui}dist${path}`), { headers: { "content-type": "font/woff2" } });
      return new Response(null, { status: 404 });
    },
  });
const firstPage = `<svg xmlns="http://www.w3.org/2000/svg" width="226" height="320"><rect width="100%" height="100%" fill="#fff"/><rect x="20" y="30" width="150" height="10" fill="#1e3a8a"/></svg>`;
const slide = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="100%" height="100%" fill="#1e3a8a"/></svg>`;
/** A spreadsheet as it prints: a small table inside wide margins; its first cell is dark. */
const printedTable = `<svg xmlns="http://www.w3.org/2000/svg" width="905" height="1280"><rect width="100%" height="100%" fill="#fff"/><rect x="90" y="115" width="70" height="15" fill="#111827"/><rect x="190" y="115" width="70" height="15" fill="#6b7280"/><rect x="90" y="140" width="70" height="15" fill="#6b7280"/></svg>`;
let storage: ReturnType<typeof storageServer>;
let cloud: ReturnType<typeof cloudServer>;
beforeAll(() => {
  storage = storageServer();
  cloud = cloudServer();
});
afterAll(() => {
  storage?.stop(true);
  cloud?.stop(true);
});

const start = async (options: BrowserContextOptions): Promise<Session> => {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const tab = await context.newPage();
  tab.setDefaultTimeout(12_000);
  session = { leases: [], contents: [], failing: new Set(), ranged: Promise.withResolvers<string>() };
  const errors = pageErrors(tab);
  await tab.goto(cloud.url.href);
  await tab.waitForFunction(() => !!window.preview);
  return { tab, errors, ...session };
};
const show = async (tab: Page, name: string, options: { editable?: boolean; readOnly?: boolean } = {}) => {
  await tab.evaluate(([list, name, options]) => window.preview.open(list, name, options), [all, name, options] as const);
  await tab.locator("dialog.k2-lightbox[open]").waitFor();
};
const nameShown = (tab: Page) => tab.locator(".k2-lightbox-name b").textContent();
const actions = (tab: Page) =>
  tab
    .locator(".k2-lightbox-actions")
    .locator("button:visible, a:visible")
    .evaluateAll((controls) => controls.map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim()));

/** Chooses a command from the viewer's "…" menu. */
const choose = async (tab: Page, command: string) => {
  await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
  await tab.getByRole("menuitem", { name: command, exact: true }).click();
};

describe("Files in the Lightbox", () => {
  test("a README keeps its heading and the head its file name; the editor opens from the head, read-only says so", async () => {
    const { tab, errors } = await start(desktop);
    try {
      await show(tab, "README.md", { editable: true });
      await tab.locator(".k2b-content-markdown h1", { hasText: "Summer party 2026" }).waitFor();
      expect(await nameShown(tab)).toBe("README.md");
      expect(await actions(tab)).toEqual(["Open", "Print", "Download", "More actions", "Close"]);
      // Files' own commands stand with their words in "…".
      await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
      expect(await tab.getByRole("menuitem").allInnerTexts()).toEqual(["Open", "Copy text", "Share publicly", "Download"]);
      await tab.keyboard.press("Escape");
      await tab.getByRole("menu").waitFor({ state: "detached" });
      await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "Open", exact: true }).click();
      expect(await tab.evaluate(() => window.preview.edits)).toEqual(["README.md"]);
      if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-markdown-light-1440.png` });
      await tab.keyboard.press("Escape");
      await show(tab, "README.md", { editable: true, readOnly: true });
      await tab.getByRole("button", { name: "Open read-only" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("text copies its content; Download runs Files' own download", async () => {
    const { tab } = await start(desktop);
    // A stand-in keeps what Copy writes.
    await tab.evaluate(() => {
      const copied: string[] = [];
      Object.assign(window, { copied });
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => void copied.push(value) } });
    });
    try {
      await show(tab, "Packing_list.txt");
      await tab.getByText("Stage platforms (4)").waitFor();
      await choose(tab, "Copy text");
      await tab.waitForFunction(() => (window as unknown as { copied: string[] }).copied.some((value) => value.includes("Pavilion")));
      await tab.getByRole("button", { name: "Download" }).click();
      expect(await tab.evaluate(() => window.preview.downloads)).toEqual(["Packing_list.txt"]);
    } finally {
      await tab.context().close();
    }
  });

  test("texts and tables open although the storage lets no other origin read it; Cloud serves their bytes", async () => {
    const session = await start(desktop);
    const { tab, errors } = session;
    try {
      const stage = tab.locator(".k2-lightbox-stage");
      for (const [name, words] of [
        ["README.md", "Everything the organising team needs."],
        ["Packing_list.txt", "Stage platforms (4)"],
        ["Settings.json", "Riverside meadow"],
        ["Stock.csv", "Extension lead"],
        ["Costs.xlsx", "4,711"],
      ] as const) {
        await show(tab, name);
        await stage.getByText(words).first().waitFor();
        if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-${name}-light-1440.png` });
        await tab.keyboard.press("Escape");
      }
      // No read of the page goes to the storage, so no installation needs CORS rules on its bucket.
      expect(session.leases).toEqual([]);
      expect(session.contents).toEqual(["README.md", "Packing_list.txt", "Settings.json", "Stock.csv", "Costs.xlsx"]);
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("a picture comes from a fresh lease; a failed lease offers Try again, which asks for a new one", async () => {
    const session = await start(desktop);
    const { tab } = session;
    try {
      session.failing.add("Poster.svg");
      await show(tab, "Poster.svg");
      await tab.getByRole("button", { name: "Try again" }).click();
      await tab.locator(".k2-lightbox-image").waitFor();
      expect(session.leases).toEqual([
        { name: "Poster.svg", intent: "open" },
        { name: "Poster.svg", intent: "open" },
      ]);
      if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-bild-light-1440.png` });
    } finally {
      await tab.context().close();
    }
  });

  test("a PDF draws from Files' inline address, offers a new tab, and shows its page; ← and → step through the folder", async () => {
    const { tab } = await start(desktop);
    try {
      await show(tab, "Report.pdf");
      await tab.locator('.k2-lightbox [data-pdf-page="0"] img').waitFor();
      await tab.waitForFunction(() => document.querySelector(".k2-lightbox-page")?.textContent === "Page 1 / 3");
      expect(await actions(tab)).toEqual(["Find in document", "Open in new tab", "Print", "Download", "More actions", "Close"]);
      if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-pdf-light-1440.png` });
      await tab.locator(".k2-lightbox-stage").focus();
      await tab.keyboard.press("ArrowLeft");
      expect(await nameShown(tab)).toBe("Poster.svg");
      await tab.keyboard.press("ArrowRight");
      await tab.keyboard.press("ArrowRight");
      expect(await nameShown(tab)).toBe("Clip.webm");
    } finally {
      await tab.context().close();
    }
  });

  for (const [file, decoder] of [
    ["Fax.pdf", "jbig2"],
    ["Scan.pdf", "openjpeg"],
  ] as const) {
    test(`${file} loads its local ${decoder} decoder through the Files bundle and paints the scan`, async () => {
      const { tab, errors } = await start(desktop);
      try {
        const decoders: string[] = [];
        tab.on("response", (response) => {
          if (/pdf-viewer-(openjpeg|jbig2)-/.test(response.url()) && response.ok()) decoders.push(response.url());
        });
        await show(tab, file);
        const ink = await tab.locator('.k2-lightbox [data-pdf-page="0"] img').evaluate(async (image) => {
          if (!(image instanceof HTMLImageElement)) throw new Error("Missing scan");
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = 64;
          canvas.height = 90;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Missing canvas");
          context.drawImage(image, 0, 0, 64, 90);
          const data = context.getImageData(0, 0, 64, 90).data;
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i]! < 100 && data[i + 3]! > 240) dark++;
          return dark;
        });
        expect(ink).toBeGreaterThan(1000);
        expect(decoders).toEqual([expect.stringContaining(`${cloud.url.href}pdf-viewer-${decoder}-`)]);
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
  }

  test("a video streams from its lease by range requests and keeps the arrow keys for seeking", async () => {
    const session = await start(desktop);
    const { tab } = session;
    try {
      // WebKit also reports a stand-in for the media request with status 0 and no headers; the lease's own answer follows.
      const lease = tab.waitForResponse((response) => new URL(response.url()).pathname.startsWith("/objects/") && response.status() !== 0);
      await show(tab, "Clip.webm");
      // The lease offers byte ranges, so the player can seek without reading the whole file first.
      expect((await lease).headers()["accept-ranges"]).toBe("bytes");
      await tab.locator("video.k2-lightbox-video").waitFor();
      await tab.waitForFunction(() => (document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.readyState ?? 0) >= 1);
      // → seeks in the video instead of stepping to the next file, in every engine and wherever the focus is. The player
      // starts at 0.001 s on purpose (`#t=0.001` in VideoPlayer), so Safari shows the first frame without a poster; the
      // three-second clip ends before five seconds, so → reaches its end.
      const video = () =>
        tab.evaluate(() => {
          const element = document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")!;
          return { time: element.currentTime, duration: element.duration };
        });
      const start = await video();
      await tab.keyboard.press("ArrowRight");
      const forward = Math.min(start.duration, start.time + 5) - 0.1;
      await tab.waitForFunction(
        (target) => document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")!.currentTime >= target,
        forward,
      );
      expect(await nameShown(tab)).toBe("Clip.webm");
      await tab.keyboard.press("ArrowLeft");
      await tab.waitForFunction(
        (target) => document.querySelector<HTMLVideoElement>("video.k2-lightbox-video")!.currentTime < target,
        start.time + 1,
      );
      expect(await nameShown(tab)).toBe("Clip.webm");
      // When an engine asks for a range is its own choice: Chromium starts with one, WebKit may read the small clip with
      // one plain GET first and asks for ranges to probe its end and to seek. Either way the lease answers part of it (#3249).
      expect(await session.ranged.promise).toMatch(/^bytes=\d+-\d*$/);
    } finally {
      await tab.context().close();
    }
  });

  test("a file without a preview offers Download in its place", async () => {
    const { tab } = await start(desktop);
    try {
      await show(tab, "Archive.zip");
      await tab.getByText("There is no preview for this file").waitFor();
      await tab.locator(".k2-lightbox-notice").getByRole("button", { name: "Download" }).click();
      expect(await tab.evaluate(() => window.preview.downloads)).toEqual(["Archive.zip"]);
    } finally {
      await tab.context().close();
    }
  });

  test("a phone shows the file across the screen with navigation in the strip", async () => {
    const { tab } = await start(phone);
    try {
      await show(tab, "Poster.svg");
      await tab.locator(".k2-lightbox-image").waitFor();
      expect(
        await tab
          .locator(".k2-lightbox-strip .k2-lightbox-edge")
          .first()
          .evaluate((button) => getComputedStyle(button).display),
      ).toBe("grid");
      await settled(tab);
      if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-bild-light-390.png` });
    } finally {
      await tab.context().close();
    }
  });
});

describe("the small preview", () => {
  const shown = {
    "README.md": "Everything the organising team needs.",
    "Packing_list.txt": "Stage platforms (4)",
    "Settings.json": "Riverside meadow",
    "Stock.csv": "Extension lead",
    "Costs.xlsx": "Pavilion",
  };
  /** What the preview service draws as a page. */
  const drawn = ["Report.pdf", "Minutes.docx", "Ledger.xls"];
  const names = [...Object.keys(shown), ...drawn, "Poster.svg", "Clip.webm", "Song.mp3"];
  const small = (tab: Page) =>
    tab.evaluate(
      (files) => window.preview.small(files),
      names.map((name) => all.find((file) => file.name === name) ?? { name, size: 2 }),
    );

  test("is one frame with one button for every type, and never counts as opening the file", async () => {
    const session = await start(desktop);
    const { tab, errors } = session;
    try {
      await small(tab);
      for (const [name, words] of Object.entries(shown)) await tab.getByLabel(name, { exact: true }).getByText(words).first().waitFor();
      for (const name of [...drawn, "Poster.svg", "Clip.webm"])
        await tab.getByLabel(name, { exact: true }).locator("[data-ready]").waitFor({ state: "attached" });
      await tab.getByLabel("Song.mp3", { exact: true }).locator(".k2b-file-type-icon").waitFor();
      const frames = await tab.locator("section").evaluateAll((sections) =>
        sections.map((section) => {
          const frame = section.querySelector<HTMLElement>(".filesv2-glance")!;
          const style = getComputedStyle(frame);
          return {
            height: Math.round(frame.getBoundingClientRect().height),
            radius: style.borderTopLeftRadius,
            border: style.borderTopWidth,
            buttons: [...section.querySelectorAll("button, a, [tabindex='0'], [controls]")]
              .filter((control) => !control.closest("[inert]"))
              .map((control) => control.getAttribute("aria-label")),
          };
        }),
      );
      expect(frames).toEqual(names.map(() => ({ height: 275, radius: "8px", border: "0px", buttons: ["Open large preview"] })));
      // A frame of a video or an SVG needs an address, but looking at the details is not opening the file.
      expect(session.leases.map((lease) => lease.intent)).toEqual(["preview", "preview"]);
      expect(session.contents).toEqual(["Costs.xlsx (preview)"]);
      if (shots) await tab.screenshot({ path: `${shots}/files-small-light-1440.png`, fullPage: true });
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("lays every document on the same sheet, and a spreadsheet starts with its first cells", async () => {
    const { tab, errors } = await start(desktop);
    try {
      await small(tab);
      for (const [name, words] of Object.entries(shown)) await tab.getByLabel(name, { exact: true }).getByText(words).first().waitFor();
      for (const name of drawn) await tab.getByLabel(name, { exact: true }).locator("img[data-ready]").waitFor();
      const documents = [...Object.keys(shown), ...drawn];
      const edges = await Promise.all(
        documents.map((name) =>
          tab.getByLabel(name, { exact: true }).evaluate((section) => {
            const frame = section.querySelector(".filesv2-glance")!.getBoundingClientRect();
            const sheet = section.querySelector(".filesv2-glance__sheet, .filesv2-thumbnail")!;
            const box = sheet.getBoundingClientRect();
            const content = (sheet.querySelector("img") ?? sheet.firstElementChild!).getBoundingClientRect();
            return {
              edges: [box.left - frame.left, box.top - frame.top, frame.right - box.right, frame.bottom - box.bottom].map(Math.round),
              // nothing of the ground shows through the sheet
              filled: content.width >= box.width - 1,
            };
          }),
        ),
      );
      expect(Object.fromEntries(documents.map((name, at) => [name, edges[at]]))).toEqual(
        Object.fromEntries(documents.map((name) => [name, { edges: [16, 16, 16, 16], filled: true }])),
      );
      // A workbook is the same table as a CSV, from its first filled cell on, in the reader's numbers.
      expect(
        await tab
          .getByLabel("Costs.xlsx", { exact: true })
          .locator("tr")
          .evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))),
      ).toEqual([
        ["Item", "Count", "Price"],
        ["Pavilion", "3", "4,711"],
      ]);
      // An older format comes as the page it prints. The first cell of its table, 90 by 115 px inside a page of 905 px,
      // stands in the sheet's corner.
      const cell = await tab.getByLabel("Ledger.xls", { exact: true }).evaluate((section) => {
        const sheet = section.querySelector(".filesv2-thumbnail")!.getBoundingClientRect();
        const page = section.querySelector("img")!.getBoundingClientRect();
        const scale = page.width / 905;
        return { left: page.left + 90 * scale - sheet.left, top: page.top + 115 * scale - sheet.top, height: 15 * scale };
      });
      expect(Math.abs(cell.left - 12)).toBeLessThanOrEqual(3);
      expect(Math.abs(cell.top - 10)).toBeLessThanOrEqual(3);
      expect(cell.height).toBeGreaterThanOrEqual(9);
      if (shots) await tab.screenshot({ path: `${shots}/files-small-sheets-light-1440.png`, fullPage: true });
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("a page still being drawn shows that it loads, a slide stands on a sheet of its own height, and a failed page is a sign", async () => {
    const { tab, errors } = await start(desktop);
    try {
      await tab.evaluate(() =>
        window.preview.small([
          { name: "Draft.docx", size: 2 },
          { name: "Welcome.pptx", size: 2 },
          { name: "Broken.docx", size: 2 },
          { name: "Torn.xlsx", size: 2 },
        ]),
      );
      const place = (name: string) => tab.getByLabel(name, { exact: true }).locator(".filesv2-thumbnail");
      const look = (name: string) =>
        place(name).evaluate((sheet) => {
          const frame = sheet.closest(".filesv2-glance")!.getBoundingClientRect();
          const box = sheet.getBoundingClientRect();
          const style = getComputedStyle(sheet);
          return {
            loading: style.backgroundImage.startsWith("linear-gradient"),
            ground: style.backgroundColor,
            line: style.boxShadow !== "none",
            edges: [box.left - frame.left, box.top - frame.top, frame.right - box.right, frame.bottom - box.bottom].map(Math.round),
          };
        });
      // before the loading sign may show, there is no white page either
      expect(await look("Draft.docx")).toMatchObject({ ground: "rgba(0, 0, 0, 0)", line: false, edges: [16, 16, 16, 16] });
      await tab.locator(".filesv2-thumbnail.k2b-skeleton").first().waitFor();
      expect(await look("Draft.docx")).toEqual({ loading: true, ground: "rgba(0, 0, 0, 0)", line: false, edges: [16, 16, 16, 16] });

      await place("Welcome.pptx").locator("img[data-ready]").waitFor();
      const [left, top, right, bottom] = (await look("Welcome.pptx")).edges;
      expect([left, right]).toEqual([16, 16]);
      expect(Math.abs(top! - bottom!)).toBeLessThanOrEqual(1);
      expect(
        await place("Welcome.pptx").evaluate((sheet) => sheet.clientHeight - sheet.querySelector("img")!.getBoundingClientRect().height),
      ).toBeLessThanOrEqual(1);

      // no page of a document, and a workbook that is none: the type's sign in the middle of the frame
      for (const name of ["Broken.docx", "Torn.xlsx"]) {
        await place(name).locator(".k2b-file-type-icon").waitFor();
        expect(await look(name)).toMatchObject({ loading: false, ground: "rgba(0, 0, 0, 0)", line: false, edges: [0, 0, 0, 0] });
      }
      if (shots) await tab.screenshot({ path: `${shots}/files-small-states-light-1440.png`, fullPage: true });
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("opens the file large from anywhere on it", async () => {
    const { tab } = await start(phone);
    try {
      await small(tab);
      const readme = tab.getByLabel("README.md", { exact: true });
      await readme.getByText("Everything the organising team needs.").waitFor();
      const box = (await readme.locator(".filesv2-glance").boundingBox())!;
      await tab.mouse.click(box.x + 24, box.y + box.height - 24);
      await tab.locator("dialog.k2-lightbox[open]").waitFor();
      if (shots) await tab.screenshot({ path: `${shots}/files-small-opened-light-390.png` });
    } finally {
      await tab.context().close();
    }
  });

  test("a folder's README is read in place, keeps its links, and says when it cannot be read", async () => {
    const session = await start(desktop);
    const { tab } = session;
    try {
      session.failing.add("README.md");
      await tab.evaluate(() => window.preview.readme({ name: "README.md", size: 700 }));
      await tab.getByText("Storage is unavailable").waitFor();
      await tab.getByRole("button", { name: "Try again" }).click();
      const words = tab.getByRole("link", { name: "Riverside meadow" });
      await words.waitFor();
      if (shots) await tab.screenshot({ path: `${shots}/files-readme-light-1440.png` });

      // Another folder: its own README, or its own failure, and never the words of the folder before.
      await tab.route("**/content", (route) => route.abort("connectionreset"));
      await tab.evaluate(() => window.preview.readme({ name: "Programme.md", size: 900 }));
      await tab.getByText("The preview could not be loaded").waitFor();
      expect(await words.count()).toBe(0);
    } finally {
      await tab.context().close();
    }
  });
});
