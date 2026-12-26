import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { toJSON } from "seroval";
import type { ComponentProps } from "solid-js";
import { createComponent, renderToString } from "solid-js/web";
import * as Y from "yjs";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { fontPreloadLinks } from "../../../../../../../../../scripts/fixtures/cloud-font-head";
import { renderNotebookBook } from "../../../../lib/book-renderer";
import { notebooksYjs } from "../../../../lib/yjs";
import type NoteEditor from "./NoteEditor";
import "../detail/ssr-test-plugin";
import { EARLY_VIEW_BUDGET } from "./early-view";
import { earlyViewOf } from "./early-view.fixture";
import { blocksOf, everyKind, IMAGE_SIZES, PICTURE } from "./every-kind.fixture";
import { NOTE_PREVIEW_ID } from "./note-preview";

const { default: NotePreview } = await import("./NotePreview");
const { titleMetaHtml, withTitleMeta } = await import("../title-meta");

const markdown = [
  "# Wochenplan",
  "",
  "Wir sammeln **wichtige** Gedanken für das Team und besprechen *offene Fragen* mit allen Beteiligten. Der Befehl `cld notes list` hält die Informationen griffbereit, während wir gemeinsam die nächste Woche planen und unsere Erfahrungen aus dem letzten Projekt für alle festhalten.",
  "",
  "## Nächste Schritte",
  "",
  "Wir halten die Ergebnisse und Entscheidungen für alle fest.",
  "",
  "```js",
  "const team = await notes.list();",
  "const count = team.length;",
  "```",
  "",
  "- a list item",
].join("\n");
const headingMarkdown = markdown.replace(
  "## Nächste Schritte",
  "## Nächste Schritte mit `code` **bold** und *italic*\n\n### `Code heading`\n\nSetext **heading**\n================",
);
const snapshot = (text: string) => {
  const doc = new Y.Doc();
  doc.getText("codemirror").insert(0, text);
  const result = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  doc.destroy();
  return result;
};
// Long enough to scroll at every viewport; each line wraps on a phone.
const longMarkdown = Array.from(
  { length: 120 },
  (_, index) => `Zeile ${index + 1}: Wir sammeln **wichtige** Gedanken für das Team und halten sie für alle fest.`,
).join("\n");
// More lines than the preview holds: the editor's gutter has four digits, the preview's rows only three.
const manyMarkdown = Array.from({ length: 1200 }, (_, index) => `Zeile ${index + 1}`).join("\n");
// A chart right below the preview's lines: the preview reserves the box of the editor's chart widget.
const chartMarkdown = [
  "# Umsatz",
  "",
  "Wir vergleichen **Umsatz** und Kosten der ersten Monate.",
  "",
  ":::chart",
  "type: area",
  "title: Umsatz 2026 nach Monaten, mit einem Titel, der auf einem Telefon umbricht",
  "subtitle: In Euro",
  "columns: [Datum, Umsatz, Kosten]",
  "rows:",
  "  - [2026-01-01, 1200, 800]",
  "  - [2026-02-01, 1500, 900]",
  "  - [2026-03-01, 1400, 1000]",
  "x: Datum",
  "y: [Umsatz, Kosten]",
  ":::",
  "",
  "Danach geht es weiter.",
].join("\n");
// Bar charts of 5, 15 and 30 categories: a few columns, rows of the usual height and rows that make the frame grow.
const barMarkdown = (count: number) =>
  [
    "# Besuche",
    "",
    "Wir vergleichen die Besuche aller Standorte im Oktober.",
    "",
    ":::chart",
    "type: bar",
    "title: Besuche nach Standort",
    "columns: [Standort, Besuche]",
    "rows:",
    ...Array.from({ length: count }, (_, index) => `  - [Standort ${index + 1}, ${(index + 1) * 37}]`),
    "x: Standort",
    "y: Besuche",
    ":::",
    "",
    "Danach geht es weiter.",
  ].join("\n");
// A note of paragraphs far longer than the editor draws at once, for printing.
const printMarkdown = `# Feldnotizen\n\n${Array.from({ length: 150 }, (_, index) => `Absatz ${index + 1}: Das Team notiert Beobachtungen für den nächsten Besuch.`).join("\n\n")}`;
// Everything Edit and Book draw by different means: the editor's widgets there, the page's markup here.
const parityMarkdown = [
  "# Gleich wie beim Schreiben",
  "",
  "Vorher ein Absatz mit #lager darin und danach.",
  "",
  "| Format | Verantwortlich | Zeitpunkt |",
  "| --- | --- | --- |",
  "| Rundgang | Hochregal zuerst prüfen und danach alle Tore im Erdgeschoss | Montag |",
  "| Abgleich | Frühschicht | Dienstag |",
  "",
  "Nachher steht der Text unter der Tabelle.",
  "",
  "- Erster Punkt",
  "- Zweiter Punkt mit **#fett** gesetzt",
  "  - Darin eins",
  "    - Ganz innen",
  "- Letzter Punkt #lager/tor dahinter",
  "",
  "1. Nummer eins",
  "2. Nummer zwei",
  "   1. Innere Nummer",
  "   2. Innere zweite",
  "",
  "- [ ] Offene Aufgabe",
  "- [x] Fertige Aufgabe",
  "  - [ ] Offen darin",
  "",
  "1. [ ] Gezählte Aufgabe",
  "2. [x] Gezählt und fertig",
  "   - Unter der Zahl",
  "",
  "- Lockerer Punkt",
  "",
  "- Lockerer zweiter",
  "",
  "> Zitat mit **betonten** Worten und **#allgemein** im ersten Satz, der auf dem Telefon in die nächste Zeile läuft",
  "> Zweite Zeile im Zitat",
  ">",
  "> Dritte Zeile im Zitat",
  "",
  "Siehe [Wareneingang](note://note02) für mehr.",
  "#rampe steht am Anfang der Zeile.",
  "Quelle: [Beispielseite](https://example.test/plan)",
  "",
  ":::info",
  "Im Kasten steht",
  "",
  "ein zweiter Absatz.",
  ":::",
  "",
  "Unter dem Kasten",
  "",
  "#eins #zwei",
  "",
  "Ende der Notiz.",
].join("\n");
/** The first words of every line and cell, and what stands behind a tag or a link. */
const parityWords = [
  "Gleich wie",
  "Vorher ein",
  "darin und",
  "Format",
  "Verantwortlich",
  "Zeitpunkt",
  "Rundgang",
  "Hochregal",
  "Montag",
  "Abgleich",
  "Frühschicht",
  "Dienstag",
  "Nachher steht",
  "Erster Punkt",
  "Zweiter Punkt",
  "#fett",
  "gesetzt",
  "Darin eins",
  "Ganz innen",
  "Letzter Punkt",
  "dahinter",
  "Nummer eins",
  "Nummer zwei",
  "Innere Nummer",
  "Innere zweite",
  "Offene Aufgabe",
  "Fertige Aufgabe",
  "Offen darin",
  "Gezählte Aufgabe",
  "Gezählt und",
  "Unter der",
  "Lockerer Punkt",
  "Lockerer zweiter",
  "Zitat mit",
  "betonten",
  "Worten",
  "#allgemein",
  "Zweite Zeile",
  "Dritte Zeile",
  "Siehe",
  "Wareneingang",
  "für mehr",
  "steht am",
  "Quelle",
  "Beispielseite",
  "Im Kasten",
  "ein zweiter",
  "Unter dem",
  "Ende der",
];
const notes = {
  short: { text: "# Start\n\n", snapshot: snapshot("# Start\n\n") },
  markdown: { text: markdown, snapshot: snapshot(markdown) },
  chart: { text: chartMarkdown, snapshot: snapshot(chartMarkdown) },
  bars5: { text: barMarkdown(5), snapshot: snapshot(barMarkdown(5)) },
  bars15: { text: barMarkdown(15), snapshot: snapshot(barMarkdown(15)) },
  bars30: { text: barMarkdown(30), snapshot: snapshot(barMarkdown(30)) },
  print: { text: printMarkdown, snapshot: snapshot(printMarkdown) },
  headings: { text: headingMarkdown, snapshot: snapshot(headingMarkdown) },
  long: { text: longMarkdown, snapshot: snapshot(longMarkdown) },
  many: { text: manyMarkdown, snapshot: snapshot(manyMarkdown) },
  parity: { text: parityMarkdown, snapshot: snapshot(parityMarkdown) },
  kinds: { text: everyKind, snapshot: snapshot(everyKind) },
};
/** Who changed the note last, for the line under its title. */
const change = {
  lastChange: {
    by: { kind: "user", id: "user01", displayName: "Lena Hartwig", avatarHash: null },
    at: "2026-10-16T17:26:00.000Z",
  },
  now: "2026-10-16T17:30:00.000Z",
  timeZone: "Europe/Berlin",
} satisfies Pick<ComponentProps<typeof NoteEditor>, "lastChange" | "now" | "timeZone">;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** The note of the page served last; its collaboration socket starts from that note's saved state, as Cloud's does. */
let servedSnapshot = notes.markdown.snapshot;
let openedId = "note01";
/** The server cannot open another note for now. */
let routeStateDown = false;
/** The other note of the notebook. */
let agendaMarkdown = "# Agenda\n\n";

beforeAll(async () => {
  const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "note-preview.browser-harness.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-note-preview-test",
        setup(builder) {
          // Exercise the real composition with current UI source, as the shared
          // editor fixture does; a previous dist build must not mask a handoff.
          builder.onResolve({ filter: /^@k2b\/ui$/ }, () => ({ path: resolve(ui, "src/index.ts") }));
          builder.onResolve({ filter: /^@k2b\/ui\/text-editor$/ }, () => ({ path: resolve(ui, "src/text-editor.ts") }));
          builder.onResolve({ filter: /^@k2b\/ui\/text-editor\/model$/ }, () => ({
            path: resolve(ui, "src/text-editor/markdown-table.ts"),
          }));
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the real note editor.");
  const bundle = await build.outputs[0]!.text();
  const outputs = await Promise.all(
    [
      resolve(import.meta.dir, "../../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map(async (entry) => {
      const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}.`);
      return build.outputs[0]!.text();
    }),
  );
  const css = [
    "@layer properties, theme, base, components, utilities;",
    ...outputs,
    await Bun.file(resolve(ui, "src/styles/text-editor.css")).text(),
  ].join("\n");
  // The page of a note and Book are v2 pages with Cloud's fonts, whose signs take room in the lines.
  const v2 = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  const fonts = '<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css">';
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/editor.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(url.pathname))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(1))));
      if (url.pathname === "/api/notebooks/ws" && server.upgrade(request, { data: undefined })) return;
      if (url.pathname === "/api/notebooks/book01/notes/note01/document" || url.pathname === "/api/notebooks/book01/notes/note02/document")
        return Response.json({
          generation: "0",
          mode: "current",
          historyIncomplete: false,
          locked: false,
          durable: { state: servedSnapshot, cursor: null },
        });
      if (url.pathname + url.search === PICTURE)
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="teal"/></svg>',
          {
            headers: { "content-type": "image/svg+xml" },
          },
        );
      if (url.pathname.endsWith("/block-preview")) {
        // Book's rendering of the posted draft, as the API returns it; the saved note in read-only mode.
        const body: unknown = await request.json();
        const draft =
          typeof body === "object" && body && "markdown" in body && typeof body.markdown === "string" ? body.markdown : markdown;
        const { blocks } = renderNotebookBook({ markdown: draft, notebookId: "book01", noteId: "note01", locale: "en", linkMode: "write" });
        return Response.json({ markdown: draft, blocks, diagnostics: [], headings: [] });
      }
      const { text: note, snapshot: served } =
        notes[
          (["short", "many", "long", "headings", "chart", "bars5", "bars15", "bars30", "print", "parity", "kinds"] as const).find((name) =>
            url.searchParams.has(name),
          ) ?? "markdown"
        ];
      // Only the page itself names the note; other requests, such as the icon, fall through to the default one.
      const inShell = url.pathname === "/app/notebooks/book01/notes/note01";
      if (url.pathname === "/" || inShell) {
        servedSnapshot = served;
        openedId = "note01";
      }
      const mode = url.searchParams.get("mode") === "source" ? "source" : "rich";
      const readOnly = url.searchParams.has("readonly");
      const historyIncomplete = url.searchParams.has("historyIncomplete");
      // The personal "Full width": the server renders the attribute from the cookie the editor reads at mount.
      const fullWidth = url.searchParams.has("fullWidth");
      // The note's page around it: its title's type and the line of its last change (note.port.css).
      const notePage = url.searchParams.has("lastChange");
      // The server drew the note's blocks in time, or left them to the editor.
      const blocks = url.searchParams.has("late") ? null : blocksOf(note, readOnly ? "readonly" : "write");
      const early = { blocks, complete: blocks !== null, imageSizes: IMAGE_SIZES };
      const props = {
        ...(notePage ? change : {}),
        early,
        noteId: "note01",
        noteTitle: "Wochenplan",
        notebookId: "book01",
        notebookName: "Team",
        noteLockedAt: null,
        historyIncomplete,
        appUrl: url.origin,
        userId: "writer",
        displayName: "Writer",
        initialContent: note,
        initialPanelOpen: false,
        initialRichMode: mode,
        readOnly,
        canWrite: !readOnly,
        initialAnnotations: { text: note, contentHash: "fixture-hash", cursor: null, restoreRevision: "0", items: [], nextCursor: null },
        initialHref: "/app/notebooks/book01/notes/note01",
        initialDetail: {
          noteAuthors: { createdBy: null, lastEditedBy: null },
          noteId: "note01",
          noteTitle: "Wochenplan",
          contentMd: note,
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T00:00:00.000Z",
          lockedAt: null,
          historyIncomplete,
          isLocked: false,
          tocItems: [],
          taskProgress: { done: 0, total: 0 },
          attachments: [],
          backlinks: [],
          backlinksTotal: 0,
          relations: { outgoing: [], tags: [] },
          namedBlocks: [],
        },
      } satisfies ComponentProps<typeof NoteEditor>;
      if (url.pathname === "/api/notebooks/book01/route-state") {
        if (routeStateDown) return new Response(null, { status: 503 });
        const id = url.searchParams.get("href")?.includes("/notes/note01") ? "note01" : "note02";
        const href = `/app/notebooks/book01/notes/${id}`;
        const own = id === "note01" ? { title: props.noteTitle, contentMd: markdown } : { title: "Agenda", contentMd: agendaMarkdown };
        const note = { id, ...own, lockedAt: null, historyIncomplete: false };
        servedSnapshot = snapshot(note.contentMd);
        openedId = note.id;
        const detail = { ...props.initialDetail, noteId: note.id, noteTitle: note.title, contentMd: note.contentMd };
        return Response.json({ kind: "ok", state: { href, note, detail } });
      }
      const titleMeta = notePage ? titleMetaHtml(change.lastChange, { ...change, locale: "en" }) : null;
      // With Cloud's fonts and page, as Book has them.
      const parity = url.searchParams.has("parity") || url.searchParams.has("kinds");
      if (url.searchParams.has("book")) {
        // Book's own markup (BookReader.tsx), as the server sends it, in the same place of the page.
        const { html } = renderNotebookBook({ markdown: note, notebookId: "book01", noteId: "note01", locale: "en" });
        return new Response(
          `<!doctype html><html lang="en"${url.searchParams.has("dark") ? ' class="dark"' : ""}><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${fonts}<style>${css}${v2}</style>
        <style>#layout{display:flex;height:100dvh}#navigation{width:288px;flex:none}#main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}@media(max-width:600px){#navigation{display:none}}</style>
        </head><body class="k2b-ui" style="margin:0"><div id="layout" class="k2-ui"><nav id="navigation"></nav><main id="main" style="container:k2b-app-area / inline-size">
        <div class="notebook-document-surface notebook-book-document nb-book"><div class="notebook-book-main"><div class="nb-book-col"><article id="notebook-book-content" class="notebook-book-content">${withTitleMeta(html, titleMeta)}</article></div></div></div>
        </main></div></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      const view = earlyViewOf(note, {
        mode,
        titleMeta,
        editable: !readOnly,
        blocks: blocks ?? undefined,
        imageSize: (address) => (address === PICTURE ? IMAGE_SIZES[PICTURE] : undefined),
      });
      const previewProps = { noteId: "note01", view, blocks: blocks?.blocks, mode, readOnly, historyIncomplete } satisfies ComponentProps<
        typeof NotePreview
      >;
      const serialize = (value: object) => JSON.stringify(toJSON(value)).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
      const rows = renderToString(() => createComponent(NotePreview, previewProps));
      // The page's code draws the early view anew before the editor comes, as NoteWorkspace does.
      const preview = url.searchParams.has("anew")
        ? `<solid-island data-id="note-preview"><!--ssr-props:${serialize(previewProps)}-->${rows}</solid-island>`
        : rows;
      // The fonts come before the first frame, as on Cloud's own pages. WebKit paints nothing while they are missing and the
      // editor's code is held, so a person could not press anything.
      const pageFonts = parity ? `${fontPreloadLinks(preview).replaceAll("/public/fonts/", "/fonts/")}${fonts}` : "";
      return new Response(
        `<!doctype html><html lang="en"${url.searchParams.has("dark") ? ' class="dark"' : ""}><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${pageFonts}<style>${css}${parity ? v2 : ""}</style>
        <style>solid-client,solid-island{display:contents}#layout{display:flex;height:100dvh}#navigation{width:288px;flex:none}#main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}@media(max-width:600px){#navigation{display:none}}</style>
        </head><body class="k2b-ui" style="margin:0"><div id="layout"${parity ? ' class="k2-ui"' : ""}${inShell ? ' data-nav-shell="notebooks" data-nav-scope="/app/notebooks" data-nav-transition="none"' : ""}><nav id="navigation"><a href="/app/notebooks/book01/notes/note02">Agenda</a></nav><main id="main" data-nav-root${notePage ? ' style="container:k2b-app-area / inline-size"' : ""}>
        <div class="notebook-document-surface${notePage ? " nb-note" : ""} flex flex-1 min-w-0 min-h-0 flex-col"${fullWidth ? " data-full-width" : ""}><solid-client data-id="note-editor"><!--ssr-props:${serialize(props)}--></solid-client>${preview}</div>
        </main></div><script type="module" src="/editor.js"></script></body></html>`,
        {
          headers: {
            "content-type": "text/html; charset=utf-8",
            ...(fullWidth
              ? { "set-cookie": `settings-app-notebooks=${encodeURIComponent(JSON.stringify({ fullWidth: true }))}; Path=/` }
              : {}),
          },
        },
      );
    },
    websocket: {
      open(socket) {
        // The first edit connects; the server sends the note's state before it is ready, as the real one does.
        const updates = [{ cursor: null, payload: servedSnapshot, originPeerId: null, restoreRevision: "0" }];
        socket.send(
          JSON.stringify({ type: notebooksYjs.wsType.syncPush, payload: { noteId: openedId, historyIncomplete: false, updates } }),
        );
        socket.send(
          JSON.stringify({ type: notebooksYjs.wsType.replayReady, payload: { noteId: openedId, cursor: null, restoreRevision: "0" } }),
        );
      },
      message() {},
    },
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

// WebKit resolves `document.fonts.ready` only once the document has loaded, which
// the held editor script prevents; the font set's status does not wait for it.
const settle = (page: Page) =>
  page.evaluate(async () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    while (document.fonts.status !== "loaded") await frame();
    for (let index = 0; index < 5; index++) await frame();
  });
const measure = (page: Page, selector: string, count: number) =>
  page.evaluate(
    ({ selector, count }) =>
      Array.from(document.querySelectorAll(selector))
        .slice(0, count)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let glyph: { top: number; left: number; width: number; height: number } | null = null;
          for (let node = walker.nextNode(); node && !glyph; node = walker.nextNode()) {
            const offset = node.textContent?.search(/\S/) ?? -1;
            if (offset < 0) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const box = range.getBoundingClientRect();
            glyph = { top: box.top, left: box.left, width: box.width, height: box.height };
          }
          return {
            box: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
            glyph,
            color: getComputedStyle(element).color,
          };
        }),
    { selector, count },
  );
const closeTo = (actual: number, expected: number, context: string) => expect(Math.abs(actual - expected), context).toBeLessThanOrEqual(1);
const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
};

/** The note in the Cloud shell, between an entry for another note and one for a heading of this note. */
const openBetweenEntries = async (page: Page) => {
  const current = `${server.url.origin}/app/notebooks/book01/notes/note01`;
  const hrefs = { before: `${server.url.origin}/app/notebooks/book01/notes/note02`, current, next: `${current}#heading-next` };
  await page.goto(current);
  const editable = page.locator('.cm-content[contenteditable="true"]');
  await editable.waitFor();
  const length = await page.evaluate(({ before, current, next }) => {
    history.replaceState({ note: "before" }, "", before);
    history.pushState({ note: "current" }, "", current);
    history.pushState({ note: "next" }, "", next);
    return history.length;
  }, hrefs);
  await page.evaluate(() => history.back());
  await page.waitForURL(current);
  const entry = () => page.evaluate(() => ({ note: history.state?.note, length: history.length }));
  return { hrefs, editable, entry, length };
};
const typeDraft = async (page: Page, editable: Locator) => {
  await editable.focus();
  await page.keyboard.press("Control+End");
  // The test server never confirms an edit, so leaving waits for it and then asks.
  await page.keyboard.type("keep this draft");
};

test("a declined Back keeps the editor, the draft and both neighbouring entries", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const errors = collectErrors(page);
  try {
    const { hrefs, editable, entry, length } = await openBetweenEntries(page);
    await typeDraft(page, editable);
    // A second Back while the first one is still held asks nothing more.
    await page.evaluate(() => history.back());
    await page.waitForTimeout(300);
    await page.evaluate(() => history.back());
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 15_000 });
    expect(await dialog.count()).toBe(1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForURL(hrefs.current);
    expect(await entry()).toEqual({ note: "current", length });
    expect(await editable.textContent()).toContain("keep this draft");
    // A heading of the same note keeps the editor, so neither direction asks.
    await page.evaluate(() => history.forward());
    await page.waitForURL(hrefs.next);
    expect(await entry()).toEqual({ note: "next", length });
    await page.evaluate(() => history.back());
    await page.waitForURL(hrefs.current);
    expect(await entry()).toEqual({ note: "current", length });
    expect(await dialog.count()).toBe(0);
    expect(await editable.textContent()).toContain("keep this draft");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a confirmed Back opens the other note and leaves the way forward", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const errors = collectErrors(page);
  try {
    const { hrefs, editable, entry, length } = await openBetweenEntries(page);
    await typeDraft(page, editable);
    await page.evaluate(() => history.back());
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Leave", exact: true }).click({ timeout: 15_000 });
    await dialog.waitFor({ state: "hidden" });
    await editable.filter({ hasText: "Agenda" }).waitFor();
    expect(page.url()).toBe(hrefs.before);
    expect(await entry()).toEqual({ note: "before", length });
    await page.evaluate(() => history.forward());
    await editable.filter({ hasText: "Wochenplan" }).waitFor();
    expect(page.url()).toBe(hrefs.current);
    expect(await entry()).toEqual({ note: "current", length });
    expect(await dialog.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a Back that cannot load its note keeps the open one, and its retry leaves the way forward", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    const { hrefs, editable, entry, length } = await openBetweenEntries(page);
    routeStateDown = true;
    await page.evaluate(() => history.back());
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    expect(page.url()).toBe(hrefs.current);
    expect(await editable.textContent()).toContain("Wochenplan");
    routeStateDown = false;
    await retry.click();
    await editable.filter({ hasText: "Agenda" }).waitFor();
    expect(page.url()).toBe(hrefs.before);
    expect(await entry()).toEqual({ note: "before", length });
    await page.evaluate(() => history.forward());
    await editable.filter({ hasText: "Wochenplan" }).waitFor();
    expect(await entry()).toEqual({ note: "current", length });
  } finally {
    routeStateDown = false;
    await page.close();
  }
}, 60_000);

for (const width of [390, 1280]) {
  test(`the slash menu accepts a choice on the last line of a short note (${width}px)`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = collectErrors(page);
    try {
      await page.goto(server.url.href + "?short");
      const editable = page.locator('.cm-content[contenteditable="true"]');
      await editable.waitFor();
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest()) documents.push(request.url());
      });
      if (width > 600) {
        await page.getByRole("link", { name: "Agenda", exact: true }).click();
        await editable.filter({ hasText: "Agenda" }).waitFor({ timeout: 5000 });
      }
      await editable.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("/");
      const menu = page.locator(".cm-tooltip-autocomplete");
      await menu.waitFor({ timeout: 3500 });
      const selected = menu.locator('[aria-selected="true"]');
      const first = await selected.textContent();
      await page.keyboard.press("ArrowDown");
      expect(await selected.textContent()).not.toBe(first);
      await page.keyboard.type("h2");
      await selected.filter({ hasText: /Heading 2/i }).waitFor({ timeout: 3500 });
      await selected.click({ timeout: 3500 });
      await page.keyboard.type("Friday");
      await editable.locator(".cm-line").filter({ hasText: "Friday" }).waitFor({ timeout: 3000 });
      expect(await editable.textContent()).not.toContain("/h2");
      expect(documents).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}

for (const fixture of [
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false },
  { mode: "rich", width: 390, height: 844, readOnly: false, dark: false, historyIncomplete: false, headings: false },
  { mode: "source", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false },
  { mode: "rich", width: 1280, height: 800, readOnly: true, dark: false, historyIncomplete: false, headings: false },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: true, historyIncomplete: true, headings: false },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: true },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false, fullWidth: true },
  { mode: "source", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false, fullWidth: true },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false, lastChange: true },
  { mode: "rich", width: 390, height: 844, readOnly: false, dark: false, historyIncomplete: false, headings: false, lastChange: true },
] as const) {
  test(`preview hands off without moving lines or glyphs: ${fixture.mode}, ${fixture.width}px, ${fixture.readOnly ? "read-only" : "write"}, ${fixture.dark ? "dark" : "light"}${fixture.headings ? ", heading code" : ""}${"fullWidth" in fixture ? ", full width" : ""}${"lastChange" in fixture ? ", last change under the title" : ""}`, async () => {
    const page = await browser.newPage({
      viewport: { width: fixture.width, height: fixture.height },
      isMobile: fixture.width === 390,
      hasTouch: fixture.width === 390,
    });
    const errors = collectErrors(page);
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/editor.js", async (route) => {
      await blocked;
      await route.continue();
    });
    try {
      await page.goto(
        `${server.url}?mode=${fixture.mode}${fixture.readOnly ? "&readonly" : ""}${fixture.dark ? "&dark" : ""}${fixture.historyIncomplete ? "&historyIncomplete" : ""}${fixture.headings ? "&headings" : ""}${"fullWidth" in fixture ? "&fullWidth" : ""}${"lastChange" in fixture ? "&lastChange" : ""}`,
        { waitUntil: "commit" },
      );
      const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
      await preview.waitFor({ state: "visible" });
      const rows = preview.locator(".notebook-note-preview__line");
      expect(await rows.nth(0).isVisible()).toBe(true);
      expect(await rows.nth(2).isVisible()).toBe(true);
      // Rich mode shows no mark before the title: the editor reveals none until the person acts in it.
      expect(await rows.nth(0).textContent()).toBe(fixture.mode === "source" ? "# Wochenplan" : "Wochenplan");
      expect(await rows.nth(2).textContent()).toContain("Wir sammeln");
      const count = (fixture.headings ? headingMarkdown : markdown).split("\n").length;
      expect(await rows.count()).toBe(count);
      expect(await rows.nth(count - 1).textContent()).toContain("a list item");
      await settle(page);
      const before = await measure(page, ".notebook-note-preview__line", count);
      // The paragraph fills the note beside the 288px navigation instead of the 44rem (704px) column.
      if ("fullWidth" in fixture) expect(before[2]!.box.width).toBeGreaterThan(900);
      const metaBefore = await measure(page, ".nb-title-meta", 1);
      if ("lastChange" in fixture) {
        closeTo(before[0]!.box.height, fixture.width === 390 ? 32 : 40, "Title: height");
        expect(metaBefore).toHaveLength(1);
      }
      release?.();
      await page.waitForSelector(".cm-content");
      await preview.waitFor({ state: "detached" });
      if (!fixture.readOnly) await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      const after = await measure(page, ".cm-line", count);
      const metaAfter = await measure(page, ".nb-title-meta", 1);
      expect(metaAfter).toHaveLength(metaBefore.length);
      metaBefore.forEach(({ box }, index) => {
        for (const property of ["top", "left", "width", "height"] as const)
          closeTo(metaAfter[index]!.box[property], box[property], `Last change: ${property}`);
      });
      expect(errors).toEqual([]);
      expect(after).toHaveLength(before.length);
      before.forEach((line, index) => {
        const mounted = after[index]!;
        for (const property of ["top", "left", "width", "height"] as const) {
          closeTo(mounted.box[property], line.box[property], `Line ${index + 1}: ${property}`);
          if (line.glyph) {
            expect(mounted.glyph).not.toBeNull();
            closeTo(mounted.glyph![property], line.glyph[property], `Glyph ${index + 1}: ${property}`);
          } else expect(mounted.glyph).toBeNull();
        }
        expect(mounted.color).toBe(line.color);
      });
      expect(await page.locator(".cm-content").textContent()).toContain("a list item");
      expect(await page.locator(".cm-content").getAttribute("contenteditable")).toBe(fixture.readOnly ? "false" : "true");
      if (!fixture.readOnly) {
        await page.locator(".cm-content").focus();
        await page.keyboard.type("Hello");
        expect(await page.locator(".cm-content").textContent()).toContain("Hello");
      }
    } finally {
      release?.();
      await page.close();
    }
  }, 30_000);
}

/**
 * Where and how each of the words, every tag, every sign of a list and every table row of the parity note is drawn. The
 * height starts at the title: the row of the note's symbol above it belongs to the note's page, not to the editor.
 */
const drawn = (page: Page) =>
  page.evaluate((words) => {
    const root = document.querySelector(".cm-content, #notebook-book-content")!;
    const round = (value: number) => Math.round(value * 10) / 10 + 0;
    const find = (words: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(words);
        if (at < 0) continue;
        const range = new Range();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        return { box: range.getClientRects()[0]!, element: node.parentElement! };
      }
      return null;
    };
    const title = find(words[0]!)!.box.y;
    const place = (box: { x: number; y: number }) => ({ left: round(box.x), top: round(box.y - title) });
    const px = (value: string) => `${round(Number.parseFloat(value))}px`;
    const type = (style: CSSStyleDeclaration) => [style.color, px(style.fontSize), style.fontWeight].join(" ");
    /** The line a mark draws through or under the words; what stands in a box of its own takes none from around it. */
    const line = (element: Element, kind: string) => {
      for (let at: Element | null = element; at && at !== root; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.textDecorationLine.includes(kind)) return style.textDecorationColor;
        if (style.display === "inline-block") break;
      }
      return "none";
    };
    // The editor draws the signs of a list as elements, Book before the entry.
    const editor = root.matches(".cm-content");
    const before = (entry: Element) => {
      const style = getComputedStyle(entry, "::before");
      const box = entry.getBoundingClientRect();
      return { style, box: { x: box.x + Number.parseFloat(style.left), y: box.y + Number.parseFloat(style.top) } };
    };
    const sign = (element: Element) => ({ style: getComputedStyle(element), box: element.getBoundingClientRect() });
    const all = (selector: string) => [...root.querySelectorAll(selector)];
    const task = (entry: Element) => entry.querySelector(":scope > input, :scope > p:first-child > input") !== null;
    const dots = editor
      ? all(".custom-list-dot").map(sign)
      : all("ul > li")
          .filter((entry) => !task(entry))
          .map(before);
    const numbers = editor ? all(".custom-list-marker-ordered").map(sign) : all("ol > li").map(before);
    const named = <T>(name: string, items: T[], see: (item: T) => { left: number; top: number; look: string }) =>
      Object.fromEntries(items.map((item, index) => [`${name} ${index + 1}`, see(item)]));
    return {
      ...Object.fromEntries(
        words.map((words) => {
          const found = find(words);
          return [words, found && { ...place(found.box), look: type(getComputedStyle(found.element)) }];
        }),
      ),
      ...named("tag", all(".nb-inline-tag:has(.cm-tag-pill), .notebook-book-tag"), (tag) => {
        const box = tag.getBoundingClientRect();
        const pill = getComputedStyle(tag.querySelector("a") ?? tag);
        return { ...place(box), look: [px(`${box.width}`), px(`${box.height}`), pill.backgroundColor, type(pill)].join(" ") };
      }),
      ...named("dot", dots, ({ style, box }) => ({
        ...place(box),
        look: [px(style.width), px(style.height), style.borderRadius, style.borderTopWidth, style.backgroundColor, style.color].join(" "),
      })),
      ...named("number", numbers, ({ style, box }) => ({
        ...place(box),
        look: [px(style.width), px(style.height), style.paddingRight, style.fontVariantNumeric, type(style)].join(" "),
      })),
      ...named("task", all('input[type="checkbox"]').map(sign), ({ style, box }) => ({
        ...place(box),
        look: [
          px(style.width),
          px(style.height),
          style.borderTopWidth,
          style.borderTopColor,
          style.borderRadius,
          style.backgroundColor,
        ].join(" "),
      })),
      ...named("table row", [...root.querySelector("table")!.rows], (row) => {
        const box = row.getBoundingClientRect();
        const cell = getComputedStyle(row.cells[0]!);
        return {
          ...place(box),
          look: [Math.round(box.width), Math.round(box.height), cell.borderBottomWidth, cell.borderBottomColor].join(" "),
        };
      }),
      "link's line": { left: 0, top: 0, look: line(find("Beispielseite")!.element, "underline") },
      "finished task's line": { left: 0, top: 0, look: line(find("Fertige Aufgabe")!.element, "line-through") },
      "open task's line": { left: 0, top: 0, look: line(find("Offen darin")!.element, "line-through") },
    } as Record<string, { left: number; top: number; look: string } | null>;
  }, parityWords);

// the desktop in both themes, a window with the narrow grid beside the navigation, and the phone
for (const [width, theme] of [
  [1440, "light"],
  [1440, "dark"],
  [900, "light"],
  [390, "light"],
] as const)
  test(`${width}, ${theme}: every line, sign and table row stands and looks in Book as in Edit`, async () => {
    // CodeMirror draws only what stands near the screen, so the screen is high; and lower than the note, so both views
    // have their scroll bar.
    const pages = await Promise.all(
      ["", "&book"].map(async (view) => {
        const page = await browser.newPage({ viewport: { width, height: 1600 }, isMobile: width === 390, hasTouch: width === 390 });
        await page.goto(`${server.url}?parity&lastChange${view}${theme === "dark" ? "&dark" : ""}`);
        return page;
      }),
    );
    const [write, book] = pages as [Page, Page];
    try {
      await write.locator('.cm-content[contenteditable="true"]').waitFor();
      await write.locator(".k2b-ste-table").waitFor();
      await settle(write);
      await settle(book);
      const [edit, read] = [await drawn(write), await drawn(book)];
      expect(Object.keys(read)).toEqual(Object.keys(edit));
      expect(
        Object.entries(edit).flatMap(([name, there]) => {
          const here = read[name];
          if (!there || !here) return [`${name}: ${there ? "not in Book" : "not in Edit"}`];
          return [
            ...(Math.abs(here.left - there.left) > 1 ? [`${name}: left ${there.left} in Edit, ${here.left} in Book`] : []),
            ...(Math.abs(here.top - there.top) > 1 ? [`${name}: top ${there.top} in Edit, ${here.top} in Book`] : []),
            ...(here.look === there.look ? [] : [`${name}: ${there.look} in Edit, ${here.look} in Book`]),
          ];
        }),
      ).toEqual([]);
      // Every line of the quote has its mark, also the one without words, and no line stands beside it.
      const marks = await write.evaluate(() =>
        [...document.querySelectorAll(".cm-line")]
          .filter((line) => line.textContent!.startsWith(">"))
          .map((line) => getComputedStyle(document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()!.parentElement!).color),
      );
      expect(marks).toHaveLength(4);
      const quote = await book.evaluate(() => {
        const mark = (element: Element, place: string) => {
          const style = getComputedStyle(element, place);
          return style.content.startsWith('">') ? [style.color] : [];
        };
        return {
          marks: [...document.querySelectorAll("blockquote > p, blockquote .notebook-book-quote-line")].flatMap((line) => [
            ...mark(line, "::before"),
            ...mark(line, "::after"),
          ]),
          beside: getComputedStyle(document.querySelector("blockquote")!).borderLeftWidth,
        };
      });
      expect(quote).toEqual({ marks, beside: "0px" });
    } finally {
      await write.close();
      await book.close();
    }
  }, 30_000);

test("a note longer than the preview keeps the editor's gutter and lines: source, 1280px", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = collectErrors(page);
  let release: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/editor.js", async (route) => {
    await blocked;
    await route.continue();
  });
  try {
    await page.goto(`${server.url}?many&mode=source`, { waitUntil: "commit" });
    const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
    await preview.waitFor({ state: "visible" });
    expect(await preview.locator(".notebook-note-preview__line").count()).toBe(EARLY_VIEW_BUDGET.lines);
    await settle(page);
    const before = await measure(page, ".notebook-note-preview__line", 20);
    release?.();
    await page.waitForSelector(".cm-content");
    await preview.waitFor({ state: "detached" });
    await settle(page);
    const after = await measure(page, ".cm-line", 20);
    expect(errors).toEqual([]);
    expect(after).toHaveLength(before.length);
    before.forEach((line, index) => {
      for (const property of ["top", "left", "width", "height"] as const) {
        closeTo(after[index]!.box[property], line.box[property], `Line ${index + 1}: ${property}`);
        closeTo(after[index]!.glyph![property], line.glyph![property], `Glyph ${index + 1}: ${property}`);
      }
    });
  } finally {
    release?.();
    await page.close();
  }
}, 30_000);

/** The first line row at the scroll port's top edge, with its text and where it starts relative to that edge. */
const topLine = (page: Page, line: string) =>
  page.evaluate((line) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>(line));
    const port = rows[0]?.closest(".k2b-scroll-area");
    if (!port) throw new Error(`No scroll port around ${line}`);
    const edge = port.getBoundingClientRect().top;
    const row = rows.find((row) => row.getBoundingClientRect().bottom > edge);
    if (!row) throw new Error(`No ${line} at the top edge`);
    return { text: row.textContent, offset: row.getBoundingClientRect().top - edge, scrolled: port.scrollTop };
  }, line);

for (const fixture of [
  { mode: "rich", width: 1280, height: 800, readOnly: false, anew: false },
  { mode: "rich", width: 1280, height: 800, readOnly: false, anew: true },
  { mode: "rich", width: 390, height: 844, readOnly: false, anew: true },
  { mode: "rich", width: 390, height: 844, readOnly: true, anew: false },
  { mode: "source", width: 1280, height: 800, readOnly: false, anew: false },
] as const) {
  test(`the editor opens where the reader scrolled the preview: ${fixture.mode}, ${fixture.width}px, ${fixture.readOnly ? "read-only" : "write"}${fixture.anew ? ", drawn anew before" : ""}`, async () => {
    const page = await browser.newPage({
      viewport: { width: fixture.width, height: fixture.height },
      isMobile: fixture.width === 390,
      hasTouch: fixture.width === 390,
    });
    const errors = collectErrors(page);
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/editor.js", async (route) => {
      await blocked;
      await route.continue();
    });
    try {
      await page.goto(`${server.url}?long&mode=${fixture.mode}${fixture.readOnly ? "&readonly" : ""}${fixture.anew ? "&anew" : ""}`, {
        waitUntil: "commit",
      });
      const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
      await preview.waitFor({ state: "visible" });
      await settle(page);
      // Halfway into a wrapped line, so the restore has to keep an offset and not only a line.
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = 1210;
      });
      await settle(page);
      const before = await topLine(page, ".notebook-note-preview__line");
      expect(before.scrolled).toBeGreaterThan(1000);
      expect(before.text).not.toStartWith("Zeile 1:");
      // The line at the top edge in every frame, so not even one frame shows the note's start.
      const frames: string[] = [];
      await page.exposeFunction("recordTopLine", (text: string) => frames.push(text));
      await page.evaluate(() => {
        const record: unknown = Reflect.get(window, "recordTopLine");
        const frame = () => {
          const rows = Array.from(document.querySelectorAll<HTMLElement>(".notebook-note-preview__line, .cm-line"));
          const edge = rows[0]?.closest(".k2b-scroll-area")?.getBoundingClientRect().top ?? 0;
          if (typeof record === "function") record(rows.find((row) => row.getBoundingClientRect().bottom > edge)?.textContent ?? "");
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      release?.();
      await page.waitForSelector(".cm-content");
      await preview.waitFor({ state: "detached" });
      if (!fixture.readOnly) await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      const after = await topLine(page, ".cm-line");
      expect(errors).toEqual([]);
      expect(frames.length).toBeGreaterThan(0);
      expect(new Set(frames)).toEqual(new Set([before.text]));
      expect(after.text).toBe(before.text);
      closeTo(after.offset, before.offset, "Offset of the line at the top edge");
      if (!fixture.readOnly) {
        expect(await page.evaluate(() => document.activeElement?.classList.contains("cm-content"))).toBe(true);
      }
    } finally {
      release?.();
      await page.close();
    }
  }, 30_000);
}

for (const [note, width] of [
  ["chart", 375],
  ["chart", 1280],
  ["bars5", 375],
  ["bars15", 375],
  ["bars30", 375],
] as const) {
  test(`a chart that the server could not draw in time keeps its box while it loads and once it is drawn: ${note}, ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 600, hasTouch: width < 600 });
    const errors = collectErrors(page);
    let releaseEditor: (() => void) | undefined;
    let releasePreview: (() => void) | undefined;
    const editorHeld = new Promise<void>((resolve) => {
      releaseEditor = resolve;
    });
    const previewHeld = new Promise<void>((resolve) => {
      releasePreview = resolve;
    });
    await page.route("**/editor.js", async (route) => {
      await editorHeld;
      await route.continue();
    });
    await page.route("**/block-preview", async (route) => {
      await previewHeld;
      await route.continue();
    });
    const box = (selector: string) =>
      page.locator(selector).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
      });
    const same = (actual: Awaited<ReturnType<typeof box>>, expected: Awaited<ReturnType<typeof box>>, context: string) => {
      for (const property of ["top", "left", "width", "height"] as const)
        closeTo(actual[property], expected[property], `${context}: ${property}`);
    };
    try {
      await page.goto(`${server.url}?${note}&mode=rich&late`, { waitUntil: "commit" });
      const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
      await preview.waitFor({ state: "visible" });
      await settle(page);
      const reserved = await box(`#${NOTE_PREVIEW_ID} .cm-query-block-widget`);
      const reservedFrame = await box(`#${NOTE_PREVIEW_ID} .notebook-book-chart`);
      // Title, subtitle and an 18rem frame: never a one-line placeholder. Thirty bar rows need far more.
      expect(reservedFrame.height).toBeGreaterThan(note === "bars30" ? 640 : 320);
      releaseEditor?.();
      await page.waitForSelector(".cm-content .cm-query-block-widget .notebook-book-chart");
      await preview.waitFor({ state: "detached" });
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      same(await box(".cm-content .cm-query-block-widget"), reserved, "Loading widget");
      same(await box(".cm-content .notebook-book-chart"), reservedFrame, "Loading frame");
      releasePreview?.();
      await page.waitForSelector(".cm-content .notebook-book-chart svg");
      await settle(page);
      same(await box(".cm-content .cm-query-block-widget"), reserved, "Drawn widget");
      same(await box(".cm-content .notebook-book-chart"), reservedFrame, "Drawn frame");
      if (note === "chart") expect(await page.locator(".cm-content .k2b-chart-legend li").allTextContents()).toEqual(["Umsatz", "Kosten"]);
      else expect(await page.locator(".cm-content .notebook-book-chart svg [data-chart-datum]").count()).toBe(Number(note.slice(4)));
      expect(errors).toEqual([]);
    } finally {
      releaseEditor?.();
      releasePreview?.();
      await page.close();
    }
  }, 30_000);
}

// The editor draws only what is near the viewport, so the page prints the note's Book copy instead (#1281).
for (const readOnly of [false, true])
  test(`prints the whole note from its Book copy, with text typed just before: ${readOnly ? "read-only" : "write"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = collectErrors(page);
    try {
      await page.goto(`${server.url}?print${readOnly ? "&readonly" : ""}`);
      await page.waitForSelector(".cm-content");
      const copy = page.locator(".notebook-note-print");
      await copy.waitFor({ state: "attached" });
      expect(await copy.boundingBox()).toBeNull();
      if (!readOnly) {
        await page.locator('.cm-content[contenteditable="true"]').waitFor();
        await page.locator(".cm-content").focus();
        await page.keyboard.press("Control+End");
        await page.keyboard.type(" Zuletzt getippt.");
      }
      await page.emulateMedia({ media: "print" });
      await page.waitForSelector(".notebook-note-print[data-print-region]", { state: "attached" });
      for (const selector of ["#navigation", ".cm-editor"]) expect(await page.locator(selector).boundingBox(), selector).toBeNull();
      const paragraphs = copy.locator("p");
      expect(await paragraphs.count()).toBe(150);
      for (const paragraph of await paragraphs.all()) expect(await paragraph.boundingBox()).not.toBeNull();
      expect((await paragraphs.last().boundingBox())!.y).toBeGreaterThan(800);
      expect(await copy.locator("h1").textContent()).toBe("Feldnotizen");
      if (!readOnly) expect(await paragraphs.last().textContent()).toContain("Zuletzt getippt.");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

type Seen = { line: number; block: boolean; top: number; left: number; width: number; height: number; glyphs: string[] };
/**
 * What only the browser draws, in the room kept for it: the menus of a table's rows and columns, which show on hover, the
 * buttons in a chart's title row, and the diagram in its frame. The rows around them are measured all the same.
 */
const LATER = ".k2b-ste-grip, .notebook-book-chart__actions, .cm-mermaid-widget > *";
/** Every row on the screen, with the place of each piece of text, sign, image and drawing in it. */
const rowsOnScreen = (page: Page): Promise<Seen[]> =>
  page.evaluate((LATER) => {
    const early = document.querySelector("#notebook-note-preview .notebook-note-preview__rows");
    const root = early ?? document.querySelector(".cm-content")!;
    const port = root.closest(".k2b-scroll-area")!.getBoundingClientRect();
    const round = (value: number) => Math.round(value * 4) / 4;
    const rows: Seen[] = [];
    let line = 1;
    // The early view keeps its later rows in groups.
    const all = [...root.children].flatMap((row) => (row.matches(".notebook-note-preview__later") ? [...row.children] : [row]));
    for (const row of all) {
      const box = row.getBoundingClientRect();
      const block = !row.matches(".cm-line, .notebook-note-preview__line");
      if (box.height > 0 && box.bottom > port.top && box.top < port.bottom && !row.matches(".cm-gap")) {
        const glyphs: string[] = [];
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node instanceof Element) {
            if (!node.matches("img, svg, input, button, table, td, th, i") || node.closest(LATER)) continue;
            const at = node.getBoundingClientRect();
            glyphs.push(
              [node.localName, at.left, at.top, at.width, at.height].map((v) => (typeof v === "number" ? round(v) : v)).join(" "),
            );
            continue;
          }
          const parent = node.parentElement!;
          if (!node.textContent!.trim() || parent.closest(`style, .katex-mathml, ${LATER}`)) continue;
          const range = document.createRange();
          // Only what a person sees: WebKit counts a blank at the end of a line in editable text and nowhere else.
          range.setStart(node, 0);
          range.setEnd(node, node.textContent!.trimEnd().length);
          const at = range.getClientRects()[0];
          if (at)
            glyphs.push(
              [
                "text",
                round(at.left),
                round(at.top),
                round(at.width),
                round(at.height),
                getComputedStyle(parent).color,
                node.textContent,
              ].join(" "),
            );
        }
        rows.push({ line, block, top: box.top, left: box.left, width: box.width, height: box.height, glyphs });
      }
      line++;
    }
    return rows;
  }, LATER);

/** Holds the editor's code, so that a test looks at the early view as long as it likes. */
const openEarly = async (page: Page, query: string, path = "") => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/editor.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${server.url}${path}?${query}`, { waitUntil: "commit" });
  const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
  await preview.waitFor({ state: "visible" });
  await page.locator(".notebook-note-preview__rows > :last-child").waitFor({ state: "attached" });
  await settle(page);
  const takeOver = async () => {
    release();
    await page.waitForSelector(".cm-content");
    await preview.waitFor({ state: "detached" });
  };
  return { preview, release, takeOver };
};

/** What differs by more than a pixel, or at all in words, signs and colours. */
const differences = (before: Seen[], after: Seen[]) => {
  const found: string[] = [];
  if (before.length !== after.length) found.push(`${before.length} rows before, ${after.length} after`);
  before.forEach((row, index) => {
    const there = after[index];
    if (!there) return;
    for (const side of ["top", "left", "width", "height"] as const)
      if (Math.abs(row[side] - there[side]) > 1) found.push(`row ${row.line}: ${side} ${row[side]} before, ${there[side]} after`);
    if (row.glyphs.length !== there.glyphs.length)
      found.push(`row ${row.line}: ${JSON.stringify(row.glyphs)} before, ${JSON.stringify(there.glyphs)} after`);
    else
      row.glyphs.forEach((glyph, at) => {
        const [here, now] = [glyph.split(" "), there.glyphs[at]!.split(" ")];
        const far = [1, 2, 3, 4].some((part) => Math.abs(Number(here[part]) - Number(now[part])) > 1);
        if (far || here[0] !== now[0] || here.slice(5).join(" ") !== now.slice(5).join(" "))
          found.push(`row ${row.line}: "${glyph}" before, "${there.glyphs[at]}" after`);
      });
  });
  return found;
};

for (const height of [600, 2160])
  test(`the early view drawn anew shows every row of the screen, and the later ones once the reader scrolls: ${height}px`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height } });
    try {
      const { preview, release } = await openEarly(page, "print&anew=alone");
      const old = await preview.elementHandle();
      release();
      await page.waitForFunction((old) => !old?.isConnected, old);
      await settle(page);
      // A row that is not laid out has no text on the screen.
      const seen = () =>
        page.evaluate(() => {
          const port = document.querySelector("#notebook-note-preview .k2b-scroll-area")!.getBoundingClientRect();
          const rows = [...document.querySelectorAll("#notebook-note-preview [data-line]")].filter((row) => row.textContent!.trim());
          const inside = rows.filter(
            (row) => row.getBoundingClientRect().bottom > port.top && row.getBoundingClientRect().top < port.bottom,
          );
          return { waiting: rows.filter((row) => !row.checkVisibility()).length, inside: inside.map((row) => row.checkVisibility()) };
        });
      const first = await seen();
      expect(first.inside.length).toBeGreaterThan(5);
      expect(first.inside).not.toContain(false);
      expect(first.waiting > 0).toBe(height === 600);
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = port.scrollHeight;
      });
      await settle(page);
      const scrolled = await seen();
      expect(scrolled.waiting).toBe(0);
      expect(scrolled.inside.length).toBeGreaterThan(5);
      expect(scrolled.inside).not.toContain(false);
    } finally {
      await page.close();
    }
  }, 30_000);

for (const [width, height, mode, theme] of [
  [1440, 900, "write", "light"],
  [1440, 900, "write", "dark"],
  [1440, 900, "readonly", "light"],
  [390, 844, "write", "light"],
  [390, 844, "readonly", "light"],
] as const)
  test(`the editor takes over a note of every kind and nothing moves: ${width}px, ${mode}, ${theme}`, async () => {
    const query = `kinds&lastChange${mode === "readonly" ? "&readonly" : ""}${theme === "dark" ? "&dark" : ""}`;
    const open = () => browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    const measured = await open();
    let last = 0;
    let insideTable = 0;
    try {
      await openEarly(measured, query);
      [last, insideTable] = await measured.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port): [number, number] => {
        const table = port.querySelector("table")!.getBoundingClientRect();
        return [port.scrollHeight - port.clientHeight, Math.round(table.top + table.height / 2 - port.getBoundingClientRect().top)];
      });
    } finally {
      await measured.close();
    }
    const found: string[] = [];
    // One screen after the other: the note is opened anew for each, scrolled there before the editor comes.
    const tops = [insideTable, last];
    for (let top = 0; top < last; top += height - 160) tops.push(top);
    for (const top of tops) {
      const page = await open();
      const errors = collectErrors(page);
      const asked: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/block-preview")) asked.push(request.url());
      });
      try {
        const { takeOver } = await openEarly(page, query);
        await page.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port, top) => {
          port.scrollTop = top;
        }, top);
        await settle(page);
        const before = await rowsOnScreen(page);
        await takeOver();
        if (mode === "write") await page.locator('.cm-content[contenteditable="true"]').waitFor();
        await settle(page);
        const after = await rowsOnScreen(page);
        expect(before.length).toBeGreaterThan(3);
        found.push(...differences(before, after).map((what) => `at ${top}: ${what}`));
        expect(asked).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
    expect(found).toEqual([]);
  }, 120_000);

/** The rows on the screen in every painted frame from now on, each different picture once: where a row stands and its text. */
const recordFrames = (page: Page) =>
  page.evaluateHandle(() => {
    const frames: string[] = [];
    const paint = new MessageChannel();
    // The message comes after the frame is painted, so it sees what the person saw.
    paint.port1.onmessage = () => {
      const early = document.querySelector("#notebook-note-preview .notebook-note-preview__rows");
      const root = early ?? document.querySelector(".cm-content");
      const port = root?.closest(".k2b-scroll-area")?.getBoundingClientRect();
      const later = ".notebook-note-preview__later";
      const all = [...(root?.children ?? [])].flatMap((row) => (row.matches(later) ? [...row.children] : [row]));
      const rows = all.flatMap((row) => {
        const box = row.getBoundingClientRect();
        if (!port || box.height === 0 || box.bottom <= port.top || box.top >= port.bottom || row.matches(".cm-gap")) return [];
        const grid = row.querySelector("table")?.getBoundingClientRect();
        const places = [box.top, box.left, box.width, box.height, grid?.left ?? 0, grid?.width ?? 0].map(Math.round);
        return [`${places.join(" ")} ${row.textContent!.replace(/\s+/g, " ").trim().slice(0, 40)}`];
      });
      const seen = rows.join("\n");
      if (seen !== frames.at(-1)) frames.push(seen);
    };
    const next = () => {
      paint.port2.postMessage(null);
      requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
    return frames;
  });

for (const [note, width, height, mode] of [
  ["kinds", 1440, 900, "write"],
  ["kinds", 390, 844, "readonly"],
  // With `parity` the page has the styles of the real one, where no bar takes room from the text.
  ["long&parity", 1440, 900, "write"],
] as const)
  test(`every frame of the takeover shows the same rows, also on a slow device: ${note}, ${width}px, ${mode}`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const { takeOver } = await openEarly(page, `${note}${mode === "readonly" ? "&readonly" : ""}`);
      // A phone's processor needs long enough for a note that the editor would show frames of an unfinished one.
      if (browser.browserType().name() === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      }
      const recorded = await recordFrames(page);
      await settle(page);
      await takeOver();
      if (mode === "write") await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      const frames = await recorded.jsonValue();
      const first = frames[0]!.split("\n");
      expect(first.length).toBeGreaterThan(3);
      const moved = frames.flatMap((frame, index) => {
        const rows = frame.split("\n");
        if (rows.length !== first.length)
          return [`frame ${index}: ${rows.length} rows instead of ${first.length}, the last one "${rows.at(-1)}"`];
        return rows.flatMap((row, at) => {
          const [seen, wanted] = [row.split(" "), first[at]!.split(" ")];
          const far = seen.slice(0, 6).some((place, side) => Math.abs(Number(place) - Number(wanted[side])) > 1);
          return far || seen.slice(6).join(" ") !== wanted.slice(6).join(" ") ? [`frame ${index}: "${row}" instead of "${first[at]}"`] : [];
        });
      });
      expect(moved).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a selection made in the early view stays when the editor takes over", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { takeOver } = await openEarly(page, "markdown");
    await page
      .locator(".notebook-note-preview__line")
      .nth(6)
      .dblclick({ position: { x: 60, y: 10 } });
    const words = await page.evaluate(() => document.getSelection()!.toString().trim());
    expect(words.length).toBeGreaterThan(2);
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    expect(await page.evaluate(() => document.getSelection()!.toString().trim())).toBe(words);
  } finally {
    await page.close();
  }
}, 30_000);

const FINISHED = '.cm-content input[type="checkbox"]';
for (const moment of ["long before", "while the pointer is down"] as const)
  test(`a task pressed in the early view is done once the person can write: ${moment}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    const errors = collectErrors(page);
    try {
      const { preview, takeOver, release } = await openEarly(page, "parity");
      const task = preview.locator('input[type="checkbox"]').first();
      expect(await task.isChecked()).toBe(false);
      if (moment === "long before") {
        await task.click();
        expect(await task.isChecked()).toBe(false);
        expect(await task.getAttribute("aria-busy")).toBe("true");
        await takeOver();
      } else {
        await task.hover();
        await page.mouse.down();
        release();
        await page.waitForTimeout(1500);
        // The page waits for the release, so the press ends on what it began on.
        expect(await preview.count()).toBe(1);
        await page.mouse.up();
        await preview.waitFor({ state: "detached" });
      }
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
      expect(await page.locator(".cm-content").textContent()).toContain("Offene Aufgabe");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

const boxes = (page: Page) => page.locator(FINISHED).evaluateAll((all) => all.map((box) => box instanceof HTMLInputElement && box.checked));

test("every task pressed in the early view is done, and once for two presses on the same one", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  const errors = collectErrors(page);
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    const tasks = preview.locator('input[type="checkbox"]');
    const before = await tasks.evaluateAll((all) => all.map((box) => box instanceof HTMLInputElement && box.checked));
    expect(before.slice(0, 4)).toEqual([false, true, false, false]);
    // The first task twice: nothing had happened yet when it was pressed again.
    for (const index of [0, 1, 3, 0]) await tasks.nth(index).click();
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    expect(await boxes(page)).toEqual(before.map((done, index) => ([0, 1, 3].includes(index) ? !done : done)));
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a task pressed in the early view is not done in the next note", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, reducedMotion: "reduce" });
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  try {
    // The same task stands on the same line of the next note.
    agendaMarkdown = `${parityMarkdown}\n\nDie andere Notiz.`;
    await page.route("**/notes/note01/document**", async (route) => {
      await held;
      await route.abort();
    });
    const { preview, takeOver } = await openEarly(page, "parity", "app/notebooks/book01/notes/note01");
    await preview.locator('input[type="checkbox"]').first().click();
    await takeOver();
    expect(await page.locator('.cm-content[contenteditable="true"]').count()).toBe(0);
    await page.locator("#navigation").getByRole("link", { name: "Agenda", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
    await page.waitForURL("**/notes/note02");
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    expect((await boxes(page)).slice(0, 4)).toEqual([false, true, false, false]);
  } finally {
    open();
    agendaMarkdown = "# Agenda\n\n";
    await page.close();
  }
}, 30_000);

/** Events of a finger, one right after the other, on what stands at this place now. */
const finger = (page: Page, [x, y]: readonly [number, number], ...types: ("pointerdown" | "pointerup" | "click")[]) =>
  // settled: a finger meets what stands there at this moment, also while the view is drawn anew, and that is the subject.
  page.evaluate(
    ({ types, x, y }) => {
      for (const type of types) {
        const at = { bubbles: true, cancelable: true, detail: type === "click" ? 1 : 0, clientX: x, clientY: y, pointerType: "touch" };
        document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent(type, at));
      }
    },
    { types, x, y },
  );
const middleOf = async (element: Locator) => {
  // settled: openEarly has waited for the fonts and the first frames, and the page's code that could move the view is still held.
  const box = (await element.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

test("a tap with a finger acts once in the early view", async () => {
  // As high as the first view, so nothing scrolls before the tap.
  const context = await browser.newContext({ viewport: { width: 390, height: 2160 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    let opened = 0;
    await page.exposeFunction("countOpened", () => opened++);
    await page.evaluate(() => {
      window.open = () => {
        Reflect.get(window, "countOpened")();
        return null;
      };
    });
    const arrow = preview.locator(".cm-link-icon").first();
    await arrow.tap();
    // Longer than a click may take.
    await page.waitForTimeout(1000);
    expect(opened).toBe(1);
    // On a slow device the click comes a while after the finger has left.
    const place = await middleOf(arrow);
    await finger(page, place, "pointerdown", "pointerup");
    await page.waitForTimeout(600);
    await finger(page, place, "click");
    await page.waitForTimeout(600);
    expect(opened).toBe(2);
    const task = preview.locator('input[type="checkbox"]').first();
    await task.tap();
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await page.waitForTimeout(1000);
    expect((await boxes(page)).slice(0, 4)).toEqual([true, true, false, false]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const pointer of ["mouse", "finger"] as const)
  test(`a press acts once when the early view is drawn anew under it: ${pointer}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { preview, release } = await openEarly(page, "parity&anew");
      const task = preview.locator('input[type="checkbox"]').first();
      const old = await task.elementHandle();
      const place = await middleOf(task);
      if (pointer === "mouse") {
        await page.mouse.move(...place);
        await page.mouse.down();
      } else await finger(page, place, "pointerdown");
      release();
      await page.waitForFunction((old) => !old?.isConnected, old);
      if (pointer === "mouse") await page.mouse.up();
      else {
        // The click of a finger comes later than its release and lands on what stands there by then.
        await finger(page, place, "pointerup");
        await page.waitForTimeout(100);
        await finger(page, place, "click");
      }
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.waitForTimeout(1000);
      expect((await boxes(page)).slice(0, 4)).toEqual([true, true, false, false]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a link pressed in the early view opens when the view is drawn anew under it", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, release } = await openEarly(page, "parity&anew");
    const link = preview.getByText("Wareneingang");
    const old = await link.elementHandle();
    await link.hover();
    await page.mouse.down();
    release();
    await page.waitForFunction((old) => !old?.isConnected, old);
    await page.mouse.up();
    await page.waitForURL("**/app/notebooks/book01/notes/note02", { waitUntil: "commit" });
  } finally {
    await page.close();
  }
}, 30_000);

/** A link to another page of Cloud, which its shell opens without loading a new document. */
const linkElsewhere = async (page: Page) => {
  await page.locator("#navigation").evaluate((navigation) => {
    const link = document.createElement("a");
    link.href = "/app/notebooks/book01/tags";
    link.textContent = "Tags";
    navigation.append(link);
  });
  return page.locator("#navigation").getByRole("link", { name: "Tags", exact: true });
};

for (const by of ["the early view", "the editor"] as const)
  test(`${by} asks before a page swap leaves a task that still waits`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, reducedMotion: "reduce" });
    const native: string[] = [];
    page.on("dialog", (dialog) => {
      native.push(dialog.type());
      void dialog.accept();
    });
    let open = () => {};
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    try {
      await page.route("**/notes/note01/document**", async (route) => {
        await held;
        await route.continue();
      });
      const early = by === "the early view";
      const { preview, release, takeOver } = await openEarly(
        page,
        `parity&anew${early ? "=alone" : ""}`,
        "app/notebooks/book01/notes/note01",
      );
      const { pathname } = new URL(page.url());
      const other = await linkElsewhere(page);
      const task = preview.locator('input[type="checkbox"]').first();
      const old = await task.elementHandle();
      await task.click();
      if (early) {
        release();
        await page.waitForFunction((old) => !old?.isConnected, old);
      } else await takeOver();
      const question = page.getByRole("dialog");
      await other.click();
      await question.getByRole("button", { name: "Cancel", exact: true }).click();
      await question.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(pathname);
      if (!early) {
        // Who stays gets the task done.
        open();
        await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
      }
      await other.click();
      await question.getByRole("button", { name: "Leave", exact: true }).click();
      await page.waitForURL("**/app/notebooks/book01/tags", { waitUntil: "commit" });
      // One question for one way out, also when the swap loads a new document in the end.
      expect(native).toEqual([]);
    } finally {
      open();
      await page.close();
    }
  }, 30_000);

test("the browser asks when the shell runs and the note's own code does not yet", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, release } = await openEarly(page, "parity&anew=held", "app/notebooks/book01/notes/note01");
    const { pathname } = new URL(page.url());
    const other = await linkElsewhere(page);
    await preview.locator('input[type="checkbox"]').first().click();
    release();
    await page.waitForFunction(() => Reflect.get(window, "shellRuns") === true);
    const asked = page.waitForEvent("dialog");
    const clicked = other.click({ noWaitAfter: true });
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await clicked;
    expect(new URL(page.url()).pathname).toBe(pathname);
  } finally {
    await page.close();
  }
}, 30_000);

test("a button pressed in the early view changes the note once the person can write", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  try {
    await page.route("**/notes/note01/document**", async (route) => {
      await held;
      await route.continue();
    });
    const { preview, takeOver } = await openEarly(page, "parity");
    // The line stands in both views.
    const lines = page.locator(".notebook-note-preview__line, .cm-line").filter({ hasText: "darin und danach" });
    await preview.locator(".cm-tag-remove").first().click();
    await takeOver();
    await settle(page);
    // The editor stands, and nobody can write yet.
    expect(await page.locator('.cm-content[contenteditable="true"]').count()).toBe(0);
    expect(await lines.innerText()).toContain("#lager");
    open();
    await lines.filter({ hasNotText: "#lager" }).waitFor();
  } finally {
    open();
    await page.close();
  }
}, 30_000);

test("the browser asks before it leaves a page with a task that still waits", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, takeOver } = await openEarly(page, "parity", "app/notebooks/book01/notes/note01");
    const { pathname } = new URL(page.url());
    const other = page.locator("#navigation").getByRole("link", { name: "Agenda", exact: true });
    await preview.locator('input[type="checkbox"]').first().click();
    // The page's code has not run, so the link loads a new page.
    const asked = page.waitForEvent("dialog");
    // The click is over only once the question is answered.
    const clicked = other.click({ noWaitAfter: true });
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await clicked;
    expect(new URL(page.url()).pathname).toBe(pathname);
    await takeOver();
    await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
  } finally {
    await page.close();
  }
}, 30_000);

test("a task pressed in the early view is not done when another one stands there by then", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    await preview.locator('input[type="checkbox"]').first().click();
    servedSnapshot = snapshot(parityMarkdown.replace("- [ ] Offene Aufgabe", "- [ ] Neue Aufgabe\n- [ ] Offene Aufgabe"));
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await page.locator(".cm-line").filter({ hasText: "Neue Aufgabe" }).waitFor();
    await settle(page);
    expect((await boxes(page)).slice(0, 4)).toEqual([false, false, true, false]);
    await page.getByText("The note changed here while it was opening.").first().waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

for (const pointer of ["mouse", "finger"] as const)
  test(`links in the early view work at once: ${pointer}`, async () => {
    const phone = pointer === "finger" ? { isMobile: true, hasTouch: true } : {};
    const context = await browser.newContext({ viewport: { width: phone.isMobile ? 390 : 1440, height: 1600 }, ...phone });
    const page = await context.newPage();
    try {
      const { preview } = await openEarly(page, "parity");
      const press = (link: Locator) => (phone.hasTouch ? link.tap() : link.click());
      await context.route("https://example.test/**", (route) => route.fulfill({ body: "Plan", contentType: "text/html" }));
      const opened = context.waitForEvent("page");
      // As in the editor, the arrow behind a web link opens it.
      await press(preview.locator(".cm-link-icon").first());
      expect((await opened).url()).toBe("https://example.test/plan");
      await page.bringToFront();
      await press(preview.getByText("Wareneingang"));
      await page.waitForURL("**/app/notebooks/book01/notes/note02", { waitUntil: "commit" });
    } finally {
      await context.close();
    }
  }, 30_000);

const FIELD = 'textarea[aria-label="Note editor surface"]';
const WRITABLE = '.cm-content[contenteditable="true"]';
/** Holds the note's document too: without it the editor stands there and takes no input. */
const openHeld = async (page: Page, query: string, saved?: string) => {
  let read = () => {};
  const held = new Promise<void>((resolve) => {
    read = resolve;
  });
  await page.route("**/notes/note01/document*", async (route) => {
    await held;
    if (saved === undefined) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, durable: { ...body.durable, state: snapshot(saved) } } });
  });
  return { ...(await openEarly(page, query)), read };
};
/** The point before a letter of a text, in the early view or in the editor. */
const pointAt = async (page: Page, before: string, after: string) => {
  const point = await page.waitForFunction(
    ([before, after]) => {
      const root = document.querySelector("#notebook-note-preview .notebook-note-preview__rows") ?? document.querySelector(".cm-content")!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(before! + after!);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at + before!.length);
        range.setEnd(node, at + before!.length + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 1, y: box.top + box.height / 2 };
      }
      return null;
    },
    [before, after],
  );
  return (await point.jsonValue())!;
};
const clickBefore = async (page: Page, before: string, after: string) => {
  const { x, y } = await pointAt(page, before, after);
  await page.mouse.click(x, y);
};
/** The line or cell with the caret: its whole text and the text before the caret. */
const atCaret = (page: Page) =>
  page.evaluate(() => {
    const { anchorNode, anchorOffset } = document.getSelection()!;
    const element = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
    const row = element?.closest(".k2b-ste-cell, .cm-line");
    if (!row || !anchorNode || !document.querySelector(".cm-content")!.contains(document.activeElement)) return null;
    const range = document.createRange();
    range.selectNodeContents(row);
    range.setEnd(anchorNode, anchorOffset);
    const plain = (text: string) => text.replaceAll("\u00a0", " ").replaceAll("\u200b", "");
    return { text: plain(row.textContent!), before: plain(range.toString()) };
  });
const editorLines = (page: Page) =>
  page
    .locator(".cm-content > .cm-line")
    .evaluateAll((lines) => lines.map((line) => line.textContent!.replaceAll("\u00a0", " ").replaceAll("\u200b", "")));

const PLACES = [
  ["a line of text", "Nachher ", "steht der Text unter der Tabelle."],
  ["a list", "Erster ", "Punkt"],
  ["a table cell", "Hochregal ", "zuerst prüfen und danach alle Tore im Erdgeschoss"],
] as const;
for (const [place, before, after] of PLACES)
  for (const moment of ["the early view", "an editor that takes no input yet"] as const)
    test(`the first click counts, and every letter typed from then on: ${place}, ${moment}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
      const errors = collectErrors(page);
      try {
        const { release, takeOver, read } = await openHeld(page, "parity&anew");
        if (moment !== "the early view") await takeOver();
        await clickBefore(page, before, after);
        const words = "Morgen wird es GANZ schön, ";
        const typed = (async () => {
          for (const letter of words) await page.keyboard.type(letter, { delay: 90 });
        })();
        await page.waitForTimeout(500);
        release();
        await page.waitForSelector(".cm-content");
        await page.waitForTimeout(300);
        read();
        await typed;
        await page.locator(WRITABLE).waitFor();
        await page.waitForFunction(() => document.querySelector(".cm-content")!.contains(document.activeElement));
        await page.keyboard.type("ja ");
        await settle(page);
        const caret = await atCaret(page);
        expect(caret?.before.endsWith(`${before}${words}ja `), JSON.stringify(caret)).toBe(true);
        expect(caret?.text.endsWith(`${before}${words}ja ${after}`), JSON.stringify(caret)).toBe(true);
        expect(await page.locator(FIELD).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

for (const [place, before, after] of PLACES)
  test(`a tap on a phone keeps the letters typed from then on: ${place}`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 1600 }, hasTouch: true });
    const page = await context.newPage();
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      const early = await pointAt(page, before, after);
      await page.touchscreen.tap(early.x, early.y);
      await page.locator(FIELD).waitFor({ state: "attached" });
      await page.keyboard.type("eins ");
      await takeOver();
      const late = await pointAt(page, before, after);
      await page.touchscreen.tap(late.x, late.y);
      await page.waitForTimeout(100);
      await page.keyboard.type("zwei ");
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      const caret = await atCaret(page);
      expect(caret?.before.endsWith(`${before}eins zwei `), JSON.stringify(caret)).toBe(true);
      expect(caret?.text.endsWith(`${before}eins zwei ${after}`), JSON.stringify(caret)).toBe(true);
    } finally {
      await context.close();
    }
  }, 30_000);

test("a task pressed and letters typed before the editor is ready are both there", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { preview, takeOver } = await openEarly(page, "parity");
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("immer ");
    await preview.locator('input[type="checkbox"]').first().click();
    await clickBefore(page, "Offene ", "Aufgabe");
    await page.keyboard.type("neue ");
    await takeOver();
    await page.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.checked === true, FINISHED);
    await page.locator(FIELD).waitFor({ state: "detached" });
    await settle(page);
    const lines = await editorLines(page);
    expect(lines).toContain("Nachher immer steht der Text unter der Tabelle.");
    expect(lines).toContain("Offene neue Aufgabe");
  } finally {
    await page.close();
  }
}, 30_000);

test("a click beside, below and between the words goes where the editor puts it", async () => {
  // Beside the end of a line, an empty line, below the last line.
  const places = async (page: Page) => {
    const text = await pointAt(page, "", "Unter dem Kasten");
    const last = await pointAt(page, "", "Ende der Notiz.");
    return [
      { x: text.x + 500, y: text.y },
      { x: text.x + 200, y: text.y + 26 },
      { x: last.x + 300, y: last.y + 120 },
    ];
  };
  const open = async (index: number, early: boolean) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1800 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      if (!early) {
        await takeOver();
        read();
        await page.locator(WRITABLE).waitFor();
        await settle(page);
      }
      const { x, y } = (await places(page))[index]!;
      await page.mouse.click(x, y);
      await page.keyboard.type("so");
      if (early) {
        await takeOver();
        read();
        await page.locator(WRITABLE).waitFor();
      }
      await settle(page);
      return { caret: await atCaret(page), lines: await editorLines(page) };
    } finally {
      await page.close();
    }
  };
  for (const index of [0, 1, 2]) {
    const finished = await open(index, false);
    expect(finished.caret?.before.endsWith("so")).toBe(true);
    expect(await open(index, true)).toEqual(finished);
  }
}, 60_000);

/** What a person types at a place, and the same in the finished editor, which says what is right. */
const typedEarlyAndLate = async (type: (page: Page) => Promise<void>, look: (page: Page) => Promise<unknown>) => {
  const open = async (early: boolean) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      const start = async () => {
        await takeOver();
        read();
        await page.locator(WRITABLE).waitFor();
        await settle(page);
      };
      if (!early) await start();
      await type(page);
      if (early) await start();
      await settle(page);
      return await look(page);
    } finally {
      await page.close();
    }
  };
  return { early: await open(true), late: await open(false) };
};
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};

test("Enter, Backspace and signs do in a list what they do in the editor, and Undo takes them back", async () => {
  const { early, late } = await typedEarlyAndLate(
    async (page) => {
      await clickBefore(page, "Erster ", "Punkt");
      await press(page, "Backspace", "Backspace", "End");
      await page.keyboard.type(" (neu) und [so");
      await press(page, "Enter");
      await page.keyboard.type("Zwei  ");
      await press(page, "Backspace", "Backspace", "Backspace", "Enter");
      await page.keyboard.type("Weg");
      // An empty entry gives up its sign, then its line. Escape and F keys write nothing.
      await press(page, "Enter", "Backspace", "Escape", "F9", "ArrowUp");
      await page.keyboard.type("!");
    },
    async (page) => ({ caret: await atCaret(page), lines: await editorLines(page) }),
  );
  expect(early).toEqual(late);
  expect(JSON.stringify(early)).toContain("ErstePunkt (neu) und [so");

  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await clickBefore(page, "Erster ", "Punkt");
    await page.keyboard.type("neuer ");
    await press(page, "Enter");
    await page.keyboard.type("Zwei");
    await takeOver();
    const before = await editorLines(page);
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    expect(await editorLines(page)).not.toEqual(before);
    for (let index = 0; index < 5; index++) await press(page, "ControlOrMeta+z");
    await settle(page);
    expect(await editorLines(page)).toEqual(before);
  } finally {
    await page.close();
  }
}, 60_000);

test("Enter in a table cell goes to the cell below, and after the last row into a new one", async () => {
  const { early, late } = await typedEarlyAndLate(
    async (page) => {
      // The finished editor puts the caret at the end of a cell, wherever the click was.
      const { x, y } = await pointAt(page, "Monta", "g");
      await page.mouse.click(x + 12, y);
      await press(page, "Backspace");
      await page.keyboard.type("|x ");
      await press(page, "Enter");
      await page.keyboard.type(" früh");
      await press(page, "Enter");
      await page.keyboard.type("Neu");
    },
    async (page) => ({ caret: await atCaret(page), cells: await page.locator(".cm-content .k2b-ste-cell").allTextContents() }),
  );
  expect(early).toEqual(late);
  expect(early).toMatchObject({ caret: { text: "Neu", before: "Neu" } });
}, 60_000);

test("nothing is kept in a note that the person may only read", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver } = await openEarly(page, "parity&readonly");
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("Unsinn");
    expect(await page.locator("textarea").count()).toBe(0);
    await takeOver();
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("Unsinn");
    await settle(page);
    expect(await page.locator(FIELD).count()).toBe(0);
    expect(await page.locator(".cm-content").textContent()).not.toContain("Unsinn");
    expect(await page.evaluate(() => document.activeElement!.closest(".cm-content") === null)).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

/**
 * What an input method does. Chromium takes the calls of a real one. WebKit offers no way to run one from outside, so
 * its field gets the same events in Safari's order.
 */
const inputMethod = async (page: Page) => {
  if (browser.browserType().name() === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    return {
      compose: (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }),
      commit: (text: string) => cdp.send("Input.insertText", { text }),
    };
  }
  let composed = "";
  const put = (text: string, end: boolean) => {
    const start = composed === "";
    const length = composed.length;
    composed = end ? "" : text;
    return page.evaluate(
      ({ text, start, length, end }) => {
        const field = document.activeElement;
        if (!(field instanceof HTMLTextAreaElement)) throw new Error("No field takes the composition");
        if (start) field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        field.setRangeText(text, field.selectionEnd - length, field.selectionEnd, "end");
        const inputType = end ? "insertFromComposition" : "insertCompositionText";
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, isComposing: true, data: text }));
        if (!end) return;
        field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
        // The key that ends a composition comes after it in Safari.
        field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", keyCode: 229 }));
      },
      { text, start, length, end },
    );
  };
  return { compose: (text: string) => put(text, false), commit: (text: string) => put(text, true) };
};

for (const [place, before, after] of PLACES)
  test(`a composition that begins in the early view goes on when the editor is ready: ${place}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity&anew");
      const { compose, commit } = await inputMethod(page);
      await clickBefore(page, before, after);
      await page.keyboard.type("a ");
      await compose("に");
      await takeOver();
      await compose("にほ");
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      // The text shows while it is composed, and the input method keeps its field.
      const seen = () => page.locator(".cm-content").evaluate((content) => (content as HTMLElement).innerText.replaceAll("\u00a0", " "));
      expect(await seen()).toContain(`${before}a にほ${after}`);
      await compose("にほんご");
      await settle(page);
      expect(await seen()).toContain(`${before}a にほんご${after}`);
      await commit("日本語");
      await page.locator(FIELD).waitFor({ state: "detached" });
      await page.keyboard.type("! ");
      await settle(page);
      const caret = await atCaret(page);
      expect(caret?.before.endsWith(`${before}a 日本語! `), JSON.stringify(caret)).toBe(true);
      expect(caret?.text.endsWith(`${before}a 日本語! ${after}`), JSON.stringify(caret)).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a dead key waits for its letter while the editor takes over", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("Caf");
    await page.evaluate(() =>
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Dead", code: "Equal" })),
    );
    await takeOver();
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    // The letters before it are there already, and the accent has not lost its field.
    expect((await editorLines(page)).some((line) => line.startsWith("Nachher Cafsteht"))).toBe(true);
    expect(await page.evaluate((field) => document.activeElement!.matches(field), FIELD)).toBe(true);
    await page.keyboard.insertText("é");
    await page.locator(FIELD).waitFor({ state: "detached" });
    await page.keyboard.type(" ");
    await settle(page);
    expect(await atCaret(page)).toEqual({ text: "Nachher Café steht der Text unter der Tabelle.", before: "Nachher Café " });
  } finally {
    await page.close();
  }
}, 30_000);

test("letters stay at the place that was clicked when they were typed", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await clickBefore(page, "Zweite Zeile", " im Zitat");
    await page.keyboard.type("n");
    await clickBefore(page, "Früh", "schicht");
    await page.keyboard.type("jahrs");
    await clickBefore(page, "Quel", "le: ");
    await page.keyboard.type("lenangabe | Quel");
    await takeOver();
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("immer ");
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    const text = await page.locator(".cm-content").evaluate((content) => (content as HTMLElement).innerText);
    expect(text).toContain("Zweite Zeilen im Zitat");
    expect(text).toContain("Frühjahrsschicht");
    expect(text).toContain("Quellenangabe | Quelle: ");
    expect(await atCaret(page)).toEqual({ text: "Nachher immer steht der Text unter der Tabelle.", before: "Nachher immer " });
  } finally {
    await page.close();
  }
}, 30_000);

for (const [change, saved, expected] of [
  [
    "text above and in the clicked line",
    parityMarkdown
      .replace("Vorher ein Absatz", "Ein neuer Absatz.\n\nNoch einer.\n\nVorher ein Absatz")
      .replace("Nachher steht", "Danach und nachher steht"),
    /^Danach und nachher steht immer der Text unter der Tabelle\.$/,
  ],
  ["the clicked line is gone", parityMarkdown.replace("Nachher steht der Text unter der Tabelle.\n\n", ""), /^immer $/],
] as const)
  test(`letters keep their place when another person changed the note since: ${change}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity", saved);
      await clickBefore(page, "Nachher steht ", "der Text");
      await page.keyboard.type("im");
      await takeOver();
      const entry = (await editorLines(page)).find((line) => line.includes("Erster Punkt"));
      await page.keyboard.type("mer ");
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      const lines = await editorLines(page);
      expect(lines.filter((line) => line.includes("immer"))).toEqual([expect.stringMatching(expected)]);
      expect((await atCaret(page))?.before.endsWith("immer ")).toBe(true);
      expect(entry).toContain("Erster Punkt");
      expect(lines).toContain(entry!);
    } finally {
      await page.close();
    }
  }, 30_000);

test("the editor leaves the focus in a field chosen since, and nothing typed there lands in the note", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    const { takeOver, read } = await openHeld(page, "parity");
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.id = "other";
      field.style.cssText = "position:fixed;top:0;left:0";
      document.body.append(field);
    });
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.type("immer ");
    await page.locator("#other").click();
    await page.keyboard.type("suche");
    await takeOver();
    read();
    await page.locator(WRITABLE).waitFor();
    await settle(page);
    await page.keyboard.type("n");
    expect(await page.locator("#other").inputValue()).toBe("suchen");
    const text = await page.locator(".cm-content").textContent();
    expect(text).toContain("Nachher immer steht");
    expect(text).not.toContain("suche");
  } finally {
    await page.close();
  }
}, 30_000);

test("Tab goes on from the clicked place, and shortcuts reach the page", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
  try {
    await openEarly(page, "parity");
    await page.evaluate(() => {
      document.addEventListener("keydown", (event) => {
        if (event.key === "k" && event.ctrlKey && !event.defaultPrevented) document.body.dataset.shortcut = "";
      });
    });
    await clickBefore(page, "Nachher ", "steht");
    await page.keyboard.press("Control+k");
    expect(await page.evaluate(() => document.body.dataset.shortcut)).toBe("");
    // Not to the tag above it, which is the first thing in the note that Tab reaches.
    await page.keyboard.press("Tab");
    const next = await page.evaluate(() => {
      const row = [...document.querySelectorAll("[data-line]")].find((line) => line.textContent!.startsWith("Nachher"))!;
      const { activeElement } = document;
      return !!activeElement?.closest("[data-line]") && row.compareDocumentPosition(activeElement) === Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(next).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`nothing moves with a click and typed letters, also far down the note: ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const { takeOver, read } = await openHeld(page, "long&parity");
      await clickBefore(page, "Zeile 5: Wir ", "sammeln");
      await page.keyboard.type("x");
      await page.locator(FIELD).waitFor({ state: "attached" });
      await page.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port) => {
        port.scrollTop = 1500;
      });
      await settle(page);
      const before = await rowsOnScreen(page);
      await takeOver();
      read();
      await page.locator(WRITABLE).waitFor();
      await settle(page);
      const after = await rowsOnScreen(page);
      expect(before.length).toBeGreaterThan(3);
      expect(differences(before, after)).toEqual([]);
      await page.locator(".cm-content").evaluate((content) => {
        content.closest(".k2b-scroll-area")!.scrollTop = 0;
      });
      await settle(page);
      expect((await editorLines(page))[4]).toStartWith("Zeile 5: Wir xsammeln");
    } finally {
      await page.close();
    }
  }, 30_000);

for (const leaves of [false, true])
  test(`the page asks before it opens another note while letters still wait: ${leaves ? "leave" : "stay"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, reducedMotion: "reduce" });
    try {
      let read = () => {};
      const held = new Promise<void>((resolve) => {
        read = resolve;
      });
      await page.route("**/notes/note01/document*", async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(`${server.url.origin}/app/notebooks/book01/notes/note01`);
      await page.locator(".cm-content").waitFor();
      await settle(page);
      await clickBefore(page, "Wir halten ", "die Ergebnisse");
      await page.keyboard.type("immer ");
      await page.getByRole("link", { name: "Agenda" }).click();
      const dialog = page.getByRole("dialog");
      // The letters get a moment to arrive first.
      await dialog.waitFor({ timeout: 15_000 });
      if (leaves) {
        await dialog.getByRole("button", { name: "Leave", exact: true }).click();
        await page.waitForURL("**/note02");
        await page.locator(WRITABLE).waitFor();
        read();
        await settle(page);
        expect(await page.locator(".cm-content").textContent()).toContain("Agenda");
        expect(await page.locator(".cm-content").textContent()).not.toContain("immer");
        expect(await page.locator(FIELD).count()).toBe(0);
      } else {
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(new URL(page.url()).pathname).toEndWith("/note01");
        read();
        await page.locator(".cm-line").filter({ hasText: "Wir halten immer die Ergebnisse" }).waitFor();
      }
    } finally {
      await page.close();
    }
  }, 45_000);

for (const early of [true, false])
  test(`the browser asks before it reloads a note while letters still wait: ${early ? "the early view" : "the editor"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1600 } });
    try {
      const { takeOver, read } = await openHeld(page, "parity");
      await clickBefore(page, "Nachher ", "steht");
      await page.keyboard.type("immer ");
      if (!early) await takeOver();
      const asked = page.waitForEvent("dialog");
      // Playwright's WebKit closes a tab without the question.
      await page.evaluate(() => {
        setTimeout(() => location.reload());
      });
      const dialog = await asked;
      expect(dialog.type()).toBe("beforeunload");
      await dialog.dismiss();
      if (early) await takeOver();
      read();
      await page.locator(".cm-line").filter({ hasText: "Nachher immer steht" }).waitFor();
    } finally {
      await page.close();
    }
  }, 30_000);
