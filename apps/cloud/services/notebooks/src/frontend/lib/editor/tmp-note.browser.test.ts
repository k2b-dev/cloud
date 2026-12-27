import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../packages/ui/test/browser";
import { old } from "../../../../../../../../packages/ui/tmp-variants";
import { renderNotebookBook } from "../../../lib/book-renderer";
import type { ReadingColumnHarness } from "./reading-column.browser-harness";

// Only a real browser measures the shipped cascade, line wrapping and CodeMirror's block widgets.
const prose =
  "Unser Team sammelt hier die Gedanken für die nächste gemeinsame Woche. Wir besprechen die Erfahrungen aus dem letzten Projekt und halten fest, welche Fragen noch offen sind. Everyone can read the same notes and add an explanation for everyone who joins the project. Gute Dokumentation gibt uns Zeit, sorgfältig zu arbeiten und unsere Entscheidungen später nachzuvollziehen. Am Freitag schauen wir gemeinsam auf die Ergebnisse und planen die nächsten Schritte. The shared notebook keeps the details close to the people who need them.";
// Shift word positions across the 704px column edge, including words whose trailing space would not fit.
// One lucky paragraph can have identical breaks even with CodeMirror's default break-spaces.
const paragraphPrefixes = ["Unser Team", ...Array.from({ length: 40 }, (_, index) => `${"w".repeat(index + 1)} Bei Regen`)];
const lineBreakDocument = [
  prose,
  ...paragraphPrefixes
    .slice(1)
    .map(
      (prefix) =>
        `${prefix} weichen wir in die **Kantine** aus. Die Entscheidung fällt *zwei Tage vorher* anhand der Wettervorhersage, und das Orga-Team schickt dann eine kurze Nachricht in den Team-Kanal.`,
    ),
  "Ende der Notiz.",
].join("\n\n");
// An image that never arrives shows the place its size suffix reserves. It has its own page, whose load event never fires.
const pendingImageDocument = [prose, "", "![Ausstehend](/pending.png =800x200)", "", "Ende der Notiz."].join("\n");
const markdown = [
  ...Array.from(
    { length: 600 },
    (_, i) => (i % 10 ? `Absatz ${i}. ${prose}\n\n- [ ] Punkt ${i}\n- **Punkt** ${i}` : `## Abschnitt ${i}`) + "\n",
  ),
  "# Gemeinsam schreiben",
  "",
  "## Planung der Woche",
  "",
  "### Notes for everyone",
  "",
  prose,
  "",
  "Wir sammeln **wichtige Gedanken** und *leise Fragen* für unser Team.",
  "",
  "Der Befehl `cld notes list` zeigt alle Notizen.",
  "",
  "```js",
  "const team = await notes.list();",
  "```",
  "",
  ":::info",
  "Wir halten die nächsten Schritte gemeinsam fest.",
  ":::",
  "",
  "| Format | Verantwortlich | Beschreibung | Zeitpunkt | Rückmeldung | Dokumentation |",
  "| --- | --- | --- | --- | --- | --- |",
  `| ${Array.from({ length: 6 }, (_, index) => `UnbreakableColumn${index}WithLongReferenceNumber1234567890`).join(" | ")} |`,
  "",
  "![Wochenübersicht](/wide.png)",
  "",
  "![Explizite Größe](/wide.png =1600x400)",
  "",
  '![Nur Höhe](/wide.png =x120 "Breites Bild")',
  "",
  "```mermaid",
  "graph TD",
  "  A[Planung] --> B[Ergebnisse]",
  "```",
  "",
  "Ende der Notiz.",
].join("\n");

const queryDocument = "Intro\n\n:::query\nsource: notes\ncolumns:\n  - $title\n:::\n\nEnde";

let css = "";
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const ui = `${resolve(import.meta.dir, "../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "reading-column.browser-harness.ts")],
    target: "browser",
    conditions: ["browser"],
    // Query previews include MapLibre's import.meta worker URLs, so the fixture must remain a module.
    format: "esm",
    plugins: [
      {
        name: "solid-reading-column-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the reading column harness.");
  const bundle = await build.outputs[0]!.text();
  // The page head's order: the app's stylesheet, then Cloud's global one.
  const outputs = await Promise.all(
    [
      resolve(import.meta.dir, "../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map(async (entry) => {
      const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}.`);
      return build.outputs[0]!.text();
    }),
  );
  css = ["@layer properties, theme, base, components, utilities;", ...outputs].join("\n");
  // A 1600 × 400 PNG: its intrinsic width must exceed the reading column.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAABkAAAAGQAQAAAADe7pGrAAABx0lEQVR4nO3PAQkAMAzAsPk3/ZsYvJxEQTvnE/M6YIuRGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpMZIjZEaIzVGaozUGKkxUmOkxkiNkRojNUZqjNQYqTFSY6TGSI2RGiM1RmqM1BipMVJjpOYCtptZukgocZUAAAAASUVORK5CYII=",
    "base64",
  );
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js")
        return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (url.pathname === "/wide.png") return new Response(png, { headers: { "content-type": "image/png" } });
      if (url.pathname === "/pending.png") return new Promise<Response>(() => {});
      const book = url.searchParams.get("mode") === "book";
      const rows = Number(url.searchParams.get("queryRows") ?? 0);
      const truncated = url.searchParams.has("queryTruncated");
      const note = url.searchParams.has("queryRows")
        ? queryDocument
        : url.searchParams.has("lineBreaks")
          ? lineBreakDocument
          : url.searchParams.has("pendingImage")
            ? pendingImageDocument
            : markdown;
      const result = renderNotebookBook({
        markdown: note,
        notebookId: "book01",
        locale: "de",
        queryResults: new Map([
          [
            3,
            {
              columns: ["$title"],
              items: Array.from({ length: rows }, (_, index) => ({
                id: `DEF45${index}`,
                title: `Notiz ${index}`,
                href: `/app/notebooks/book01/notes/DEF45${index}`,
                values: { $title: `Notiz ${index}` },
              })),
              total: truncated ? rows + 1 : rows,
              limit: truncated ? rows : 50,
              truncated,
              diagnostics: [],
            },
          ],
        ]),
      });
      const { html } = result;
      const article = '<article class="notebook-book-content">' + html + "</article>";
      if (url.pathname === "/query-html")
        return new Response(result.blocks[0]!.html, { headers: { "content-type": "text/html; charset=utf-8" } });
      return new Response(
        `<!doctype html><html lang="de"${url.searchParams.has("dark") ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>
      #layout { display:flex; height:100dvh; }
      #navigation { width:288px; flex:none; }
      #main { flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; }
      #main.book { overflow-y:auto; display:block; }
      #main.book:has(.nb-book) {scrollbar-gutter:stable;}
      @media(max-width:600px) { #navigation { display:none; } }
    </style></head><body class="k2b-ui" style="margin:0"><div id="layout" class="notebook-book-shell"><nav id="navigation">Notizbuch</nav><main id="main"${book ? ' class="book"' : url.searchParams.has("title") ? ' class="nb-note"' : ""}>${book ? (url.searchParams.has("server") ? `<div class="nb-book"><div class="nb-book-col">${article}</div></div>` : article) : ""}</main></div><script id="note-source" type="text/plain">${note}</script><script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const open = async (
  mode: "write" | "book" | "source",
  width: number,
  dark = false,
  /** `title`: the first line is the note's title, as the note's page draws it. */
  fixture: { queryRows?: number; queryTruncated?: boolean; lineBreaks?: boolean; pendingImage?: boolean; title?: boolean } = {},
  engine = browser,
) => {
  const page = await engine.newPage({ viewport: { width, height: 800 }, isMobile: width === 390, hasTouch: width === 390 });
  await page.goto(
    `${server.url}?mode=${mode}${dark ? "&dark" : ""}${fixture.queryRows === undefined ? "" : `&queryRows=${fixture.queryRows}`}${fixture.queryTruncated ? "&queryTruncated" : ""}${fixture.lineBreaks ? "&lineBreaks" : ""}${fixture.pendingImage ? "&pendingImage" : ""}${fixture.title ? "&title" : ""}`,
    fixture.pendingImage ? { waitUntil: "domcontentloaded" } : undefined,
  );
  await page.waitForFunction(() => "harness" in window);
  // WebKit's `document.fonts.ready` waits for the image that never arrives; that page measures before it settles.
  if (fixture.pendingImage)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  else await settle(page);
  return page;
};
const settle = (page: Page) => page.evaluate(() => (window as unknown as { harness: ReadingColumnHarness }).harness.settle());
const _measure = (page: Page) => page.evaluate(() => (window as unknown as { harness: ReadingColumnHarness }).harness.measure());
const _closeTo = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);

test("tmp note letter", async () => {
  const now = css;
  const main = old(css);
  const out: Record<string, string[]> = { main: [], now: [] };
  for (let pass = 0; pass < 3; pass++)
    for (const [name, text] of [
      ["main", main],
      ["now", now],
    ] as const) {
      css = text;
      const page = await open("write", 1280, false, { title: true });
      await page
        .locator(".cm-content")
        .first()
        .evaluate((el) => (el as HTMLElement).focus());
      const times = await page.evaluate(async () => {
        const res: number[] = [];
        for (let i = 0; i < 12; i++) {
          const start = performance.now();
          document.execCommand("insertText", false, i === 6 ? " " : "x");
          await Promise.resolve();
          void document.body.offsetHeight;
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
          void document.body.offsetHeight;
          res.push(performance.now() - start);
        }
        return res.sort((a, b) => a - b);
      });
      out[name]!.push(`${times[6]!.toFixed(0)}/${times[11]!.toFixed(0)}`);
      if (!pass)
        console.log(
          "elements",
          await page.evaluate(() => [document.querySelectorAll("*").length, document.getElementById("note-source")!.textContent!.length]),
        );
      await page.close();
    }
  console.log("NOTE one letter until painted, median/highest of 12 in ms:", JSON.stringify(out));
}, 240_000);
