import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDataScalar } from "@k2b/editor/markdown/lib/data-scalar";
import { writtenValue } from "@k2b/editor/markdown/lib/property-block";
import { LocaleProvider } from "@k2b/ui";
import { WorkspaceLayout } from "@k2b/ui/v2";
import tailwind from "bun-plugin-tailwind";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import * as Y from "yjs";
import { fontPreloadLinks } from "../../../../../../../../../scripts/fixtures/cloud-font-head";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { renderNotebookBook } from "../../../../lib/book-renderer";
import { type DatabasePage, type DatabaseRow, databaseBlocks } from "../../../../lib/database-block";
import { DATABASE_FIRST_ROWS } from "../../../../lib/database-html";
import { type NoteProperty, propertyKey } from "../../../../lib/note-properties";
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
/** The page's clock starts at the pinned time and runs; its timers and animation frames stay the browser's own. */
export const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

export type NotePage = {
  text: string;
  head?: Partial<NoteHeadData>;
  /** A person who may only read, or a writer who only looks at the note. */
  as?: "reader" | "viewer";
  /** Since when the note is locked; it is then only shown. */
  lockedAt?: string;
  locale?: "en" | "de";
  mode?: "rich" | "source";
  /** The person can dictate, so the bar has a microphone. */
  dictation?: boolean;
  annotations?: Annotation[];
  /** The notes this person can open, for links written into the text. */
  notes?: Backlink[];
  /** The files of the notebook; without them, those of `head`. */
  files?: NoteHeadData["attachments"];
  /** The properties of the notebook; those of the note that the page opens with count. */
  properties?: NoteProperty[];
  /** The notes below the one that the page opens with, as its database has them. */
  rows?: DatabaseRow[];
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

  /** The notes of the notebook by id; `note01` is the one that the page opens with. */
  let notes: Record<string, NotePage> = {};
  let docs = new Map<string, Y.Doc>();
  /** The answer with the next note waits for this. */
  let held: Promise<void> | null = null;
  /** The notes' connection: while it is down, every try to connect is refused. */
  let connected = true;
  /** The server answers what a page writes with this error, as after the end of a session. */
  let refusal: string | null = null;
  const calls: string[] = [];
  let properties: NoteProperty[] = [];
  /** How many notes the server counts for a question about a property. */
  let usage = { notes: 0, unfit: 0 };
  let rows: DatabaseRow[] = [];
  /** What the next changes of a row are answered with in place of the change. */
  let rowRefusal: { status: number; message: string } | undefined;
  /** The answers about rows wait for this. */
  let rowsHeld: Promise<void> | null = null;
  const databaseOf = (offset: number, limit: number): DatabasePage => ({
    title: titleOf("note01"),
    properties,
    rows: rows.slice(offset, offset + limit),
    total: rows.length,
    offset,
  });
  /** The rows of the open note, as the server keeps them. */
  const answerRows = async (request: Request, url: URL): Promise<Response> => {
    await rowsHeld;
    if (request.method === "GET")
      return Response.json(databaseOf(Number(url.searchParams.get("offset")), Number(url.searchParams.get("limit"))));
    if (rowRefusal) return Response.json({ message: rowRefusal.message }, { status: rowRefusal.status });
    if (request.method === "POST") {
      const row: DatabaseRow = {
        id: `new${String(rows.length).padStart(3, "0")}`,
        title: "Untitled note",
        icon: null,
        locked: false,
        values: [],
      };
      rows = [...rows, row];
      return Response.json({ row, hash: `hash-${row.id}` });
    }
    const id = /\/rows\/(\w+)/.exec(url.pathname)?.[1];
    const row = rows.find((other) => other.id === id);
    if (!row) return Response.json({ message: "This note does not exist." }, { status: 404 });
    if (request.method === "DELETE") {
      rows = rows.filter((other) => other !== row);
      return Response.json({ id });
    }
    const change: { property: string; written: string; ifWritten?: string } | { title: string; ifTitle?: string } = await request.json();
    const conflict = Response.json({ message: "Somebody has changed it since." }, { status: 409 });
    let next: DatabaseRow;
    if ("title" in change) {
      if (change.ifTitle !== undefined && change.ifTitle !== row.title) return conflict;
      next = { ...row, title: change.title };
    } else {
      const { property, written, ifWritten } = change;
      const stands = row.values.find((value) => value.key === property)?.value;
      if (ifWritten !== undefined && ifWritten !== (stands === undefined ? "" : writtenValue(stands))) return conflict;
      const others = row.values.filter((value) => value.key !== property);
      next = { ...row, values: written ? [...others, { key: property, value: parseDataScalar(written) ?? written }] : others };
    }
    rows = rows.map((other) => (other === row ? next : other));
    return Response.json(next);
  };
  const open = new Set<Bun.ServerWebSocket<{ peer: string }>>();
  const state = (noteId: string) => Buffer.from(Y.encodeStateAsUpdate(docs.get(noteId)!)).toString("base64");
  const text = (noteId = "note01") => docs.get(noteId)!.getText("codemirror").toString();
  const titleOf = (noteId: string) => /^# (.*)/.exec(text(noteId))?.[1] ?? "";
  const push = (noteId: string, payload: string, originPeerId: string | null) =>
    JSON.stringify({
      type: notebooksYjs.wsType.syncPush,
      payload: {
        noteId,
        restoreRevision: "0",
        historyIncomplete: false,
        updates: [{ cursor: null, payload, originPeerId, restoreRevision: "0" }],
      },
    });
  /** Someone else writes into the note. */
  const write = (change: (content: Y.Text) => void) => {
    const doc = docs.get("note01")!;
    const before = Y.encodeStateVector(doc);
    doc.transact(() => change(doc.getText("codemirror")));
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64");
    for (const socket of open) socket.send(push("note01", update, null));
  };

  const detailOf = (noteId: string) => {
    const { createdAt, updatedAt } = noteHeadOf(text(noteId), notes[noteId]!.head);
    return {
      noteId,
      noteTitle: titleOf(noteId),
      createdAt,
      updatedAt,
      lockedAt: notes[noteId]!.lockedAt ?? null,
      historyIncomplete: false,
      isLocked: notes[noteId]!.lockedAt !== undefined,
    };
  };
  const annotationsOf = (noteId: string) => ({
    contentHash: "hash",
    cursor: null,
    restoreRevision: "0",
    items: notes[noteId]!.annotations ?? [],
    nextCursor: null,
  });
  const headOf = (noteId: string) => noteHeadOf(text(noteId), { properties, ...notes[noteId]!.head, noteId });

  const markup = (noteId: string) => {
    const { as, lockedAt, locale = "en", mode = "rich", dictation } = notes[noteId]!;
    const content = text(noteId);
    const readOnly = as !== undefined || lockedAt !== undefined;
    const canWrite = as !== "reader";
    const list = sampleNotes().map((entry, index) => (index === 0 ? { ...entry, shortId: noteId, title: titleOf(noteId) } : entry));
    const ctx = { ...notesContext(list, canWrite ? "write" : "read"), selectedNoteId: noteId };
    ctx.notebook = { ...ctx.notebook, id: "book01" };
    const head = headOf(noteId);
    const line = databaseBlocks(content)[0]?.line;
    const drawn =
      line === undefined || mode === "source"
        ? null
        : renderNotebookBook({
            markdown: content,
            notebookId: "book01",
            noteId,
            locale,
            linkMode: readOnly ? "readonly" : "write",
            databases: new Map([[line, { ...databaseOf(0, DATABASE_FIRST_ROWS), limit: DATABASE_FIRST_ROWS }]]),
          });
    const blocks = drawn && { markdown: content, blocks: drawn.blocks, diagnostics: [], headings: [] };
    const note: NoteView = {
      text: content,
      early: earlyViewOf(content, {
        locale,
        mode,
        editable: !readOnly,
        ...(blocks ? { blocks } : {}),
        head: noteHeadHtml(headState(head), {
          now: NOW,
          timeZone: ctx.dateConfig.timeZone ?? "UTC",
          locale,
          notebookId: "book01",
          addsTags: !readOnly,
        }),
      }),
      head,
      now: NOW,
      look: { icon: null, cover: null },
      images: [],
      editor: {
        noteId,
        noteTitle: titleOf(noteId),
        notebookId: "book01",
        notebookName: ctx.notebook.name,
        noteLockedAt: lockedAt ?? null,
        historyIncomplete: false,
        // the page's own address
        appUrl: "",
        userId: "me",
        displayName: "Mira Solberg",
        initialRichMode: mode,
        readOnly,
        canWrite,
        liveDictation: dictation && !readOnly,
        ...(blocks ? { early: { blocks, complete: true, imageSizes: {} } } : {}),
        initialAnnotations: annotationsOf(noteId),
        initialHref: `/app/notebooks/book01/notes/${noteId}`,
        initialDetail: detailOf(noteId),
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
                canEdit: canWrite && !lockedAt,
                emptyText: "",
                note,
              });
            },
          });
        },
      }),
    );
    return (
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${titleOf(noteId)}</title>` +
      // as the real page: WebKit paints nothing while the fonts are missing and the page's code is held back
      `${fontPreloadLinks(page).replaceAll("/public/fonts/", "/fonts/")}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head>` +
      `<body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex;container:k2b-app-area / inline-size">${page}</div>` +
      `<script type="application/json" id="cloud-shell-data">{"cloudOrigin":"https://cloud.example.test"}</script><script type="module" src="/harness.js"></script></body></html>`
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
      if (url.pathname === "/api/notebooks/ws" && !connected) return new Response(null, { status: 503 });
      if (url.pathname === "/api/notebooks/ws" && server.upgrade(request, { data: { peer: crypto.randomUUID() } })) return;
      if (url.pathname.startsWith("/api/")) calls.push(`${request.method} ${url.pathname}${url.search}`);
      const noteId = /\/notes\/(\w+)/.exec(url.searchParams.get("href") ?? url.pathname)?.[1] ?? "note01";
      if (url.pathname === "/api/notebooks/book01/route-state") {
        server.timeout(request, 0);
        await held;
        if (!notes[noteId]) return Response.json({ kind: "fallback", reason: "not-found" });
        if (notes[noteId].as) return Response.json({ kind: "fallback", reason: "readonly" });
        const contentMd = text(noteId);
        const detail = { ...detailOf(noteId), contentMd, head: headOf(noteId), look: { icon: null, cover: null } };
        return Response.json({
          kind: "ok",
          state: {
            href: `/app/notebooks/book01/notes/${noteId}`,
            note: { id: noteId, title: detail.noteTitle, contentMd, lockedAt: null, historyIncomplete: false },
            detail,
            firstView: { early: { blocks: null, complete: false, imageSizes: {} }, annotations: annotationsOf(noteId) },
          },
        });
      }
      if (url.pathname.startsWith("/api/notebooks/book01/notes/note01/database")) return answerRows(request, url);
      if (url.pathname === `/api/notebooks/book01/notes/${noteId}/document`)
        return Response.json({
          generation: "0",
          mode: "current",
          historyIncomplete: false,
          locked: false,
          durable: { state: state(noteId), cursor: null },
        });
      if (url.pathname.endsWith("/annotations")) return Response.json({ text: text(noteId), ...annotationsOf(noteId) });
      if (url.pathname.endsWith("/block-preview")) {
        const { markdown = text(noteId) }: { markdown?: string } = await request.json();
        const { blocks, headings } = renderNotebookBook({
          markdown,
          notebookId: "book01",
          noteId,
          locale: notes[noteId]!.locale ?? "en",
        });
        return Response.json({ markdown, blocks, diagnostics: [], headings });
      }
      if (url.pathname === `/api/notebooks/book01/notes/${noteId}/links`) {
        const asked = url.searchParams.get("ids")!.split(",");
        return Response.json((notes[noteId]!.notes ?? []).filter((note) => asked.includes(note.noteId)));
      }
      if (url.pathname === "/api/notebooks/book01/attachments")
        return Response.json(notes[noteId]!.files ?? notes[noteId]!.head?.attachments ?? []);
      const key = /^\/api\/notebooks\/book01\/properties(?:\/([^/]+))?/.exec(url.pathname);
      if (key) {
        const property = properties.find((other) => other.key === key[1]);
        if (url.pathname.endsWith("/usage")) return Response.json(usage);
        if (request.method === "GET") return Response.json(properties);
        if (request.method === "POST") {
          const given: Pick<NoteProperty, "name" | "kind"> = await request.json();
          const created = { key: propertyKey(given.name, new Set(properties.map((other) => other.key))), ...given };
          properties = [...properties, created];
          return Response.json(created);
        }
        if (!property) return Response.json({ message: "This property does not exist in this notebook." }, { status: 404 });
        const changed: NoteProperty = request.method === "PATCH" ? { ...property, ...(await request.json()) } : property;
        properties = properties.flatMap((other) => (other !== property ? other : request.method === "PATCH" ? changed : []));
        return Response.json(changed);
      }
      if (url.pathname.endsWith("/versions")) {
        const versions = notes[noteId]!.head?.versions ?? { items: [], total: 0 };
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
      if (url.pathname !== `/app/notebooks/book01/notes/${noteId}` || !notes[noteId]) return new Response("Not found", { status: 404 });
      return new Response(markup(noteId), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
    websocket: {
      open: (socket) => void open.add(socket),
      close: (socket) => void open.delete(socket),
      message(socket, raw) {
        const message = JSON.parse(String(raw));
        const { noteId } = message.payload;
        if (message.type === notebooksYjs.wsType.replayRequest) {
          socket.send(push(noteId, state(noteId), null));
          socket.send(
            JSON.stringify({
              type: notebooksYjs.wsType.replayReady,
              payload: { noteId, cursor: null, restoreRevision: "0", peerId: socket.data.peer },
            }),
          );
        } else if (message.type === notebooksYjs.wsType.syncPublish && refusal) {
          socket.send(JSON.stringify({ type: notebooksYjs.wsType.error, payload: { noteId, code: refusal } }));
        } else if (message.type === notebooksYjs.wsType.syncPublish) {
          Y.applyUpdate(docs.get(noteId)!, Buffer.from(message.payload.payload, "base64"));
          for (const other of open) other.send(push(noteId, message.payload.payload, socket.data.peer));
        }
      },
    },
  });

  return {
    /** The next page load shows this note; returns its address. `others` are more notes of the notebook, by id. */
    serve: (page: NotePage, others: Record<string, NotePage> = {}): string => {
      notes = { ...others, note01: page };
      docs = new Map(
        Object.entries(notes).map(([noteId, { text }]) => {
          const doc = new Y.Doc();
          doc.getText("codemirror").insert(0, text);
          return [noteId, doc];
        }),
      );
      held = null;
      connected = true;
      refusal = null;
      calls.length = 0;
      properties = page.properties ?? [];
      rows = page.rows ?? [];
      rowRefusal = undefined;
      rowsHeld = null;
      return `http://127.0.0.1:${server.port}/app/notebooks/book01/notes/note01`;
    },
    /** The answers with another note wait until the returned function is called. */
    holdNext: () => {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = null;
        release();
      };
    },
    /** Interrupts the notes' connection, or lets it come back. */
    connect: (up: boolean) => {
      connected = up;
      if (!up) for (const socket of open) socket.close();
    },
    /** The server takes no more of what a page writes, and says why. */
    refuse: (code: (typeof notebooksYjs.errorCode)[keyof typeof notebooksYjs.errorCode]) => {
      refusal = code;
    },
    /** The note's text as the server has it. */
    text,
    write,
    calls,
    /** What the server has of the notebook's properties, and what it counts. */
    properties: () => properties,
    counts: (next: typeof usage) => {
      usage = next;
    },
    /** Someone else changes the properties; the pages learn it from the live message (`workspaceChanged`). */
    define: (next: NoteProperty[]) => {
      properties = next;
    },
    /** The rows of the open note as the server has them. */
    rows: () => rows,
    /** Someone else changes the rows; the pages learn it from the live message. */
    putRows: (next: DatabaseRow[]) => {
      rows = next;
    },
    refuseRows: (answer: typeof rowRefusal) => {
      rowRefusal = answer;
    },
    holdRows: () => {
      let release = () => {};
      rowsHeld = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        rowsHeld = null;
        release();
      };
    },
    stop: () => server.stop(true),
  };
};
