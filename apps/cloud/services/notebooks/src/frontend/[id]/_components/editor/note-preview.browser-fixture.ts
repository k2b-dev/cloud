import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCodeLanguages, SPECIAL_CHAR_REGEX } from "@k2b/editor/markdown";
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";
import tailwind from "bun-plugin-tailwind";
import type { Page } from "playwright";
import { toJSON } from "seroval";
import type { ComponentProps } from "solid-js";
import { createComponent, renderToString } from "solid-js/web";
import * as Y from "yjs";
import { fontPreloadLinks } from "../../../../../../../../../scripts/fixtures/cloud-font-head";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { renderNotebookBook } from "../../../../lib/book-renderer";
import { notebooksYjs } from "../../../../lib/yjs";
import type NoteEditor from "./NoteEditor";
import "../detail/ssr-test-plugin";
import { noteHeadOf } from "../head/note-head.fixture";
import { earlyText } from "./early-text";
import { earlyViewOf } from "./early-view.fixture";
import { blocksOf, everyKind, IMAGE_SIZES, PICTURE } from "./every-kind.fixture";
import { editorText, NOTE_PREVIEW_ID } from "./note-preview";

const { default: NotePreview } = await import("./NotePreview");
const { headState, noteHeadHtml, withNoteHead } = await import("../head/note-head");
const { Canvas, Pane, Workspace } = await import("@k2b/ui/v2");

/**
 * WebKit paints no frame of a page with less than 200 characters or a picture while a script is still missing. Text whose
 * font is still loading does not count, also not when the font has arrived: a whole note in Onest can count for nothing.
 * So this text is in a font of the system. Nobody sees it, and it takes no room.
 */
const ENOUGH_TEXT = `<p aria-hidden="true" style="position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);font-family:serif">${"The names of the other notes. ".repeat(12)}</p>`;

/**
 * The place of a note on its real page: Cloud's app bar, the notebook's sidebar and, while they are open, the details
 * (NoteWorkspace.tsx, NoteDetails.tsx).
 */
const notePageHtml = (surface: string, details: boolean) => {
  const mark = "the-note-stands-here";
  const page = renderToString(() =>
    createComponent(Workspace, {
      sidebar: "Notes",
      detail: details ? 300 : undefined,
      get children() {
        return createComponent(Pane.Split, {
          get children() {
            return [
              createComponent(Pane, {
                label: "Note",
                get children() {
                  return createComponent(Canvas, { label: "Text", height: "fill", children: mark });
                },
              }),
              details && createComponent(Pane, { detail: true, phone: "sheet", label: "Details", width: { min: 300, default: 360 } }),
            ];
          },
        });
      },
    }),
  );
  return page.replace(mark, () => surface);
};

export const markdown = [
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
export const headingMarkdown = markdown.replace(
  "## Nächste Schritte",
  "## Nächste Schritte mit `code` **bold** und *italic*\n\n### `Code heading`\n\nSetext **heading**\n================",
);
export const snapshot = (text: string) => {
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
export const parityMarkdown = [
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
  "> [!Rezept] Pfannkuchen",
  "> Mehl mit Milch",
  ">",
  "> und drei Eier.",
  "",
  "Unter dem Kasten",
  "",
  "#eins #zwei",
  "",
  "Ende der Notiz.",
].join("\n");
/** The first words of every line and cell, and what stands behind a tag or a link. */
export const parityWords = [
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
  "Pfannkuchen",
  "Mehl mit",
  "und drei",
  "Unter dem",
  "Ende der",
];
// Everything a person can press in a note, on the first screen; the last heading is far below.
const pressMarkdown = [
  "# Drücken",
  "",
  ":::toc",
  "min-depth: 2",
  "max-depth: 2",
  ":::",
  "",
  "- [ ] Erste Aufgabe",
  "",
  "Ein Satz mit #lager darin.",
  "",
  "#eins #zwei",
  "",
  "Siehe [Agenda](note://note02) und [Plan](https://example.test/plan).",
  "",
  "| Ort | Zahl | Doppelt |",
  "| --- | --- | --- |",
  "| Halle #tor | 1 | =Zahl * 2 |",
  "| Rampe | 2 | |",
  "",
  "## Ein Abschnitt",
  "",
  "Dieser Text gehört dazu.",
  "",
  "## Lange Liste",
  "",
  ...Array.from({ length: 60 }, (_, index) => `Absatz ${index + 1} vor dem Ende.\n`),
  "## Ganz unten",
  "",
  ...Array.from({ length: 60 }, (_, index) => `Absatz ${index + 1} nach der Überschrift.\n`),
].join("\n");
/** The comments of `?press&comments`: one on "Ein Satz", which `comments=own` lets the reader change, and one whose passage was deleted. */
export const comments = { passage: "0b5a3f0e-6f0e-4d0b-9a53-5f1c1f1a0001", dot: "0b5a3f0e-6f0e-4d0b-9a53-5f1c1f1a0002" };
const commentsIn = (text: string, own: boolean): Annotation[] => {
  const nobody = { suggestion: null, suggestionState: null, suggestionStateBy: null, suggestionStateAt: null, suggestionStateVia: null };
  const comment = (id: string, from: number, to: number, body: string): Annotation => ({
    ...nobody,
    id,
    noteId: "note01",
    from,
    to,
    orphan: from === to,
    startRel: "",
    endRel: "",
    restoreRevision: "0",
    quote: text.slice(from, to) || "Etwas",
    prefix: "",
    suffix: "",
    body,
    state: "open",
    stateBy: null,
    stateAt: null,
    stateVia: null,
    author: { kind: "user", id: "0b5a3f0e-6f0e-4d0b-9a53-5f1c1f1a0009", name: "Lena Hartwig", avatarHash: null },
    via: null,
    createdAt: "2026-10-16T17:00:00.000Z",
    editedAt: null,
    canEdit: own,
    canDelete: false,
    replies: [],
    repliesNextCursor: null,
    headingPath: [],
    acceptedOperationId: null,
  });
  const [passage, dot] = [text.indexOf("Ein Satz"), text.indexOf("Dieser Text")];
  return [comment(comments.passage, passage, passage + 8, "Zur Stelle"), comment(comments.dot, dot, dot, "Zum Punkt")];
};
// Every character that the editor shows as a sign, each in a line of its own, and what looks like one but is none.
export const signs = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).filter(
  (character) => character !== "\n" && character !== "\r" && character.search(SPECIAL_CHAR_REGEX) === 0,
);
const signsMarkdown = [
  "# Zeichen",
  "",
  ...signs.map((sign) => `Vor${sign}nach`),
  "Zwei\u00ad\u200bhintereinander und **fett\u00adgesetzt**",
  "Ein\tTabulator und ein 👩‍👩‍👧 Emoji",
  "שלום עולם und مرحبا",
  "- Punkt mit\u200bZeichen",
  "",
  "Am Ende.",
].join("\n");
export const notes = {
  press: { text: pressMarkdown, snapshot: snapshot(pressMarkdown) },
  signs: { text: signsMarkdown, snapshot: snapshot(signsMarkdown) },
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
/** What stands under the title of the note, as the server reads it and draws it. */
const headDataOf = (text: string, noteId = "note01") =>
  noteHeadOf(text, {
    noteId,
    noteAuthors: { createdBy: null, lastEditedBy: { kind: "user", id: "user01", displayName: "Lena Hartwig", avatarHash: null } },
    updatedAt: "2026-10-16T17:26:00.000Z",
  });
const headOf = (text: string) =>
  noteHeadHtml(headState(headDataOf(text)), { now: "2026-10-16T17:30:00.000Z", timeZone: "Europe/Berlin", locale: "en" });
/** The note that the server names for every tag. */
const taggedNote = (tag: string) => ({
  id: "note02",
  title: `Note about ${tag}`,
  parentId: null,
  position: 0,
  icon: null,
  lockedAt: null,
  hasChildren: false,
  updatedAt: "2026-10-01T00:00:00.000Z",
  tags: [tag],
});
/** What the server hands out next. Tests change it. */
export const serverState = {
  /** The note of the page served last; its collaboration socket starts from that note's saved state, as Cloud's does. */
  snapshot: notes.markdown.snapshot,
  openedId: "note01",
  /** The saved text of the page served last. */
  openedText: markdown,
  /** The text of the note that `given` opens. */
  given: "",
  /** The server cannot open another note for now. */
  routeStateDown: false,
  /** The other note of the notebook. */
  agendaMarkdown: "# Agenda\n\n",
  /** More notes of the notebook, by id; the navigation links to each. */
  others: {} as Record<string, string>,
  /** The answer with another note waits for this. */
  routeStateHeld: null as Promise<void> | null,
  /** Another person changes the open note, whose editor has connected. */
  someoneEdits: (_change: (text: Y.Text) => void) => {},
  /** Sends what stands behind the note in the page's HTML; with `late` the server holds it back until then. */
  sendRest: () => {},
};
let origin = "";

/** The real editor behind the page of a note, with made-up notes. The browser tests of the note's first view share it. */
export const startNoteServer = async () => {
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
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/editor.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(url.pathname))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(1))));
      if (url.pathname === "/api/notebooks/ws" && server.upgrade(request, { data: undefined })) return;
      const documentOf = /^\/api\/notebooks\/book01\/notes\/(\w+)\/document$/.exec(url.pathname)?.[1];
      if (documentOf) {
        const other = serverState.others[documentOf];
        return Response.json({
          generation: "0",
          mode: "current",
          historyIncomplete: false,
          locked: false,
          durable: { state: other === undefined ? serverState.snapshot : snapshot(other), cursor: null },
        });
      }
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
        const draft = typeof body === "object" && body && "markdown" in body && typeof body.markdown === "string" ? body.markdown : null;
        // A Windows line end counts as one, as in `loadBookBlockPreview`.
        return Response.json(blocksOf((draft ?? serverState.openedText).replace(/\r\n?/g, "\n"), draft === null ? "readonly" : "write"));
      }
      // A page of another note, as after a reload there. The address does not say how to draw it.
      const noteId = /^\/app\/notebooks\/book01\/notes\/(\w+)$/.exec(url.pathname)?.[1] ?? "note01";
      const otherNote = serverState.others[noteId];
      if (otherNote !== undefined) for (const name of ["head", "kinds", "anew"]) url.searchParams.set(name, "");
      const given = url.searchParams.has("given") ? serverState.given : otherNote;
      const { text: note, snapshot: served } =
        given !== undefined
          ? { text: given, snapshot: snapshot(given) }
          : notes[
              (
                [
                  "short",
                  "many",
                  "long",
                  "headings",
                  "chart",
                  "bars5",
                  "bars15",
                  "bars30",
                  "print",
                  "parity",
                  "kinds",
                  "press",
                  "signs",
                ] as const
              ).find((name) => url.searchParams.has(name)) ?? "markdown"
            ];
      // Only the page itself names the note; other requests, such as the icon, fall through to the default one.
      const inShell = otherNote !== undefined || url.pathname === "/app/notebooks/book01/notes/note01";
      if (url.pathname === "/" || inShell) {
        serverState.snapshot = served;
        serverState.openedId = noteId;
        serverState.openedText = note;
      }
      const mode = url.searchParams.get("mode") === "source" ? "source" : "rich";
      const readOnly = url.searchParams.has("readonly");
      const historyIncomplete = url.searchParams.has("historyIncomplete");
      // The note's page around it: its title's type and what stands under it (note.port.css, note-head.port.css).
      const wholePage = url.searchParams.has("page");
      const notePage = wholePage || url.searchParams.has("head");
      const headHtml = notePage ? headOf(note) : null;
      const details = url.searchParams.has("details");
      // The server drew the note's blocks in time, or left them to the editor.
      const text = editorText(note, readOnly);
      const blocks = url.searchParams.has("late") ? null : blocksOf(text, readOnly ? "readonly" : "write");
      // The page brings the blocks of the first view only (`loadEarlyBlocks`).
      const lastLine = earlyText(text).split("\n").length;
      if (blocks) blocks.blocks = blocks.blocks.filter(({ line }) => line <= lastLine);
      const complete = blocks !== null && extractNotebookDirectiveRanges(text).every(({ line }) => line <= lastLine);
      const early = { blocks, complete, imageSizes: IMAGE_SIZES };
      const annotations = {
        text: note,
        contentHash: "fixture-hash",
        cursor: null,
        restoreRevision: "0",
        items: url.searchParams.has("comments") ? commentsIn(note, url.searchParams.get("comments") === "own") : [],
        nextCursor: null,
      };
      if (url.pathname.endsWith("/annotations")) return Response.json(annotations);
      // What the menu of a tag asks for: the notes with this tag.
      if (url.pathname.endsWith("/tree/list"))
        return Response.json({ items: [taggedNote(url.searchParams.get("tag") ?? "")], total: 1, offset: 0 });
      const props = {
        early,
        noteId,
        noteTitle: "Wochenplan",
        notebookId: "book01",
        notebookName: "Team",
        noteLockedAt: null,
        historyIncomplete,
        appUrl: url.origin,
        userId: "writer",
        displayName: "Writer",
        initialContent: note,
        initialRichMode: mode,
        readOnly,
        canWrite: !readOnly,
        initialAnnotations: annotations,
        initialHref: `/app/notebooks/book01/notes/${noteId}`,
        initialDetail: {
          noteId,
          noteTitle: "Wochenplan",
          contentMd: note,
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T00:00:00.000Z",
          lockedAt: null,
          historyIncomplete,
          isLocked: false,
          tags: [],
          head: headDataOf(note, noteId),
          namedBlocks: [],
        },
      } satisfies ComponentProps<typeof NoteEditor>;
      if (url.pathname === "/api/notebooks/book01/route-state") {
        if (serverState.routeStateDown) return new Response(null, { status: 503 });
        if (serverState.routeStateHeld) server.timeout(request, 0);
        await serverState.routeStateHeld;
        const id = /\/notes\/(\w+)/.exec(url.searchParams.get("href") ?? "")?.[1] ?? "note02";
        const href = `/app/notebooks/book01/notes/${id}`;
        const contentMd = id === "note01" ? markdown : (serverState.others[id] ?? serverState.agendaMarkdown);
        const title = id === "note01" ? props.noteTitle : (/^# (.*)/.exec(contentMd)?.[1] ?? "");
        const note = { id, title, contentMd, lockedAt: null, historyIncomplete: false };
        serverState.snapshot = snapshot(note.contentMd);
        serverState.openedId = note.id;
        const detail = { ...props.initialDetail, noteId: note.id, noteTitle: note.title, contentMd, head: headDataOf(contentMd, id) };
        // The blocks as `readEarlyBlocks` brings them: of the first screen, or of the whole note.
        const drawn = blocksOf(contentMd);
        const drawnTo = url.searchParams.get("draw") !== "top" ? Number.POSITIVE_INFINITY : earlyText(contentMd).split("\n").length;
        const firstView = {
          early: url.searchParams.has("draw")
            ? {
                blocks: { ...drawn, blocks: drawn.blocks.filter(({ line }) => line <= drawnTo) },
                complete: extractNotebookDirectiveRanges(contentMd).every(({ line }) => line <= drawnTo),
                imageSizes: IMAGE_SIZES,
              }
            : null,
          annotations: { contentHash: "fixture-hash", cursor: null, restoreRevision: "0", items: [], nextCursor: null },
        };
        return Response.json({ kind: "ok", state: { href, note, detail, firstView } });
      }
      // With Cloud's fonts and page, as Book has them.
      const parity =
        wholePage || url.searchParams.has("parity") || url.searchParams.has("kinds") || url.searchParams.get("comments") === "own";
      if (url.searchParams.has("book")) {
        // Book's own markup (BookReader.tsx), as the server sends it, in the same place of the page.
        const { html } = renderNotebookBook({ markdown: note, notebookId: "book01", noteId: "note01", locale: "en" });
        return new Response(
          `<!doctype html><html lang="en"${url.searchParams.has("dark") ? ' class="dark"' : ""}><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${fonts}<style>${css}${v2}</style>
        <style>#layout{display:flex;height:100dvh}#navigation{width:288px;flex:none}#main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}@media(max-width:600px){#navigation{display:none}}</style>
        </head><body class="k2b-ui" style="margin:0"><div id="layout" class="k2-ui"><nav id="navigation"></nav><main id="main" style="container:k2b-app-area / inline-size">
        <div class="notebook-document-surface notebook-book-document nb-book"><div class="notebook-book-main"><div class="nb-book-col"><article id="notebook-book-content" class="notebook-book-content">${withNoteHead(html, headHtml, noteHeadOf(note).titled)}</article></div></div></div>
        </main></div></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      await loadCodeLanguages(note);
      const view = earlyViewOf(note, {
        mode,
        head: headHtml,
        editable: !readOnly,
        blocks: blocks ?? undefined,
        annotations,
        imageSize: (address) => (address === PICTURE ? IMAGE_SIZES[PICTURE] : undefined),
      });
      const previewProps = {
        noteId,
        view,
        blocks: blocks?.blocks,
        mode,
        readOnly,
        historyIncomplete,
        noteHead: headHtml,
      } satisfies ComponentProps<typeof NotePreview>;
      const serialize = (value: object) => JSON.stringify(toJSON(value)).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
      const rows = renderToString(() => createComponent(NotePreview, previewProps));
      // The page's code draws the early view anew before the editor comes, as NoteWorkspace does.
      const preview = url.searchParams.has("anew")
        ? `<solid-island data-id="note-preview"><!--ssr-props:${serialize(previewProps)}-->${rows}</solid-island>`
        : rows;
      // The fonts come before the first frame, as on Cloud's own pages. WebKit paints nothing while they are missing and the
      // editor's code is held, so a person could not press anything.
      const pageFonts = parity ? `${fontPreloadLinks(preview).replaceAll("/public/fonts/", "/fonts/")}${fonts}` : "";
      const surface = `<div class="notebook-document-surface${notePage ? " nb-note" : ""} flex flex-1 min-w-0 min-h-0 flex-col"${wholePage ? " data-comments" : ""}${details ? " data-detail-open" : ""}><solid-client data-id="note-editor"><!--ssr-props:${serialize({ ...props, headHtml })}--></solid-client>${preview}</div>`;
      if (wholePage) {
        const html = `<!doctype html><html lang="en"><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${pageFonts}<style>${css}${v2}</style>
        <style>solid-client,solid-island{display:contents}#layout{display:flex;gap:8px;box-sizing:border-box;height:100dvh;padding:8px}#bar{width:48px;flex:none}#main{display:flex;flex:1;min-width:0;min-height:0}@media(max-width:600px){#layout{padding:0}#bar{display:none}}</style>
        </head><body class="k2b-ui" style="margin:0">${ENOUGH_TEXT}<div id="layout" class="k2-ui"><nav id="bar"></nav><main id="main" style="container:k2b-app-area / inline-size">${notePageHtml(surface, details)}</main></div><script type="module" src="/editor.js"></script></body></html>`;
        const headers = { "content-type": "text/html; charset=utf-8" };
        if (!url.searchParams.has("late")) return new Response(html, { headers });
        // the server would end a response that sends nothing for ten seconds
        server.timeout(request, 0);
        const end = html.indexOf(surface) + surface.length;
        const encoder = new TextEncoder();
        const parts = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(html.slice(0, end)));
            serverState.sendRest = () => {
              controller.enqueue(encoder.encode(html.slice(end)));
              controller.close();
            };
          },
        });
        return new Response(parts, { headers });
      }
      return new Response(
        `<!doctype html><html lang="en"${url.searchParams.has("dark") ? ' class="dark"' : ""}><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${pageFonts}<style>${css}${parity ? v2 : ""}</style>
        <style>solid-client,solid-island{display:contents}#layout{display:flex;height:100dvh}#navigation{width:288px;flex:none}#main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}@media(max-width:600px){#navigation{display:none}}</style>
        </head><body class="k2b-ui" style="margin:0">${ENOUGH_TEXT}<div id="layout"${parity ? ' class="k2-ui"' : ""}${inShell ? ' data-nav-shell="notebooks" data-nav-scope="/app/notebooks" data-nav-transition="none"' : ""}><nav id="navigation"><a href="/app/notebooks/book01/notes/note02">Agenda</a>${Object.keys(
          serverState.others,
        )
          .map((id) => `<a href="/app/notebooks/book01/notes/${id}">${id}</a>`)
          .join("")}</nav><main id="main" data-nav-root${notePage ? ' style="container:k2b-app-area / inline-size"' : ""}>
        ${surface}
        </main></div><script type="module" src="/editor.js"></script></body></html>`,
        {
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    },
    websocket: {
      open(socket) {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, Buffer.from(serverState.snapshot, "base64"));
        const push = (payload: string) =>
          socket.send(
            JSON.stringify({
              type: notebooksYjs.wsType.syncPush,
              payload: {
                noteId: serverState.openedId,
                historyIncomplete: false,
                updates: [{ cursor: null, payload, originPeerId: null, restoreRevision: "0" }],
              },
            }),
          );
        serverState.someoneEdits = (change) => {
          const before = Y.encodeStateVector(doc);
          change(doc.getText("codemirror"));
          push(Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64"));
        };
        // The first edit connects; the server sends the note's state before it is ready, as the real one does.
        push(serverState.snapshot);
        socket.send(
          JSON.stringify({
            type: notebooksYjs.wsType.replayReady,
            payload: { noteId: serverState.openedId, cursor: null, restoreRevision: "0" },
          }),
        );
      },
      message() {},
    },
  });
  origin = server.url.href;
  return server;
};

// Shorter than the time of any test, so that the failure names what was missing.
const SETTLE_LIMIT_MS = 10_000;
// WebKit resolves `document.fonts.ready` only once the document has loaded, which
// the held editor script prevents; the font set's status does not wait for it.
export const settle = (page: Page) =>
  page.evaluate(async (limit) => {
    let drawn = 0;
    const frame = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          drawn++;
          resolve();
        }),
      );
    let over = false;
    const settled = (async () => {
      while (!over && document.fonts.status !== "loaded") await frame();
      for (let index = 0; !over && index < 5; index++) await frame();
    })();
    let timer = 0;
    const late = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        over = true;
        // WebKit can keep the set loading without a face that says so: then every face that is not there is named.
        const absent = [...document.fonts].filter((font) => font.status !== "loaded");
        const busy = absent.filter((font) => font.status !== "unloaded");
        const missing = (busy.length ? busy : absent).map((font) => `${font.family} ${font.style} ${font.weight} (${font.status})`);
        const fonts =
          document.fonts.status === "loaded" ? "the fonts are loaded" : `fonts still loading: ${missing.join(", ") || "none named"}`;
        const frames = drawn ? `${drawn} frames drawn` : "the page draws no frames";
        reject(new Error(`The page did not settle within ${limit} ms: ${fonts}; ${frames}; it is ${document.visibilityState}`));
      }, limit);
    });
    try {
      await Promise.race([settled, late]);
    } finally {
      clearTimeout(timer);
    }
  }, SETTLE_LIMIT_MS);
export const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
};

type Seen = { line: number; block: boolean; top: number; left: number; width: number; height: number; glyphs: string[] };
/**
 * What only the browser draws, in the room kept for it: the menus of a table's rows and columns, which show on hover, the
 * buttons in a chart's title row, and the diagram in its frame. The rows around them are measured all the same.
 */
const LATER = ".k2b-ste-grip, .notebook-book-chart__actions, .cm-mermaid-widget > *";
/** Every row on the screen, with the place of each piece of text, sign, image and drawing in it. */
export const rowsOnScreen = (page: Page): Promise<Seen[]> =>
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
      // Markdown's line numbers stand between the rows here and beside them in the editor.
      if (row.matches(".notebook-note-preview__number")) continue;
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

/** The numbers beside the lines of Markdown, each with its place. */
export const numbersOnScreen = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement, .notebook-note-preview__number:not(.notebook-note-preview__spacer)")]
      // the line under the title has no number; its cell in the early view's grid is empty
      .filter((number) => number.textContent && getComputedStyle(number).visibility === "visible")
      .map((number) => {
        const range = document.createRange();
        range.selectNodeContents(number);
        const box = range.getBoundingClientRect();
        return { number: number.textContent, left: box.left, top: box.top };
      })
      .filter(({ top }) => top < innerHeight),
  );

/** Holds the editor's code, so that a test looks at the early view as long as it likes. */
export const openEarly = async (page: Page, query: string, path = "") => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/editor.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${origin}${path}?${query}`, { waitUntil: "commit" });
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
export const differences = (before: Seen[], after: Seen[]) => {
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
