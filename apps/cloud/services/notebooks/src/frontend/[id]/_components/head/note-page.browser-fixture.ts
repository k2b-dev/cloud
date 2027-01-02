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
import { historyTarget } from "../../../../lib/history-address";
import { notebooksYjs } from "../../../../lib/yjs";
import type { Backlink } from "../../../../service/links";
import type { NoteHeadData } from "../../../../service/note-head";
import { addCurrent, type HistoryView, rowFor, savedRows, versionHtml } from "../../../../service/note-history";
import { notesContext, sampleNotes } from "../../notes/notes-list.fixture";
import { earlyViewOf } from "../editor/early-view.fixture";
import type { HistoryOnArrival } from "../history/NoteHistory";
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
  /** The saved versions, newest first. */
  versions?: SavedVersion[];
};
export type SavedVersion = { id: string; at: string; by: string; text: string };
/** Rows in one page of the history. */
const HISTORY_PAGE = 20;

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
  /** When the note got the words that no version holds yet. */
  let changedAt = NOW;
  /** How the history answers: after `wait`, with the status `failing`, or as the real `service` does for a path below the note. */
  const answers: {
    wait: ((url: URL) => Promise<unknown> | undefined) | null;
    failing: number | null;
    service: ((path: string) => Promise<Response>) | null;
  } = { wait: null, failing: null, service: null };
  /** The notes' connection: while it is down, every try to connect is refused. */
  let connected = true;
  /** The server answers what a page writes with this error, as after the end of a session. */
  let refusal: string | null = null;
  const calls: string[] = [];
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

  /** The note as it is now becomes a version; nothing is saved twice. */
  const saveVersion = (id: string, by: string, at = new Date(Date.parse(changedAt) + 1000).toISOString()): string => {
    const versions = notes.note01!.versions ?? [];
    notes.note01!.versions = versions;
    if (versions[0]?.text === text()) return versions[0].id;
    changedAt = at;
    versions.unshift({ id, at, by, text: text() });
    return id;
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
  const headOf = (noteId: string) => noteHeadOf(text(noteId), { ...notes[noteId]!.head, noteId });

  /** The history as the server reads it, with the versions of this page's memory. */
  const person = (name: string) => ({ kind: "user" as const, id: `u-${name}`, displayName: name, avatarHash: null });
  const historyOf = (noteId: string, asked: { at?: string | null; after?: string | null; drawn?: boolean }): HistoryView => {
    const page = notes[noteId]!;
    const all = (page.versions ?? []).map(({ id, at, by, text }) => ({ id, createdAt: at, contributors: [person(by)], contentMd: text }));
    const target = historyTarget(asked.at ?? undefined) ?? undefined;
    const from = asked.after ? all.findIndex(({ id }) => id === asked.after) + 1 : 0;
    const until = target?.kind === "at" ? Date.parse(target.at) : Number.POSITIVE_INFINITY;
    let end = from + HISTORY_PAGE;
    while (all[end] && Date.parse(all[end - 1]!.createdAt) > until) end += HISTORY_PAGE;
    const rows = savedRows(all.slice(from, end), all[end], all.at(-1)?.createdAt ?? NOW);
    if (!asked.after) addCurrent(rows, all[0]?.contentMd, { text: text(noteId), at: changedAt, by: person("Mira Solberg") });
    const shown = target ? rowFor(rows, target) : null;
    return {
      rows,
      write: page.as !== "reader",
      locked: page.lockedAt !== undefined,
      next: all[end] ? all[end - 1]!.id : null,
      shown,
      drawn: shown && asked.drawn ? (drawnOf(noteId, [shown.key])[0] ?? null) : null,
    };
  };
  const drawnOf = (noteId: string, keys: string[]) => {
    const { locale = "en" } = notes[noteId]!;
    const now = historyOf(noteId, {}).rows[0]!;
    const states = [
      ...(now.versionId ? [] : [{ key: now.key, text: text(noteId), at: now.at, by: now.people[0]!, current: true }]),
      ...(notes[noteId]!.versions ?? []).map(({ id, at, by, text }) => ({ key: id, text, at, by: person(by), current: id === now.key })),
    ];
    return states
      .filter(({ key }) => keys.includes(key))
      .map((state) => ({
        key: state.key,
        html: versionHtml(state, renderNotebookBook({ markdown: state.text, notebookId: "book01", noteId, locale }), {
          look: { icon: null, cover: null },
          notebookShortId: "book01",
          mode: "write",
          now: NOW,
          timeZone: notesContext(sampleNotes(), "read").dateConfig.timeZone ?? "UTC",
          locale,
        }),
      }));
  };
  /** The history that the page arrives with, where the address `at` asks for one. */
  const arrivalOf = async (noteId: string, at: string | null): Promise<HistoryOnArrival | null> => {
    if (at === null) return null;
    if (answers.failing) return { at, view: null };
    if (!answers.service) return { at, view: historyOf(noteId, { at, drawn: true }) };
    return { at, view: await (await answers.service(`history?${new URLSearchParams({ at, mode: "write" })}`)).json() };
  };
  const markup = (noteId: string, history: HistoryOnArrival | null) => {
    const { as, lockedAt, locale = "en", mode = "rich", dictation } = notes[noteId]!;
    const content = text(noteId);
    const readOnly = as !== undefined || lockedAt !== undefined;
    const canWrite = as !== "reader";
    const list = sampleNotes().map((entry, index) => (index === 0 ? { ...entry, shortId: noteId, title: titleOf(noteId) } : entry));
    const ctx = { ...notesContext(list, canWrite ? "write" : "read"), selectedNoteId: noteId };
    ctx.notebook = { ...ctx.notebook, id: "book01" };
    const head = headOf(noteId);
    const note: NoteView = {
      text: content,
      early: earlyViewOf(content, {
        locale,
        mode,
        editable: !readOnly,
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
                history,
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
      if (url.pathname.includes("/history")) {
        server.timeout(request, 0);
        await answers.wait?.(url);
        if (answers.failing) return Response.json({ message: "Not now" }, { status: answers.failing });
        if (answers.service) return answers.service(`${url.pathname.slice(url.pathname.indexOf("/history") + 1)}${url.search}`);
        const query = url.searchParams;
        return Response.json(
          url.pathname.endsWith("/drawn")
            ? drawnOf(noteId, query.get("keys")!.split(","))
            : historyOf(noteId, { at: query.get("at"), after: query.get("after"), drawn: query.has("mode") }),
        );
      }
      const version = /\/versions\/([\w-]+)\/(restore|copy)$/.exec(url.pathname);
      if (version) {
        const saved = notes[noteId]!.versions!.find(({ id }) => id === version[1])!;
        if (version[2] === "copy") {
          notes.copy01 = { text: saved.text };
          docs.set("copy01", new Y.Doc());
          docs.get("copy01")!.getText("codemirror").insert(0, saved.text);
          return Response.json({ id: "copy01" });
        }
        const before = saveVersion(`before-${notes[noteId]!.versions!.length}`, "Mira Solberg");
        write((content) => {
          content.delete(0, content.length);
          content.insert(0, saved.text);
        });
        saveVersion(`restored-${notes[noteId]!.versions!.length}`, "Mira Solberg");
        return Response.json({ previousVersionId: before });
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
      const history = await arrivalOf(noteId, url.searchParams.get("history"));
      return new Response(markup(noteId, history), { headers: { "content-type": "text/html; charset=utf-8" } });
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
      answers.wait = null;
      answers.failing = null;
      answers.service = null;
      changedAt = page.versions?.[0]?.text === page.text ? page.versions[0].at : NOW;
      connected = true;
      refusal = null;
      calls.length = 0;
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
    saveVersion,
    /** The history's answers, for as long as a test needs them otherwise. */
    answers,
    /** A version that the server does not keep any longer. */
    dropVersion: (id: string) => {
      notes.note01!.versions = notes.note01!.versions!.filter((version) => version.id !== id);
    },
    /** The person may only read from now on, or the note is gone for them. */
    become: (change: Partial<NotePage>) => Object.assign(notes.note01!, change),
    calls,
    stop: () => server.stop(true),
  };
};
