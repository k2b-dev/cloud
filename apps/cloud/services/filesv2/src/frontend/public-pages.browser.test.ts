import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { checkSmallViewer } from "../../../../../../scripts/fixtures/small-viewer";
import type { PublicShare } from "../contracts";

// The visitor pages of a share as the server renders them inside `MinimalLayout ui="v2"` beside a Core
// that serves v2.css: a download link, an upload inbox, the password of a protected one and a dead link, each plain
// and in the worst case, at 1440 and 390 px. The first view is the server's: it comes with its data and nothing loads;
// the islands' interaction is covered by the behaviour tests (sharing, public-inbox, share-password).
const root = mkdtempSync(resolve(tmpdir(), "filesv2-public-pages-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { MinimalLayout } = await import("@k2b/cloud/ssr");
const { PublicShareView, publicShareWidth } = await import("./PublicShareView");
const { PublicHead, PublicTask } = await import("./public.port");
const { Button } = await import("@k2b/ui/v2");
const { PublicUploads } = await import("./PublicUploads");
const { createBatch } = await import("./upload-batch");
const { publicShareMeta } = await import("./public-facts");
const { app } = await import("../config");

const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shotsDir = process.env.FILESV2_PUBLIC_SHOTS;

type State = "file" | "download" | "download-worst" | "inbox" | "inbox-worst" | "uploads" | "locked" | "gone";
type View = { name: string; width: number; height: number; touch: boolean };
const views: View[] = [
  { name: "1440", width: 1440, height: 900, touch: false },
  { name: "390", width: 390, height: 844, touch: true },
];

const file = (path: string, size: number) => ({ path, name: path.split("/").at(-1)!, directory: false, size });
const folder = (path: string) => ({ path, name: path, directory: true, size: 0 });
const base: PublicShare = {
  sharedBy: "Jonas Kern",
  kind: "download",
  title: "Fotos Sommerfest 2026",
  expiresAt: "2026-12-14T17:00:00Z",
  items: [
    folder("Backstage"),
    file("Bühne-Totale-01.jpg", 4_800_000),
    file("Bühne-Totale-02.jpg", 5_100_000),
    file("Chor-Probe.jpg", 3_900_000),
    file("Publikum-Abend.jpg", 4_200_000),
    file("Eröffnung-Kurzfilm.mp4", 212_000_000),
    file("Ablauf-Sommerfest.pdf", 180_000),
  ],
  note: "Alle Bilder in voller Größe. Nennt bei Veröffentlichung bitte „Foto: Kulturhaus“.",
  path: "",
  next: null,
  maxFileSize: 0,
  maxTotalSize: 0,
  showUploadNames: false,
  uploadedNames: [],
};
const shares: Record<State, PublicShare | null | "locked"> = {
  file: {
    ...base,
    title: "Plakat Werkstattfest",
    note: "Hier das Plakat fürs Werkstattfest. Bitte noch nicht weitergeben.",
    items: [file("Werkstattfest-Plakat-A2.pdf", 2_400_000)],
  },
  download: base,
  "download-worst": {
    ...base,
    title: "Ausschreibungsunterlagen-Neubau-Werkstatthalle-Nordhausen-Bauabschnitt-2-final-freigegeben",
    note: "Hallo Mia,\nhier sind alle Unterlagen zur Ausschreibung. Bitte bis Freitag durchsehen und die Fragen direkt in die Materialliste schreiben – danke!",
    expiresAt: "2026-11-28T17:00:00Z",
    next: "cursor",
    items: [
      folder("Bauabschnitt-2-Tragwerksplanung-Statik-Prüfbericht-mit-Anlagen"),
      file("Leistungsverzeichnis_Gewerk_Elektro_Werkstatthalle_Nordhausen_BA2_Stand_2026-11-27_final_v3.pdf", 18_402_113_000),
      file("😀 Übersicht 東京 Einkauf.xlsx", 1),
      file("a", 0),
    ],
  },
  inbox: {
    ...base,
    kind: "inbox",
    title: "Belege November",
    items: [],
    maxFileSize: 100_000_000,
    maxTotalSize: 2_000_000_000,
  },
  "inbox-worst": {
    ...base,
    kind: "inbox",
    title: "Bewerbungsunterlagen-Ausbildung-Fachinformatiker-Systemintegration-2027",
    note: "Bitte nur PDF-Dateien hochladen.",
    items: [],
    expiresAt: null,
    maxFileSize: 100_000_000,
    maxTotalSize: 2_000_000_000,
    showUploadNames: true,
    uploadedNames: ["Lebenslauf_Mia_Lindqvist.pdf", "Zeugnis-Abschlussjahrgang-2026-Berufsschule-Nordhausen-mit-Anlagen.pdf"],
    next: "cursor",
  },
  uploads: null,
  locked: "locked",
  gone: null,
};

/** A visitor's uploads under way, as the inbox shows them below its drop place: one done, one failed, one running. */
const uploadsUnderWay = () => {
  const batch = createBatch();
  const row = (
    id: number,
    name: string,
    size: number,
    status: "success" | "failed" | "working" | "pending",
    sent = 0,
    reason: string | null = null,
  ) => ({
    id,
    path: name,
    name,
    size,
    sent,
    status,
    reason,
    wait: null,
    phase: null,
    group: 0,
  });
  Object.assign(batch, {
    rows: [
      row(0, "Beleg-2026-11-03-Tankstelle.pdf", 182_000, "success", 182_000),
      row(1, "Kassenbon Baumarkt.jpg", 2_400_000, "failed", 0, "Keine Antwort vom Dateiserver"),
      row(2, "Rechnung_Werkzeug_Hoffmann_GmbH_November_2026_mit_Lieferschein.pdf", 4_800_000, "working", 1_900_000),
      row(3, "Quittung Parkhaus.png", 310_000, "pending"),
    ],
    target: { key: "inbox", label: "Belege November" },
    count: 4,
    totalBytes: 7_692_000,
    done: 1,
    doneBytes: 182_000,
    failed: 1,
    failedBytes: 2_400_000,
    active: 2,
  });
  return {
    batch,
    remainingSeconds: () => null,
    add: () => {},
    cancel: () => {},
    retry: () => {},
    close: () => {},
    listen: () => () => {},
    onStored: () => () => {},
    onSettled: () => () => {},
  };
};

const serverPage = async (state: State) => {
  const page: { appUi?: "v2"; stylesheets?: "v2" } = {};
  const runtime = {
    apps: [
      {
        id: "legal",
        routes: [],
        legalLinks: [
          { label: "Impressum", href: "/impressum" },
          { label: "Datenschutz", href: "/datenschutz" },
          { label: "Nutzungsbedingungen", href: "/terms" },
        ],
      },
    ],
  };
  const c = {
    get: (key: string) => (key === "page" ? page : key === "runtime" ? runtime : key === "settings" ? settings : undefined),
    req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: `${origin}/share/filesv2/s/tok_Example01` } },
  } as unknown as Parameters<typeof MinimalLayout>[0]["c"];
  const share = shares[state];
  const open = share && share !== "locked" ? share : null;
  const settings = {
    app: { name: state.endsWith("worst") ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern" },
  };
  const html = await withCoreStylesheet(() =>
    renderToString(() =>
      createComponent(MinimalLayout, {
        c,
        ui: "v2",
        reception: {
          width: state === "uploads" ? "document" : publicShareWidth(share),
          align: state === "locked" || state === "gone" ? "center" : "start",
        },
        get children() {
          if (state === "uploads")
            return createComponent(PublicTask, {
              get children() {
                return [
                  createComponent(PublicHead, {
                    sign: { icon: "inbox", color: "#2563eb" },
                    title: "Belege November",
                    meta: "bis 95,4 MiB pro Datei · 1,86 GiB insgesamt",
                  }),
                  createComponent(PublicUploads, { queue: uploadsUnderWay(), Button }),
                ];
              },
            });
          return createComponent(PublicShareView, {
            kind: state.startsWith("inbox") ? "inbox" : "download",
            token: "tok_Example01",
            share,
            meta: open ? publicShareMeta(open, { dateConfig: { locale: "de", timeZone: "Europe/Berlin" } }) : "",
            locale: "de",
          });
        },
      }),
    ),
  );
  expect(page.stylesheets).toBe("v2");
  const accent = app.meta.appearance?.accent;
  return { html, style: [appAccentStyle(accent), appV2InkStyle(accent)].filter(Boolean).join(";") };
};

let browser: Browser;
let css: string;
let harness: string;
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
  const styles = [
    resolve(import.meta.dir, "../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const client = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "PublicShare.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "public-share-client",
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
  if (!client.success) throw new AggregateError(client.logs, "Could not compile the public share client.");
  harness = await client.outputs[0]!.text();
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (view: View, state: State, theme: "light" | "dark" = "light", preview?: Promise<void>) => {
  const rendered = await serverPage(state);
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: theme,
    locale: "de-DE",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/public-share-client.js") return route.fulfill({ contentType: "text/javascript", body: harness });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    // Core serves the installation's logo, Cloud's own without one
    if (url.pathname === "/branding/logo") return route.fulfill({ path: resolve(ui, "../cloud/public/logo.svg") });
    // the picture route: a single file's large preview, an image's small one for its row
    if (url.pathname.endsWith("/api/preview")) {
      if (preview) await preview;
      return route.fulfill({ contentType: "image/svg+xml", body: url.searchParams.get("size") === "small" ? PHOTO : POSTER });
    }
    // a list's next page stays on its way: the end row shows that it loads, never a failure of a page read as HTML
    if (url.pathname.endsWith("/api") && url.searchParams.has("after")) return;
    if (url.pathname.startsWith("/share/"))
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="de" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Freigabe</title>` +
          `<link rel="stylesheet" href="${origin}/ui/onest.css"><link rel="stylesheet" href="${origin}/ui/tabler.css"><style>${css}</style></head>` +
          `<body class="k2b-ui k2-ui" style="${rendered.style}">${rendered.html}</body></html>`,
      });
    return route.fulfill({ status: 404, body: "" });
  });
  await tab.goto(`${origin}/share/filesv2/s/tok_Example01`, { waitUntil: "domcontentloaded" });
  if (preview) await settledWhileLoading(tab);
  else {
    await tab.evaluate(() => window.document.fonts.ready);
    await settled(tab);
  }
  return { context, tab, errors };
};

/**
 * While the test holds the preview on purpose, WebKit keeps `document.fonts.ready` pending until the document has
 * loaded (Chromium resolves it as soon as no font is loading), so `settled` would wait for the held picture forever.
 * The page's own condition instead: no font loading any more, then two frames.
 */
const settledWhileLoading = async (tab: Page) => {
  await tab.waitForFunction(() => document.fonts.status === "loaded");
  await tab.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
};

/** The first page of the shared poster, as the preview route answers with a picture. */
const POSTER =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="480" viewBox="0 0 400 480"><rect width="400" height="480" fill="#1e293b"/>' +
  '<circle cx="120" cy="90" r="160" fill="#f97316"/><circle cx="344" cy="332" r="112" fill="#38bdf8"/>' +
  '<text x="40" y="426" font-family="sans-serif" font-size="15" font-weight="600" fill="#fff">Werkstattfest</text></svg>';
/** A photo's small preview. */
const PHOTO =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0" stop-color="#fdba74"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>';

const shoot = async (tab: Page, name: string, fullPage = true) => {
  if (shotsDir) await tab.screenshot({ path: join(shotsDir, `${name}.png`), fullPage });
};

const headings: Record<State, string> = {
  file: "Plakat Werkstattfest",
  download: "Fotos Sommerfest 2026",
  "download-worst": "Ausschreibungsunterlagen-Neubau-Werkstatthalle-Nordhausen-Bauabschnitt-2-final-freigegeben",
  inbox: "Belege November",
  uploads: "Belege November",
  "inbox-worst": "Bewerbungsunterlagen-Ausbildung-Fachinformatiker-Systemintegration-2027",
  locked: "Geschützte Freigabe",
  gone: "Dieser Link gilt nicht mehr",
};

describe("filesv2 share pages on v2", () => {
  for (const state of Object.keys(shares) as State[])
    for (const view of views)
      test(`${state} at ${view.name} px keeps the layout rules`, async () => {
        const { context, tab, errors } = await open(view, state);
        try {
          // the v2 parts of the password page keep their rules; the rest is the ported task
          if (state === "locked") {
            const outline = await describeV2Page(tab, ".minimal-layout");
            expect(outline.includes("Problems (") ? outline : "").toBe("");
          }
          const layout = await measureV2Layout(tab, { root: ".minimal-reception-task" });
          expect(layout.problems).toEqual([]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
          // the first view comes with its data: nothing loads; a list with a next page shows where it goes on
          expect(
            await tab
              .locator('[data-k2-part="Loading"]:not(.k2-virtual-end > [data-k2-part="Loading"]), [aria-busy="true"]:not(.k2-virtual-end)')
              .count(),
          ).toBe(0);
          expect(await tab.locator(".k2-virtual-end").count()).toBe(state.endsWith("worst") ? 1 : 0);
          // the list's end loads in the shape of its rows: three placeholder rows in row slots
          expect(await tab.locator(".k2-virtual-end > .k2-virtual-slot").count()).toBe(state.endsWith("worst") ? 3 : 0);
          expect(await tab.getByRole("heading", { level: 1 }).textContent()).toBe(headings[state]);
          // one primary action in sight: the head's on the desktop, the column's on the phone
          expect(await tab.locator('[data-k2-part="Button"][data-variant="primary"]:visible').count()).toBe(
            state === "gone" || state === "uploads" ? 0 : 1,
          );
          // the Empfang frame: the operator's plate on top; a file or a list in the column of a document (640 px),
          // a password or a dead link in the one of a form (360 px) (core-besucherseiten-v2, motifs 20 to 23)
          expect(await tab.locator(".minimal-reception-house").textContent()).toBe(
            state.endsWith("worst") ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern",
          );
          const column = await tab.locator(".minimal-reception-col").boundingBox();
          const measure = state === "locked" || state === "gone" ? 360 : 640;
          expect(Math.round(column!.width)).toBe(Math.min(measure, view.width - 32));
          if (view.width >= 1024) expect(Math.round(column!.x + column!.width / 2)).toBe(view.width / 2);
          if (state === "file") {
            // one file: its name and size in the quiet line, the note of who shared it, its first page
            expect(await tab.locator(".fp-meta").textContent()).toBe("Werkstattfest-Plakat-A2.pdf · 2,4 MB · bis 14. Dezember 2026, 18:00");
            expect(await tab.locator(".fp-note > span").textContent()).toBe("Notiz von Jonas Kern");
            expect(await tab.getByRole("button", { name: "Große Vorschau öffnen" }).count()).toBe(1);
            expect(await tab.getByRole("button", { name: "Herunterladen" }).count()).toBe(1);
          }
          if (state === "download" || state === "download-worst") {
            // each file downloads from its own row; a folder opens from its row; a photo shows its small preview
            const share = shares[state] as PublicShare;
            expect(await tab.locator(".fp-rows .k2-virtual-item .fp-row:visible").count()).toBe(share.items.length);
            const name = share.items.find((item) => !item.directory)!.name;
            expect(await tab.getByRole("button", { name: `${name} herunterladen` }).count()).toBe(1);
            expect(await tab.locator(".fp-row button.fp-row-face").count()).toBe(share.items.filter((item) => item.directory).length);
          }
          if (state === "download") {
            expect(await tab.locator(".fp-meta").textContent()).toBe("1 Ordner, 6 Dateien · bis 14. Dezember 2026, 18:00");
            expect(await tab.locator(".fp-row .fp-mark > img").count()).toBe(4);
            // a row's picture is the small preview from the link's own picture route, never a direct file address
            expect(await tab.locator(".fp-row .fp-mark > img").first().getAttribute("src")).toBe(
              "/share/filesv2/s/tok_Example01/api/preview?size=small&path=B%C3%BChne-Totale-01.jpg",
            );
          }
          if (state === "gone") {
            // one motif in the middle, the heading of the page and one sentence
            const stop = tab.locator(".fp-stop");
            const motif = (await stop.locator(".k2-ill").boundingBox())!;
            expect(await stop.locator(".k2-ill").count()).toBe(1);
            expect(Math.abs(motif.x + motif.width / 2 - (column!.x + column!.width / 2))).toBeLessThanOrEqual(1);
            expect(await stop.locator("p").allTextContents()).toEqual([
              "Frag die Person, die dir den Link geschickt hat, nach einem neuen.",
            ]);
          }
          if (state === "uploads") {
            // the failed file keeps its reason and its own way to try again; the batch's action is Cancel while it runs
            expect(await tab.locator('.fp-up-row[data-status="failed"] .fp-up-reason').textContent()).toBe("Keine Antwort vom Dateiserver");
            expect(await tab.getByRole("button", { name: "Erneut versuchen: Kassenbon Baumarkt.jpg" }).count()).toBe(1);
            expect(await tab.getByRole("button", { name: "Upload abbrechen" }).count()).toBe(1);
          }
          await shoot(tab, `files-${state}-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 20_000);
});

const fileViews = [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 1024, height: 900, theme: "light" },
  { width: 390, height: 844, theme: "light" },
  { width: 390, height: 844, theme: "dark" },
] as const;

describe("the approved file on the reception wash", () => {
  for (const view of fileViews)
    test(`${view.theme} ${view.width}: paper, head and first client render match the approved file`, async () => {
      let release = () => {};
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { context, tab, errors } = await open(
        { ...view, name: String(view.width), touch: view.width < 1024 },
        "file",
        view.theme,
        pending,
      );
      try {
        const measure = () =>
          tab.evaluate(() => {
            const box = (selector: string) => {
              const rect = document.querySelector(selector)!.getBoundingClientRect();
              return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
            };
            const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
            const layers: string[] = [];
            let layer = document.querySelector(".fp-preview");
            while (layer && !layer.matches(".minimal-layout-main")) {
              const value = getComputedStyle(layer);
              if (value.backgroundColor !== "rgba(0, 0, 0, 0)" || value.backgroundImage !== "none" || value.boxShadow !== "none")
                layers.push(layer.className);
              layer = layer.parentElement;
            }
            return {
              plate: box(".minimal-reception-plate"),
              head: box(".fp-head"),
              sign: box(".fp-head > .fp-mark"),
              title: box(".fp-grow h1"),
              meta: box(".fp-meta"),
              action: box(".fp-end > button"),
              note: box(".fp-note"),
              preview: box(".fp-preview"),
              layers,
              edge: style(".fp-preview").borderTopWidth,
              radius: style(".fp-preview").borderTopLeftRadius,
              signRadius: style(".fp-head > .fp-mark").borderTopLeftRadius,
              titleSize: style(".fp-grow h1").fontSize,
              metaFont: style(".fp-meta").font,
              noteFont: style(".fp-note").font,
              metaColor: style(".fp-meta").color,
              noteColor: style(".fp-note").color,
            };
          });
        const server = await measure();
        expect(server.layers).toEqual([]);
        expect(parseFloat(server.edge)).toBeGreaterThan(0);
        expect(server.radius).toBe("0px");
        expect(server.signRadius).toBe("10px");
        expect([server.sign.width, server.sign.height]).toEqual([40, 40]);
        expect(server.titleSize).toBe("18px");
        expect(server.metaFont).toBe(server.noteFont);
        expect(server.metaColor).toBe(server.noteColor);
        expect(server.title.x - server.sign.right).toBe(14);
        expect(server.meta.y - server.title.bottom).toBe(4);
        expect(server.note.y - server.head.bottom).toBe(16);
        expect(server.preview.y - server.note.bottom).toBe(24);
        expect(server.preview.x).toBe(server.head.x);
        expect(server.preview.width).toBe(Math.min(640, view.width - 32));
        expect(server.preview.height).toBeCloseTo(view.height * 0.54, 0);
        expect(server.plate.y).toBe(view.width < 1024 ? 40 : 64);
        expect(server.head.y - server.plate.bottom).toBe(view.width < 1024 ? 28 : 40);
        if (view.width < 1024) {
          expect(server.action.width).toBe(server.head.width);
          expect(server.action.height).toBe(44);
          expect(server.action.y - server.meta.bottom).toBe(18);
        } else {
          expect(server.action.right).toBe(server.head.right);
          expect(server.action.y - server.head.y).toBe(2);
        }
        await tab.addScriptTag({ url: `${origin}/public-share-client.js` });
        const share = shares.file as PublicShare;
        await tab.evaluate((props) => window.mountPublicShare(props), {
          token: "tok_Example01",
          share,
          meta: publicShareMeta(share, { dateConfig: { locale: "de", timeZone: "Europe/Berlin" } }),
        });
        await settledWhileLoading(tab);
        expect(await measure()).toEqual(server);
        release();
        await checkSmallViewer(tab, tab.locator(".fp-preview"), tab.getByRole("button", { name: "Große Vorschau öffnen" }), false);
        await settled(tab);
        const loaded = await measure();
        expect(Math.abs(loaded.preview.height - server.preview.height)).toBeLessThan(1);
        expect(loaded.preview.y).toBe(server.preview.y);
        expect(loaded.layers).toEqual([]);
        await shoot(tab, `05-datei-${view.theme}-${view.width}`, false);
        // Large, the details say only what the file is: a visitor learns neither who changed it nor where it lies.
        await tab.getByRole("button", { name: "Große Vorschau öffnen" }).click();
        if (view.width < 1121) await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "Angaben" }).click();
        const facts = tab.locator("dialog.k2-lightbox .k2-lightbox-facts");
        await facts.waitFor();
        expect(await facts.locator("dt").allInnerTexts()).toEqual(["Datei"]);
        // the size is the one the page names already, and the pixels would be those of the preview
        expect(await facts.locator("dd").allInnerTexts()).toEqual(["PDF", expect.stringMatching(/^[\d,]+ MB$/)]);
        expect(await facts.innerText()).not.toContain(share.sharedBy!);
        expect(errors).toEqual([]);
      } finally {
        release();
        await context.close();
      }
    }, 30_000);
});

describe("a large file whose name has a # or a ?", () => {
  for (const [name, kind] of [
    ["Angebot #12.pdf", "PDF"],
    ["Was nun?.docx", "Dokument"],
    ["Wiese #3.tiff", "TIFF"],
  ] as const)
    test(`${name} shows its picture, small and large, and says what it is`, async () => {
      const { context, tab, errors } = await open(views[0]!, "file");
      try {
        const share: PublicShare = { ...(shares.file as PublicShare), items: [file(name, 30 * 1024 * 1024)] };
        await tab.addScriptTag({ url: `${origin}/public-share-client.js` });
        await tab.evaluate((props) => window.mountPublicShare(props), {
          token: "tok_Example01",
          share,
          meta: publicShareMeta(share, { dateConfig: { locale: "de", timeZone: "Europe/Berlin" } }),
        });
        await tab.locator(".fp-preview .k2-lightbox-picture img").waitFor();
        await tab.getByRole("button", { name: "Große Vorschau öffnen" }).click();
        const large = tab.locator("dialog.k2-lightbox[open]");
        await large.locator(".k2-lightbox-picture img").waitFor();
        expect(await large.locator(".k2-lightbox-facts dd").allInnerTexts()).toEqual([kind, "30 MB"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
});
