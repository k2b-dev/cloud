import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LocaleProvider } from "@k2b/ui";
import { WorkspaceLayout } from "@k2b/ui/v2";
import tailwind from "bun-plugin-tailwind";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import * as Y from "yjs";
import { fontPreloadLinks } from "../../../../../../../../../scripts/fixtures/cloud-font-head";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { renderNotebookBook } from "../../../../lib/book-renderer";
import { notebooksYjs } from "../../../../lib/yjs";
import type { Backlink } from "../../../../service/links";
import type { NoteHeadData } from "../../../../service/note-head";
import { notesContext, sampleNotes } from "../../notes/notes-list.fixture";
import { earlyViewOf } from "../editor/early-view.fixture";
import type { NoteView } from "../NoteWorkspace";
import "../detail/ssr-test-plugin";
import { headState, noteHeadHtml } from "./note-head";
import { noteHeadOf } from "./note-head.fixture";

const { default: NotePageView } = await import("./NotePage.browser-fixture");
const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;

export const NOW = "2026-11-20T12:00:00.000Z";
export type NotePage = {
  text: string;
  head?: Partial<NoteHeadData>;
  /** A person who may only read, or a writer who only looks at the note. */
  as?: "reader" | "viewer";
  locale?: "en" | "de";
  mode?: "rich" | "source";
  annotations?: Annotation[];
  /** The notes this person can open, for links written into the text. */
  notes?: Backlink[];
  /** The files of the notebook; without them, those of `head`. */
  files?: NoteHeadData["attachments"];
};

/**
 * The page of one note as Cloud serves it, with everybody who has it open: the server renders the page, its island
 * mounts over it, and what one page writes reaches the others and the next load.
 */
export const startNotePage = async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "note-page.browser-harness.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    plugins: [
      {
        name: "solid-note-page-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the note's page.");
  const bundle = await build.outputs[0]!.text();
  const sheet = async (entry: string) => {
    const output = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
    if (!output.success) throw new AggregateError(output.logs, `Could not compile ${entry}.`);
    return output.outputs[0]!.text();
  };
  // the shipped page-head order and cascade: Cloud, the app, then v2
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await sheet(resolve(import.meta.dir, "../../../../styles/app.css")),
    await sheet(resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css")),
    await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text(),
    "solid-client,solid-island{display:contents}",
  ].join("\n");

  let served: NotePage = { text: "" };
  let doc = new Y.Doc();
  const calls: string[] = [];
  const open = new Set<Bun.ServerWebSocket<{ peer: string }>>();
  const state = () => Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  const text = () => doc.getText("codemirror").toString();
  const push = (payload: string, originPeerId: string | null) =>
    JSON.stringify({
      type: notebooksYjs.wsType.syncPush,
      payload: {
        noteId: "note01",
        restoreRevision: "0",
        historyIncomplete: false,
        updates: [{ cursor: null, payload, originPeerId, restoreRevision: "0" }],
      },
    });
  /** Someone else writes into the note. */
  const write = (change: (content: Y.Text) => void) => {
    const before = Y.encodeStateVector(doc);
    doc.transact(() => change(doc.getText("codemirror")));
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64");
    for (const socket of open) socket.send(push(update, null));
  };

  const markup = () => {
    const { as, locale = "en", mode = "rich", annotations = [] } = served;
    const content = text();
    const readOnly = as !== undefined;
    const canWrite = as !== "reader";
    const ctx = { ...notesContext(sampleNotes(), canWrite ? "write" : "read"), selectedNoteId: "note01" };
    ctx.notebook = { ...ctx.notebook, id: "book01" };
    const head = noteHeadOf(content, served.head);
    const note: NoteView = {
      text: content,
      early: earlyViewOf(content, {
        locale,
        mode,
        editable: !readOnly,
        head: noteHeadHtml(headState(head), { now: NOW, timeZone: ctx.dateConfig.timeZone ?? "UTC", locale }),
      }),
      head,
      now: NOW,
      look: { icon: null, cover: null },
      images: [],
      details: null,
      editor: {
        noteId: "note01",
        noteTitle: "Plan",
        notebookId: "book01",
        notebookName: ctx.notebook.name,
        noteLockedAt: null,
        historyIncomplete: false,
        // the page's own address
        appUrl: "",
        userId: "me",
        displayName: "Mira Solberg",
        initialRichMode: mode,
        readOnly,
        canWrite,
        initialAnnotations: { contentHash: "hash", cursor: null, restoreRevision: "0", items: annotations, nextCursor: null },
        initialHref: "/app/notebooks/book01/notes/note01",
        initialDetail: {
          noteId: "note01",
          noteTitle: "Plan",
          createdAt: head.createdAt,
          updatedAt: head.updatedAt,
          lockedAt: null,
          historyIncomplete: false,
          isLocked: false,
          tags: [],
          namedBlocks: [],
        },
      },
    };
    const page = renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(WorkspaceLayout, {
            get children() {
              return createComponent(NotePageView, {
                ctx,
                mode: readOnly ? "read" : "edit",
                canEdit: canWrite,
                emptyText: "",
                note,
              });
            },
          });
        },
      }),
    );
    return (
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      // as the real page: WebKit paints nothing while the fonts are missing and the page's code is held back
      `${fontPreloadLinks(page).replaceAll("/public/fonts/", "/fonts/")}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head>` +
      `<body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex;container:k2b-app-area / inline-size">${page}</div>` +
      `<script type="module" src="/harness.js"></script></body></html>`
    );
  };

  const server = Bun.serve<{ peer: string }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js") return new Response(bundle, { headers: { "content-type": "text/javascript; charset=utf-8" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(url.pathname))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(1))));
      if (url.pathname === "/api/notebooks/ws" && server.upgrade(request, { data: { peer: crypto.randomUUID() } })) return;
      if (url.pathname.startsWith("/api/")) calls.push(`${request.method} ${url.pathname}${url.search}`);
      if (url.pathname === "/api/notebooks/book01/notes/note01/document")
        return Response.json({
          generation: "0",
          mode: "current",
          historyIncomplete: false,
          locked: false,
          durable: { state: state(), cursor: null },
        });
      if (url.pathname.endsWith("/annotations"))
        return Response.json({
          text: text(),
          contentHash: "hash",
          cursor: null,
          restoreRevision: "0",
          items: served.annotations ?? [],
          nextCursor: null,
        });
      if (url.pathname.endsWith("/block-preview")) {
        const { markdown = text() }: { markdown?: string } = await request.json();
        const { blocks, headings } = renderNotebookBook({
          markdown,
          notebookId: "book01",
          noteId: "note01",
          locale: served.locale ?? "en",
        });
        return Response.json({ markdown, blocks, diagnostics: [], headings });
      }
      if (url.pathname === "/api/notebooks/book01/notes/note01/links") {
        const asked = url.searchParams.get("ids")!.split(",");
        return Response.json((served.notes ?? []).filter((note) => asked.includes(note.noteId)));
      }
      if (url.pathname === "/api/notebooks/book01/attachments") return Response.json(served.files ?? served.head?.attachments ?? []);
      if (url.pathname.endsWith("/versions")) {
        const versions = served.head?.versions ?? { items: [], total: 0 };
        return Response.json({ data: versions.items, pagination: { page: 1, per_page: 3, total: versions.total, has_next: false } });
      }
      if (/\/attachments\/\w+\/content$/.test(url.pathname))
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="teal"/></svg>',
          {
            headers: { "content-type": "image/svg+xml" },
          },
        );
      if (url.pathname.startsWith("/api/")) return Response.json({ message: "Not found" }, { status: 404 });
      if (url.pathname !== "/app/notebooks/book01/notes/note01") return new Response("Not found", { status: 404 });
      return new Response(markup(), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
    websocket: {
      open: (socket) => void open.add(socket),
      close: (socket) => void open.delete(socket),
      message(socket, raw) {
        const message = JSON.parse(String(raw));
        if (message.type === notebooksYjs.wsType.replayRequest) {
          socket.send(push(state(), null));
          socket.send(
            JSON.stringify({
              type: notebooksYjs.wsType.replayReady,
              payload: { noteId: "note01", cursor: null, restoreRevision: "0", peerId: socket.data.peer },
            }),
          );
        } else if (message.type === notebooksYjs.wsType.syncPublish) {
          Y.applyUpdate(doc, Buffer.from(message.payload.payload, "base64"));
          for (const other of open) other.send(push(message.payload.payload, socket.data.peer));
        }
      },
    },
  });

  return {
    /** The next page load shows this note; returns its address. */
    serve: (page: NotePage): string => {
      served = page;
      doc = new Y.Doc();
      doc.getText("codemirror").insert(0, page.text);
      calls.length = 0;
      return `http://127.0.0.1:${server.port}/app/notebooks/book01/notes/note01`;
    },
    /** The note's text as the server has it. */
    text,
    write,
    calls,
    stop: () => server.stop(true),
  };
};
