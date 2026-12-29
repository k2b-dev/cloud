import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { files as archive } from "@k2b/stdlib/browser";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { pdfFixture, scanFixture } from "../../../../../../packages/ui/test/pdf-fixture";
import { toneFixture } from "../../../../../../packages/ui/test/tone-fixture";

// Files shows a file small in its details and large in the Lightbox of @k2b/ui: pictures and videos from a short-lived
// lease, PDFs from Files' own inline address, texts and tables read through Cloud, and the commands the preview dialog
// had. pdf.js, the top layer and range requests need a real engine, so the harness is an ES module with its chunks, as
// in the app. The page and the storage are two servers: as in an installation, the storage has an origin of its own
// and sends no CORS headers. A route of Playwright cannot stand in for it, because it adds those headers by itself.
const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;
const appCss = ["app.css", "details.port.css"]
  .map((name) => readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8"))
  .join("\n")
  .replace(/^@(import|source|custom-variant)[^\n]*\n/gm, "");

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
  "Song.wav": ["audio/wav", toneFixture()],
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
const show = async (
  tab: Page,
  name: string,
  options: { editable?: boolean; readOnly?: boolean; author?: string; folder?: string } = {},
) => {
  await tab.evaluate(([list, name, options]) => window.preview.open(list, name, options), [all, name, options] as const);
  await tab.locator("dialog.k2-lightbox[open]").waitFor();
};
const nameShown = (tab: Page) => tab.locator(".k2-lightbox-name b").textContent();
const actions = (tab: Page) =>
  tab
    .locator(".k2-lightbox-actions")
    .locator("button:visible, a:visible")
    .evaluateAll((controls) => controls.map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim()));

/** The words of the "…" menu, which closes again. */
const entries = async (tab: Page) => {
  await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
  const words = (await tab.getByRole("menuitem").allInnerTexts()).map((entry) => entry.trim().split("\n")[0]);
  await tab.keyboard.press("Escape");
  await tab.getByRole("menu").waitFor({ state: "detached" });
  return words;
};

/** Chooses a command from the viewer's "…" menu. */
const choose = async (tab: Page, command: string) => {
  await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
  await tab.getByRole("menuitem", { name: command, exact: true }).click();
};

describe("Files in the Lightbox", () => {
  test("a README keeps its heading and the head its file name; the editor opens from the menu, read-only says so", async () => {
    const { tab, errors } = await start(desktop);
    try {
      await show(tab, "README.md", { editable: true });
      await tab.locator(".k2b-content-markdown h1", { hasText: "Summer party 2026" }).waitFor();
      expect(await nameShown(tab)).toBe("README.md");
      expect(await actions(tab)).toEqual(["Download", "More actions", "Details"]);
      // Files' own commands stand with their words in "…".
      expect(await entries(tab)).toEqual(["Open", "Copy text", "Share publicly", "Print"]);
      await choose(tab, "Open");
      expect(await tab.evaluate(() => window.preview.edits)).toEqual(["README.md"]);
      if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-markdown-light-1440.png` });
      await tab.keyboard.press("Escape");
      await show(tab, "README.md", { editable: true, readOnly: true });
      await tab.locator(".k2b-content-markdown h1").waitFor();
      expect((await entries(tab))[0]).toBe("Open read-only");
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("the details start with the day of the change and end with the folder; an unknown name has no line", async () => {
    const { tab } = await start(desktop);
    const facts = () => tab.locator(".k2-lightbox-panel dl > div:not([data-file])").allInnerTexts();
    const foot = tab.locator(".k2-lightbox-panel [data-foot] dd");
    const lines = (all: string[]) => all.map((fact) => fact.split("\n").map((line) => line.trim()));
    try {
      await show(tab, "Archive.zip", { author: "Mira Sample" });
      await tab.locator(".k2-lightbox-panel [data-file]").waitFor();
      expect(lines(await facts())).toEqual([
        ["Changed on Monday, 12:15 PM", "September 28, 2026"],
        ["Modified by", "Mira Sample"],
        ["Location", "Personal / Summer party"],
      ]);
      await tab.keyboard.press("Escape");
      await show(tab, "Archive.zip");
      await tab.locator(".k2-lightbox-panel [data-file]").waitFor();
      expect(lines(await facts()).map(([label]) => label)).toEqual(["Changed on Monday, 12:15 PM", "Location"]);
      expect(await foot.locator("[title]").getAttribute("title")).toBe("Personal / Summer party");
    } finally {
      await tab.context().close();
    }
  });

  for (const [width, options] of [
    [1440, desktop],
    [390, phone],
  ] as const)
    test(`${width} px: a long folder path gives way at its start and keeps its order, with names from the right too`, async () => {
      const { tab, errors } = await start(options);
      const folder = [
        "Associations and clubs of the region",
        "Summer festival planning and budget",
        "\u05d0\u05e8\u05db\u05d9\u05d5\u05df",
        "\u0627\u0644\u0635\u0648\u0631",
        "Riverside meadow",
      ];
      try {
        await show(tab, "Archive.zip", { folder: folder.join("/"), author: "Mira Sample" });
        if (width === 390) await tab.locator(".k2-lightbox-info button").click();
        const foot = tab.locator('[data-k2-part="Lightbox.Panel"] [data-foot] dd > span');
        await foot.waitFor();
        await settled(tab);
        const all = ["Personal", ...folder];
        expect(await foot.getAttribute("title")).toBe(all.join(" / "));
        expect(await foot.textContent()).toBe(all.join(" / "));
        const { box, names } = await foot.evaluate((element) => ({
          box: element.getBoundingClientRect().toJSON(),
          names: [...element.querySelectorAll("bdi")].map((name) => name.getBoundingClientRect().toJSON()),
        }));
        // one line: the last folder is whole at the right, the first ones are cut off at the left
        expect(box.height).toBeLessThan(30);
        const last = names.at(-1)!;
        expect(last.left).toBeGreaterThanOrEqual(box.left);
        expect(last.right).toBeLessThanOrEqual(box.right + 1);
        expect(names[0]!.right).toBeLessThanOrEqual(box.left);
        // each name stands right of the one before it
        for (const [at, name] of names.slice(1).entries()) expect(name.left).toBeGreaterThanOrEqual(names[at]!.right);
        if (shots) await tab.screenshot({ path: `${shots}/files-lightbox-long-path-light-${width}.png` });
        await tab.keyboard.press("Escape");
        if (width === 390) await tab.keyboard.press("Escape");
        // a short path starts at the left, beside the icon
        await show(tab, "Archive.zip");
        if (width === 390) await tab.locator(".k2-lightbox-info button").click();
        await foot.waitFor();
        await settled(tab);
        const [whole, first] = [await foot.boundingBox(), await foot.locator("bdi").first().boundingBox()];
        expect(Math.abs(first!.x - whole!.x)).toBeLessThan(1);
        const list = tab.locator('[data-k2-part="Lightbox.Panel"] [data-foot]');
        expect(await list.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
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
      expect(await actions(tab)).toEqual(["Find in document", "Download", "More actions", "Details"]);
      expect(await entries(tab)).toContain("Open in new tab");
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
          // WebKit draws nothing now and then from a picture it still decodes for the page; here it happens every time (#6566).
          const draw = CanvasRenderingContext2D.prototype.drawImage;
          CanvasRenderingContext2D.prototype.drawImage = function (...args: unknown[]) {
            if (!(args[0] instanceof HTMLImageElement && args[0].isConnected)) Reflect.apply(draw, this, args);
          };
          // So the count reads the packed picture, not the element.
          const picture = await createImageBitmap(await (await fetch(image.src)).blob());
          const canvas = document.createElement("canvas");
          canvas.width = 64;
          canvas.height = 90;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Missing canvas");
          context.drawImage(picture, 0, 0, 64, 90);
          const data = context.getImageData(0, 0, 64, 90).data;
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i]! < 100 && data[i + 3]! > 240) dark++;
          return dark;
        });
        expect(decoders).toEqual([expect.stringContaining(`${cloud.url.href}pdf-viewer-${decoder}-`)]);
        expect(ink).toBeGreaterThan(1000);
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

  test("the details of a video say its size, and a large one still plays", async () => {
    const { tab } = await start(desktop);
    try {
      for (const [size, words] of [
        [files["Clip.webm"]![1].length, "20.6 KB"],
        [70 * 1024 * 1024, "70 MB"],
      ] as const) {
        await tab.evaluate((size) => window.preview.open([{ name: "Clip.webm", size }], "Clip.webm", {}), size);
        const file = tab.locator(".k2-lightbox-facts [data-file]");
        await file.getByText("320 × 180 px").waitFor();
        expect(await file.locator("dd").last().textContent()).toEndWith(` · ${words}`);
        await tab.keyboard.press("Escape");
        await tab.locator("dialog.k2-lightbox").waitFor({ state: "detached" });
      }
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

describe("the small viewer in the details", () => {
  /** Words that show a file is drawn; the others draw a picture or a player. */
  const words = {
    "README.md": "Everything the organising team needs.",
    "Packing_list.txt": "Stage platforms (4)",
    "Settings.json": "Riverside meadow",
    "Stock.csv": "Extension lead",
    "Costs.xlsx": "Pavilion",
  };
  const drawn = { "Report.pdf": "[data-pdf-page='0'] img", "Poster.svg": ".k2-lightbox-image", "Clip.webm": "video", "Song.wav": "audio" };
  const kinds = [...Object.keys(words), ...Object.keys(drawn)];
  const small = (tab: Page, names: readonly string[]) =>
    tab.evaluate(
      (files) => window.preview.small(files),
      names.map((name) => all.find((file) => file.name === name) ?? { name, size: 2 }),
    );
  const viewer = (tab: Page, name: string) => tab.getByLabel(name, { exact: true }).locator(".filesv2-viewer").first();
  const settledKinds = async (tab: Page, names: readonly string[]) => {
    await small(tab, names);
    for (const name of names) {
      const shown = viewer(tab, name);
      await (name in words ? shown.getByText(words[name as keyof typeof words]) : shown.locator(drawn[name as keyof typeof drawn]))
        .first()
        .waitFor();
    }
    await settled(tab);
  };

  for (const [at, options] of [
    [1440, desktop],
    [390, phone],
  ] as const)
    test(`shows every kind from edge to edge, square and without a head of its own at ${at} px, and never counts as opening`, async () => {
      const session = await start(options);
      const { tab, errors } = session;
      try {
        // One file at a time, as in the details. A table that arrives while another viewer on the page measures itself
        // starts to watch its boxes inside that delivery, which WebKit reports as a resize loop (#6543).
        const frameOf = (name: string) =>
          tab.getByRole("region", { name, exact: true }).evaluate((section) => {
            const frame = section.querySelector<HTMLElement>(".filesv2-viewer")!;
            const [outer, own] = [section.getBoundingClientRect(), frame.getBoundingClientRect()];
            const dialog = frame.querySelector("dialog")!;
            const tools = dialog.querySelector(".k2-lightbox-tools")?.getBoundingClientRect();
            return {
              name: section.getAttribute("aria-label"),
              edges: [own.left - outer.left, outer.right - own.right].map(Math.round),
              width: own.width,
              height: Math.round(own.height),
              // one strip of tools below the file, never a head above it
              tools: tools && [tools.left - own.left, own.right - tools.right, own.bottom - tools.bottom].map(Math.round),
              round: [
                ...dialog.querySelectorAll<HTMLElement>(".k2-lightbox-sheet, .k2-lightbox-text, .k2-lightbox-view, .k2-lightbox-grid"),
              ]
                .map((part) => getComputedStyle(part).borderTopLeftRadius)
                .filter((radius) => radius !== "0px"),
              named: Boolean(dialog.querySelector(".k2-lightbox-name, .k2-lightbox-actions")),
              wide: dialog.scrollWidth > dialog.clientWidth,
            };
          });
        // a text fills the place, and the player of a sound is whole
        const inside = (name: string, selector: string) =>
          viewer(tab, name).evaluate((frame, selector) => {
            const [outer, part] = [frame.getBoundingClientRect(), frame.querySelector(selector)!.getBoundingClientRect()];
            return [part.left - outer.left, part.top - outer.top, outer.right - part.right, outer.bottom - part.bottom].map(Math.round);
          }, selector);
        const file = Math.min(576, Math.max(320, Math.round(options.viewport!.height * 0.54)));
        for (const name of kinds) {
          await settledKinds(tab, [name]);
          const frame = await frameOf(name);
          expect(frame).toMatchObject({ edges: [0, 0], round: [], named: false, wide: false });
          // a video stands between its two lines at 16 to 9; WebKit counts the lines twice
          const height = frame.name === "Clip.webm" ? (frame.width * 9) / 16 + 3 : frame.name === "Song.wav" ? 160 : file;
          expect([frame.name, Math.abs(frame.height - height) <= 1.5]).toEqual([frame.name, true]);
          if (frame.tools) expect([frame.name, frame.tools]).toEqual([frame.name, [0, 0, 0]]);
          if (name === "Report.pdf") expect(frame.tools).toBeDefined();
          if (name === "Packing_list.txt") expect(await inside(name, ".k2-lightbox-text")).toEqual([0, 1, 0, 1]);
          if (name === "Song.wav") expect(Math.min(...(await inside(name, "audio")))).toBeGreaterThanOrEqual(8);
        }
        // Looking at the details is not opening the file.
        expect(session.leases.filter((lease) => lease.intent !== "preview")).toEqual([]);
        expect(session.contents.filter((read) => !read.endsWith("(preview)"))).toEqual([]);
        expect(errors).toEqual([]);
        if (shots) {
          await settledKinds(tab, kinds);
          await tab.screenshot({ path: `${shots}/files-klein-light-${at}.png`, fullPage: true });
        }
      } finally {
        await tab.context().close();
      }
    });

  test("a picture fills the column's width and opens large with a press; its tools stay below", async () => {
    const { tab, errors } = await start(desktop);
    try {
      await small(tab, ["Poster.svg"]);
      const picture = viewer(tab, "Poster.svg").locator(".k2-lightbox-image");
      await picture.waitFor();
      await settled(tab);
      const width = (await viewer(tab, "Poster.svg").boundingBox())!.width;
      expect(Math.abs((await picture.boundingBox())!.width - width)).toBeLessThanOrEqual(1);
      await picture.click();
      await tab.locator("dialog.k2-lightbox:modal").waitFor();
      expect(await tab.locator("dialog.k2-lightbox:modal .k2-lightbox-name b").textContent()).toBe("Poster.svg");
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("going through a folder with the keys reads only the file it rests on", async () => {
    const session = await start(desktop);
    const { tab } = session;
    try {
      await tab.evaluate(async () => {
        for (const name of ["README.md", "Packing_list.txt", "Stock.csv"]) {
          window.preview.small([{ name, size: 200 }]);
          await new Promise((next) => setTimeout(next, 20));
        }
      });
      await viewer(tab, "Stock.csv").getByText("Extension lead").first().waitFor();
      expect(session.contents).toEqual(["Stock.csv (preview)"]);
    } finally {
      await tab.context().close();
    }
  });

  test("a file nothing shows keeps its sign, a document still being drawn says so, and a failed one can be tried again", async () => {
    const session = await start(desktop);
    const { tab, errors } = session;
    try {
      session.failing.add("Packing_list.txt");
      await small(tab, ["Archive.zip", "Draft.docx", "Broken.docx", "Packing_list.txt"]);
      await viewer(tab, "Archive.zip").getByText("There is no preview for this file.").waitFor();
      await viewer(tab, "Draft.docx").locator('.k2-lightbox-content[data-state="loading"]').waitFor();
      await viewer(tab, "Broken.docx").locator(".k2-lightbox-notice").waitFor();
      const failed = viewer(tab, "Packing_list.txt");
      await failed.getByRole("button", { name: "Try again" }).click();
      await failed.getByText("Stage platforms (4)").waitFor();
      if (shots) await tab.screenshot({ path: `${shots}/files-klein-zustaende-light-1440.png`, fullPage: true });
      expect(errors).toEqual([]);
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
      const failed = tab.getByText("The description of this folder could not be loaded.");
      await failed.waitFor();
      await tab.getByRole("button", { name: "Try again" }).click();
      const words = tab.getByRole("link", { name: "Riverside meadow" });
      await words.waitFor();
      if (shots) await tab.screenshot({ path: `${shots}/files-readme-light-1440.png` });

      // Another folder: its own README, or its own failure, and never the words of the folder before.
      await tab.route("**/content", (route) => route.abort("connectionreset"));
      await tab.evaluate(() => window.preview.readme({ name: "Programme.md", size: 900 }));
      await failed.waitFor();
      expect(await words.count()).toBe(0);
    } finally {
      await tab.context().close();
    }
  });
});
