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
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { PublicShare } from "../contracts";

// The visitor pages of a share as the server renders them inside `MinimalLayout ui="v2"` beside a Core
// that serves v2.css: a download link, an upload inbox, the password of a protected one and a dead link, each plain
// and in the worst case, at 1440 and 390 px. The first view is the server's: it comes with its data and nothing loads;
// the islands' interaction is covered by the behaviour tests (sharing, public-inbox, share-password).
const root = mkdtempSync(resolve(tmpdir(), "filesv2-public-pages-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { MinimalLayout } = await import("@k2b/cloud/ssr");
const { PublicShareView } = await import("./PublicShareView");
const { PublicFrame } = await import("./PublicFrame");
const { PublicColumn, PublicHead } = await import("./public.port");
const { Button, Canvas, Pane } = await import("@k2b/ui/v2");
const { PublicUploads } = await import("./PublicUploads");
const { createBatch } = await import("./upload-batch");
const { publicShareFacts } = await import("./public-facts");
const { app } = await import("../config");

const ui = resolve(import.meta.dir, "../../../ui");
const origin = "https://cloud.example.test";
const shotsDir = process.env.FILESV2_PUBLIC_SHOTS;
const now = new Date("2026-11-28T09:00:00Z");

type State = "download" | "download-worst" | "inbox" | "inbox-worst" | "uploads" | "locked" | "gone";
type View = { name: string; width: number; height: number; touch: boolean };
const views: View[] = [
  { name: "1440", width: 1440, height: 900, touch: false },
  { name: "390", width: 390, height: 844, touch: true },
];

const file = (path: string, size: number) => ({ path, name: path.split("/").at(-1)!, directory: false, size });
const folder = (path: string) => ({ path, name: path, directory: true, size: 0 });
const base: PublicShare = {
  kind: "download",
  title: "Angebot Küche Lindqvist",
  expiresAt: "2026-12-02T17:00:00Z",
  items: [
    folder("Pläne"),
    folder("Fotos vom Aufmaß"),
    file("Angebot RE-2026-0182.pdf", 84_312),
    file("Grundriss Erdgeschoss.dwg", 2_480_113),
    file("Materialliste.xlsx", 41_870),
    file("Arbeitsplatte Eiche.jpg", 3_912_004),
    file("Montageablauf.docx", 128_400),
  ],
  note: null,
  path: "",
  next: null,
  maxFileSize: 0,
  maxTotalSize: 0,
  showUploadNames: false,
  uploadedNames: [],
};
const shares: Record<State, PublicShare | null | "locked"> = {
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
        ],
      },
    ],
  };
  const c = {
    get: (key: string) => (key === "page" ? page : key === "runtime" ? runtime : undefined),
    req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: `${origin}/share/filesv2/s/tok_Example01` } },
  } as unknown as Parameters<typeof MinimalLayout>[0]["c"];
  const share = shares[state];
  const open = share && share !== "locked" ? share : null;
  const html = await withCoreStylesheet(() =>
    renderToString(() =>
      createComponent(MinimalLayout, {
        c,
        ui: "v2",
        get children() {
          if (state === "uploads")
            return createComponent(PublicFrame, {
              org: "Werkstatt Kern",
              via: "· geteilt über Cloud",
              // the column PublicShareView places in the frame: a Pane with a Canvas that holds the reading column
              get children() {
                return createComponent(Pane, {
                  label: "Belege November",
                  get children() {
                    return createComponent(Canvas, {
                      label: "Belege November",
                      get children() {
                        return createComponent(PublicColumn, {
                          get children() {
                            return [
                              createComponent(PublicHead, { icon: "inbox", title: "Belege November", sentence: "Lade hier Dateien hoch." }),
                              createComponent(PublicUploads, { queue: uploadsUnderWay(), Button }),
                            ];
                          },
                        });
                      },
                    });
                  },
                });
              },
            });
          return createComponent(PublicShareView, {
            kind: state.startsWith("inbox") ? "inbox" : "download",
            token: "tok_Example01",
            share,
            facts: open ? publicShareFacts(open, { dateConfig: { locale: "de", timeZone: "Europe/Berlin" }, now }) : [],
            org: state.endsWith("worst") ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern",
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
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
  const styles = [resolve(import.meta.dir, "../styles/app.css"), resolve(import.meta.dir, "../../../../styles.css")];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (view: View, state: State) => {
  const rendered = await serverPage(state);
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
    locale: "de-DE",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    // Core serves the installation's logo, Cloud's own without one
    if (url.pathname === "/branding/logo") return route.fulfill({ path: resolve(ui, "../cloud/public/logo.svg") });
    if (url.pathname.startsWith("/share/"))
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Freigabe</title>` +
          `<link rel="stylesheet" href="${origin}/ui/plex.css"><link rel="stylesheet" href="${origin}/ui/tabler.css"><style>${css}</style></head>` +
          `<body class="k2b-ui k2-ui" style="${rendered.style}">${rendered.html}</body></html>`,
      });
    return route.fulfill({ status: 404, body: "" });
  });
  await tab.goto(`${origin}/share/filesv2/s/tok_Example01`);
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

const shoot = async (tab: Page, name: string) => {
  if (shotsDir) await tab.screenshot({ path: join(shotsDir, `${name}.png`), fullPage: true });
};

const headings: Record<State, string> = {
  download: "Angebot Küche Lindqvist",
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
          const outline = await describeV2Page(tab, "main");
          expect(outline.includes("Problems (") ? outline : "").toBe("");
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect(layout.problems).toEqual([]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
          // the first view comes with its data: nothing loads
          expect(await tab.locator('[data-k2-part="Loading"], [aria-busy="true"]').count()).toBe(0);
          expect(await tab.getByRole("heading", { level: 1 }).textContent()).toBe(headings[state]);
          // one primary action in sight: the head's on the desktop, the column's on the phone
          expect(await tab.locator('[data-k2-part="Button"][data-variant="primary"]:visible').count()).toBe(
            state === "gone" || state === "uploads" ? 0 : 1,
          );
          // the white page of the mockup: the frame spans the window down to the footer, the text stands in a column
          // of 680 px in its middle (QA round 30: not a small card on grey)
          const frame = await tab.locator("[data-k2-workspace]").boundingBox();
          const footer = await tab.locator("footer").boundingBox();
          expect(Math.round(frame!.width)).toBe(view.width);
          expect(frame!.y + frame!.height).toBeGreaterThanOrEqual(footer!.y - 1);
          const column = await tab.locator(".fp-pub-col").boundingBox();
          if (view.width >= 768) {
            expect(Math.round(column!.width)).toBe(680);
            expect(Math.round(column!.x)).toBe((view.width - 680) / 2);
          } else expect(Math.round(column!.width)).toBe(view.width);
          if (state.startsWith("download")) {
            // each file downloads from its own row; a folder opens from its title
            const rows = tab.locator('[data-k2-part="List"] [role="listitem"]');
            expect(await rows.count()).toBe((shares[state] as PublicShare).items.length);
            const name = (shares[state] as PublicShare).items.find((item) => !item.directory)!.name;
            expect(await tab.getByRole("button", { name: `${name} herunterladen` }).count()).toBe(1);
          }
          if (state === "download-worst") {
            // the link ends today: its time left stands in amber, also on the phone
            await tab.locator("[data-ends-today]").waitFor({ state: "visible" });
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
