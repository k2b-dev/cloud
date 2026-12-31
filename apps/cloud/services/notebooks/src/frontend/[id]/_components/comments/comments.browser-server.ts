/**
 * A page with the real note editor, its server preview and margin, against an in-memory comments API with fictional
 * people and text. The browser tests start it; `bun comments.browser-server.ts` serves it for screenshots.
 *
 * Query: `s` picks a scenario (see SCENARIOS), `readonly` opens the read-only view, `reader` removes write access,
 * `panel` opens the detail panel, `mode=source`, `dark`, `lang=en` shows the page in English.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import { toJSON } from "seroval";
import type { ComponentProps } from "solid-js";
import { createComponent, renderToString } from "solid-js/web";
import * as Y from "yjs";
import type { Annotation, AnnotationProjection } from "../../../../lib/annotation-contracts";
import { notebooksYjs } from "../../../../lib/yjs";
import type NoteEditor from "../editor/NoteEditor";
import "../detail/ssr-test-plugin";

const { default: NotePreview } = await import("../editor/NotePreview");
const { earlyViewOf } = await import("../editor/early-view.fixture");
const { noteHeadOf } = await import("../head/note-head.fixture");

export const NOTE = [
  "# Satzung 2027 – Entwurf",
  "",
  "## § 1 Name und Sitz",
  "",
  "Der Verein führt den Namen „Ruderverein Seewind e.V.“ und hat seinen Sitz in Uferstadt. Er ist im Vereinsregister des Amtsgerichts Uferstadt eingetragen.",
  "",
  "## § 2 Zweck des Vereins",
  "",
  "Zweck des Vereins ist die Förderung des Rudersports für alle Altersgruppen. Der Verein verwirklicht seinen Zweck insbesondere durch regelmäßiges Training, die Teilnahme an Regatten und die Pflege des Bootshauses.",
  "",
  "Der Verein ist selbstlos tätig. Mittel des Vereins dürfen nur für die satzungsmäßigen Zwecke verwendet werden.",
  "",
  "## § 3 Mitgliedschaft",
  "",
  "Mitglied kann jede natürliche Person werden, die das zehnte Lebensjahr vollendet hat. Über den schriftlichen Aufnahmeantrag entscheidet der Vorstand innerhalb von vier Wochen.",
  "",
  "Die Mitgliedschaft endet durch Austritt, Ausschluss oder Tod. Der Austritt ist zum Ende eines Quartals mit einer Frist von sechs Wochen möglich.",
  "",
  "## § 4 Beiträge",
  "",
  "Die Höhe der Beiträge beschließt die Mitgliederversammlung. Der Jahresbeitrag ist bis zum 31. März fällig. Jugendliche zahlen den halben Beitrag.",
  "",
  "## § 5 Vorstand",
  "",
  "Der Vorstand besteht aus der oder dem Vorsitzenden, der Kassenwartin oder dem Kassenwart und der Jugendwartin oder dem Jugendwart. Je zwei Vorstandsmitglieder vertreten den Verein gemeinsam.",
  "",
  "Der Vorstand wird für zwei Jahre gewählt. Er bleibt bis zur Neuwahl im Amt.",
].join("\n");

const people = {
  mk: { kind: "user" as const, id: "00000000-0000-4000-8000-0000000000a1", name: "Mara Keller", avatarHash: null },
  cl: { kind: "user" as const, id: "00000000-0000-4000-8000-0000000000a2", name: "Cem Lorenz", avatarHash: null },
  jb: { kind: "user" as const, id: "00000000-0000-4000-8000-0000000000a3", name: "Jana Berger", avatarHash: null },
  pw: { kind: "user" as const, id: "00000000-0000-4000-8000-0000000000a4", name: "Paul Wagner", avatarHash: null },
  ir: { kind: "user" as const, id: "00000000-0000-4000-8000-0000000000a5", name: "Ida Roth", avatarHash: null },
  ag: { kind: "service_account" as const, id: "00000000-0000-4000-8000-0000000000b1", name: "Review Agent", avatarHash: null },
};
export const ME = people.mk;
/** An agent name longer than the narrowest margin. */
export const LONG_AGENT_NAME = "Prüfagent der Finanzabteilung für Quartalsberichte";
/** Every scenario's clock; pages install it (`page.clock`), so relative times read the same in every run. */
export const NOW = Date.parse("2026-10-26T15:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

let serial = 0;
const make = (
  by: keyof typeof people,
  quote: string,
  body: string,
  minutes: number,
  extra: Partial<Annotation> = {},
  text = NOTE,
): Annotation => {
  const from = text.indexOf(quote);
  if (from < 0) throw new Error(`Quote not in note: ${quote}`);
  serial++;
  return {
    id: `00000000-0000-4000-9000-${String(serial).padStart(12, "0")}`,
    noteId: "note01",
    from,
    to: from + quote.length,
    orphan: false,
    startRel: "",
    endRel: "",
    restoreRevision: "0",
    quote,
    prefix: text.slice(Math.max(0, from - 32), from),
    suffix: text.slice(from + quote.length, from + quote.length + 32),
    body,
    suggestion: null,
    suggestionState: null,
    suggestionStateBy: null,
    suggestionStateAt: null,
    suggestionStateVia: null,
    state: "open",
    stateBy: null,
    stateAt: null,
    stateVia: null,
    author: people[by],
    via: null,
    createdAt: ago(minutes),
    editedAt: null,
    ...(extra.suggestion ? { suggestionState: "open" as const } : {}),
    canEdit: by === "mk" && minutes < 10,
    canDelete: by === "mk" && minutes < 10,
    replies: [],
    repliesNextCursor: null,
    headingPath: [],
    acceptedOperationId: null,
    ...extra,
  };
};

const noSuggestion = {
  suggestion: null,
  suggestionState: null,
  suggestionStateBy: null,
  suggestionStateAt: null,
  suggestionStateVia: null,
};
/** An agent's reply on Mara's own thread that carries a replacement for its passage: the review workflow. */
const agentReply = (quote: string) => ({
  id: "00000000-0000-4000-9100-000000000002",
  author: people.ag,
  via: "assistant" as const,
  body: "Die Mustersatzung nennt drei Monate zum Quartalsende. Vorschlag:",
  createdAt: ago(3),
  editedAt: null,
  canEdit: false,
  canDelete: false,
  ...noSuggestion,
  suggestion: quote.replace("mit einer Frist von sechs Wochen", "mit einer Frist von drei Monaten"),
  suggestionState: "open" as const,
});
const base = (text = NOTE) => {
  serial = 0;
  const comment = (...args: Parameters<typeof make>) => make(args[0], args[1], args[2], args[3], args[4], text);
  return [
    comment("cl", "das zehnte Lebensjahr vollendet hat", "Im Kinderkurs rudern schon Achtjährige mit. Sollen wir das Alter senken?", 180, {
      suggestion: "das achte Lebensjahr vollendet hat",
      replies: [
        {
          id: "00000000-0000-4000-9100-000000000001",
          author: people.mk,
          via: null,
          body: "Ja, mit Zustimmung der Eltern. Den Satz dazu ergänze ich.",
          createdAt: ago(60),
          editedAt: null,
          canEdit: false,
          canDelete: false,
          ...noSuggestion,
        },
      ],
    }),
    comment("jb", "innerhalb von vier Wochen", "Schaffen wir das in den Sommerferien? Lieber sechs Wochen.", 120, {
      suggestion: "innerhalb von sechs Wochen",
    }),
    comment(
      "mk",
      "zum Ende eines Quartals mit einer Frist von sechs Wochen",
      "Die Mustersatzung des Landesverbands nennt drei Monate. Ich prüfe das bis Freitag.",
      6,
    ),
    comment("pw", "Jugendliche zahlen den halben Beitrag.", "Bis zu welchem Alter gilt „Jugendliche“? Ich schlage 18 Jahre vor.", 1440, {
      via: "assistant",
      suggestion: "Mitglieder unter 18 Jahren zahlen den halben Beitrag.",
    }),
    comment("cl", "Der Austritt ist zum Ende eines Quartals", "Quartal ist für die Kasse einfacher als Monatsende. Bitte so lassen.", 40),
  ];
};
const comment = make;
const many = () => [
  ...base(),
  comment("ir", "Sitz in Uferstadt", "Der Sitz ist seit dem Umzug Uferstadt-Nord. Bitte prüfen.", 60),
  comment("pw", "für alle Altersgruppen", "„alle Altersgruppen“ ist gut, aber Inklusion fehlt.", 60, {
    suggestion: "für alle Altersgruppen und Menschen mit und ohne Behinderung",
  }),
  comment("jb", "regelmäßiges Training", "Auch Wanderfahrten nennen?", 50),
  comment("ir", "Teilnahme an Regatten", "Regatten nur, wenn genug Boote da sind.", 45),
  comment("cl", "aus der oder dem Vorsitzenden", "Brauchen wir eine Stellvertretung?", 30),
  comment("jb", "Je zwei Vorstandsmitglieder", "Laut Bank muss es „je zwei gemeinsam“ heißen. Passt.", 20),
  comment("pw", "für zwei Jahre gewählt", "Wahl versetzt? Dann ist nie der ganze Vorstand neu.", 10),
  comment("ir", "der Jugendwartin oder dem Jugendwart", "Die Jugend wählt ihre Vertretung selbst, siehe Jugendordnung.", 5),
];
const resolvedSet = () => {
  const items = base();
  items[1] = { ...items[1]!, state: "resolved", stateBy: people.jb, stateAt: ago(30) };
  items[3] = { ...items[3]!, state: "accepted", stateBy: people.mk, stateAt: ago(20) };
  return items;
};
const ORPHAN_QUOTE = " und die Pflege des Bootshauses";
const orphanText = NOTE.replace(ORPHAN_QUOTE, "");
const orphanSet = () => {
  const items = base(orphanText);
  const at = orphanText.indexOf("Regatten.") + "Regatten".length;
  serial++;
  items.push({
    ...comment("ir", "Teilnahme an Regatten", "Die Bootshauspflege gehört in die Hausordnung, nicht in die Satzung.", 60, {}, orphanText),
    quote: ORPHAN_QUOTE.trim(),
    from: at,
    to: at,
    orphan: true,
  });
  return items;
};

type Locale = "de" | "en";
/** Names as Cloud writes them for a program of a person. The account of the export is deleted, and its name stays. */
export const PROGRAMS = {
  de: { backup: "Anna über Backup-Skript", gone: "Maria Schneider über Wochenbericht-Export" },
  en: { backup: "Anna via Backup script", gone: "Maria Schneider via Weekly report export" },
} satisfies Record<Locale, object>;
/** Programs of people who wrote, answered and decided, on their own and through the Assistant or MCP. */
const programs = (locale: Locale) => {
  const [first, second, , fourth, last] = base();
  const backup = { ...people.ir, name: PROGRAMS[locale].backup };
  const gone = { ...people.pw, name: PROGRAMS[locale].gone };
  const say = (de: string, en: string) => (locale === "de" ? de : en);
  const [reply] = first!.replies;
  return [
    {
      ...first!,
      author: backup,
      body: say("Drei Vereine der Liste nennen acht Jahre.", "Three clubs on the list say eight years."),
      replies: [
        { ...reply!, author: gone, body: say("Im Bericht steht es genauso.", "The report says the same.") },
        {
          ...reply!,
          id: "00000000-0000-4000-9100-000000000003",
          author: backup,
          via: "assistant" as const,
          body: say("Dann passt der Vorschlag.", "Then the suggestion fits."),
        },
      ],
    },
    {
      ...second!,
      author: gone,
      body: say("Der Bericht rechnet mit sechs Wochen.", "The report counts six weeks."),
      suggestionState: "rejected" as const,
      suggestionStateBy: backup,
      suggestionStateAt: ago(20),
      suggestionStateVia: "mcp" as const,
    },
    { ...fourth!, state: "accepted" as const, stateBy: backup, stateAt: ago(20), stateVia: "assistant" as const },
    { ...last!, state: "resolved" as const, stateBy: gone, stateAt: ago(10), stateVia: "mcp" as const },
  ];
};

/** The comments and text of each scenario; `error` answers every comment read with a failure. */
export const SCENARIOS: Record<string, { text?: string; items: (locale: Locale) => Annotation[]; error?: boolean; delay?: number }> = {
  empty: { items: () => [] },
  base: { items: () => base() },
  many: { items: many },
  resolved: { items: resolvedSet },
  programs: { items: programs },
  orphan: { text: orphanText, items: orphanSet },
  // Mara asked an agent to go through her comments; it answered her thread with a replacement for the passage.
  review: {
    items: () =>
      base().map((item) => (item.quote.startsWith("zum Ende eines Quartals") ? { ...item, replies: [agentReply(item.quote)] } : item)),
  },
  /** The review with names far longer than any margin: headers must truncate the name and wrap time and origin. */
  longnames: {
    items: () =>
      JSON.parse(
        JSON.stringify(SCENARIOS.review!.items("de"))
          .replaceAll(`"${people.ag.name}"`, `"${LONG_AGENT_NAME}"`)
          .replaceAll(`"${people.jb.name}"`, '"Jana-Sophie Berger-Lindqvist von Hohenstein"'),
      ),
  },
  error: { items: () => base(), error: true },
  loading: { items: () => base(), delay: 60_000 },
};

const snapshot = (text: string) => {
  const doc = new Y.Doc();
  doc.getText("codemirror").insert(0, text);
  const result = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  doc.destroy();
  return result;
};

type Call = { method: string; path: string; body: unknown };

export const startCommentsServer = async () => {
  const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "comments.browser-harness.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-comments-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the note editor with comments.");
  const bundle = await build.outputs[0]!.text();
  const outputs = await Promise.all(
    [
      resolve(import.meta.dir, "../../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map(async (entry) => {
      const result = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
      if (!result.success) throw new AggregateError(result.logs, `Could not compile ${entry}.`);
      return result.outputs[0]!.text();
    }),
  );
  // the shipped page-head order and cascade: Cloud, the app, then v2 (the note's page is a v2 screen)
  const v2Css = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  const css = ["@layer properties, theme, base, components, utilities;", ...outputs, v2Css].join("\n");

  /** The live comments of the page served last, which the API reads and changes. */
  let scenario = SCENARIOS.base!;
  let text = NOTE;
  let committedSnapshot = snapshot(text);
  let items: Annotation[] = [];
  const calls: Call[] = [];
  /** Keys whose first save failed on purpose ("fail once"). */
  const failedOnce = new Set<string>();
  /** The comment each key made, with the payload it came with. */
  const saved = new Map<string, { payload: string; created: Annotation }>();
  /** Set by a saved "list lost": the next read of the comments fails. */
  let listFails = false;
  const projection = (): AnnotationProjection => ({
    text,
    contentHash: "hash",
    cursor: null,
    restoreRevision: "0",
    items: items.filter((item) => !(item as Annotation & { deleted?: boolean }).deleted),
    nextCursor: null,
  });
  const find = (id: string | undefined) => items.find((item) => item.id === id);
  const fail = (status: number, message: string, details?: Record<string, unknown>) =>
    Response.json({ code: status === 409 ? "CONFLICT" : "ERROR", message, ...(details ? { details } : {}) }, { status });

  const api = async (request: Request, url: URL): Promise<Response> => {
    const parts = url.pathname.split("/annotations")[1]!.split("/").filter(Boolean);
    const body = request.method === "GET" || request.method === "DELETE" ? null : await request.json().catch(() => null);
    calls.push({ method: request.method, path: `/${parts.join("/")}`, body });
    if (scenario.delay) await Bun.sleep(scenario.delay);
    if (scenario.error) return fail(500, "Kommentare konnten nicht geladen werden.");
    const [id, action] = parts;
    const item = find(id);
    const input = (body ?? {}) as Record<string, unknown>;
    if (request.method === "GET" && !id) {
      if (listFails) {
        listFails = false;
        return fail(500, "Kommentare konnten nicht geladen werden.");
      }
      return Response.json(projection());
    }
    if (request.method === "POST" && !id) {
      const key = String(input.idempotencyKey);
      const payload = JSON.stringify(input);
      // As the server does: a key names one payload, so the same again returns its comment and another one is refused.
      const known = saved.get(key);
      if (known)
        return known.payload === payload ? Response.json(known.created) : fail(409, "Der Schlüssel gehört zu einem anderen Inhalt.");
      if (input.body === "fail once" && !failedOnce.has(key)) {
        failedOnce.add(key);
        return fail(500, "Nicht gespeichert.");
      }
      if (input.body === "refused") return fail(409, "Die Stelle wurde nicht gefunden.");
      const quote = String(input.quote);
      const from =
        typeof input.offsetHint === "number" && text.startsWith(quote, input.offsetHint) ? input.offsetHint : text.indexOf(quote);
      const created: Annotation = {
        ...comment("mk", quote, String(input.body ?? ""), 0, { suggestion: (input.suggestion as string | null | undefined) ?? null }, text),
        from,
        to: from + quote.length,
        canEdit: true,
        canDelete: true,
      };
      items.push(created);
      saved.set(key, { payload, created });
      listFails = input.body === "list lost";
      return input.body === "answer lost" ? fail(502, "Keine Antwort.") : Response.json(created);
    }
    if (!item) return fail(404, "Notiz oder Kommentar nicht gefunden");
    if (action === "resolve") {
      Object.assign(
        item,
        input.resolved ? { state: "resolved", stateBy: ME, stateAt: new Date(NOW).toISOString() } : { state: "open", stateBy: null },
      );
      return Response.json({ id: item.id, annotationId: item.id, deleted: false });
    }
    if (action === "accept") {
      if (input.expectedText === undefined && text.slice(item.from, item.to) !== item.quote)
        return fail(409, "Der Text wurde inzwischen geändert", { currentText: text.slice(item.from, item.to) });
      // As the server does: the passage becomes the suggestion for everyone, and later passages move with it.
      const holder = typeof input.replyId === "string" ? item.replies.find((reply) => reply.id === input.replyId) : item;
      if (!holder || holder.suggestionState !== "open" || item.state !== "open")
        return fail(409, "Nur ein offener Vorschlag kann übernommen werden");
      const insert = holder.suggestion ?? "";
      Object.assign(holder, { suggestionState: "accepted", suggestionStateBy: ME, suggestionStateAt: new Date(NOW).toISOString() });
      const delta = insert.length - (item.to - item.from);
      const committed = new Y.Doc();
      try {
        Y.applyUpdate(committed, Buffer.from(committedSnapshot, "base64"));
        const content = committed.getText("codemirror");
        committed.transact(() => {
          content.delete(item.from, item.to - item.from);
          content.insert(item.from, insert);
        });
        text = content.toString();
        committedSnapshot = Buffer.from(Y.encodeStateAsUpdate(committed)).toString("base64");
      } finally {
        committed.destroy();
      }
      for (const other of items)
        if (other !== item && other.from >= item.to) Object.assign(other, { from: other.from + delta, to: other.to + delta });
      Object.assign(item, { state: "accepted", stateBy: ME, stateAt: new Date(NOW).toISOString(), to: item.from + insert.length });
      return Response.json({ id: item.id, operationId: input.operationId, status: "applied", state: "accepted" });
    }
    if (action === "reject") {
      const holder = typeof input.replyId === "string" ? item.replies.find((reply) => reply.id === input.replyId) : item;
      if (!holder) return fail(404, "Unbekannt");
      Object.assign(
        holder,
        input.rejected === false
          ? { suggestionState: "open", suggestionStateBy: null }
          : { suggestionState: "rejected", suggestionStateBy: ME },
      );
      return Response.json({ id: item.id, annotationId: item.id, deleted: false });
    }
    if (action === "undo-accept") {
      Object.assign(item, { state: "open", stateBy: null });
      return Response.json({ id: item.id, operationId: input.operationId, status: "applied", state: "open" });
    }
    if (action === "restore") {
      Object.assign(item, { deleted: false });
      return Response.json({ id: item.id, annotationId: item.id, deleted: false });
    }
    if (action === "replies") {
      item.replies.push({
        id: crypto.randomUUID(),
        author: ME,
        via: null,
        body: String(input.body),
        createdAt: new Date(NOW).toISOString(),
        editedAt: null,
        canEdit: true,
        canDelete: true,
        ...noSuggestion,
      });
      return Response.json(item.replies.at(-1));
    }
    if (request.method === "PATCH") {
      Object.assign(item, { body: String(input.body), editedAt: new Date(NOW).toISOString() });
      return Response.json({ id: item.id, annotationId: item.id, deleted: false });
    }
    if (request.method === "DELETE") {
      Object.assign(item, { deleted: true });
      return Response.json({ id: item.id, annotationId: item.id, deleted: true });
    }
    return fail(404, "Unbekannt");
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/editor.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
      if (url.pathname.startsWith("/ui/")) {
        const file = Bun.file(resolve(ui, "dist", url.pathname.slice(4)));
        return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
      }
      if (url.pathname === "/api/notebooks/ws" && server.upgrade(request, { data: undefined })) return;
      if (url.pathname === "/api/notebooks/book01/notes/note01/document")
        return Response.json({
          generation: "0",
          mode: "current",
          historyIncomplete: false,
          locked: false,
          durable: { state: committedSnapshot, cursor: null },
        });
      if (url.pathname.includes("/annotations")) return api(request, url);
      if (url.pathname.endsWith("/block-preview")) return Response.json({ markdown: text, blocks: [], diagnostics: [], headings: [] });
      if (url.pathname !== "/") return new Response("Not found", { status: 404 });
      scenario = SCENARIOS[url.searchParams.get("s") ?? "base"] ?? SCENARIOS.base!;
      text = scenario.text ?? NOTE;
      committedSnapshot = snapshot(text);
      const locale: Locale = url.searchParams.get("lang") === "en" ? "en" : "de";
      items = scenario.items(locale);
      calls.length = 0;
      saved.clear();
      listFails = false;
      const mode = url.searchParams.get("mode") === "source" ? "source" : "rich";
      const readOnly = url.searchParams.has("readonly");
      const canWrite = !url.searchParams.has("reader");
      const panel = url.searchParams.has("panel");
      const initial = scenario.error || scenario.delay ? null : projection();
      const props = {
        noteId: "note01",
        noteTitle: "Satzung 2027 – Entwurf",
        notebookId: "book01",
        notebookName: "Ruderverein Seewind",
        noteLockedAt: null,
        historyIncomplete: false,
        appUrl: url.origin,
        userId: ME.id,
        displayName: ME.name,
        initialContent: text,
        initialRichMode: mode,
        readOnly,
        canWrite,
        initialAnnotations: initial,
        initialHref: "/app/notebooks/book01/notes/note01",
        initialDetail: {
          noteId: "note01",
          noteTitle: "Satzung 2027 – Entwurf",
          contentMd: text,
          createdAt: ago(600),
          updatedAt: ago(4),
          lockedAt: null,
          historyIncomplete: false,
          isLocked: false,
          tags: [],
          head: noteHeadOf(text, { updatedAt: ago(4) }),
          namedBlocks: [],
        },
      } satisfies ComponentProps<typeof NoteEditor>;
      const preview = renderToString(() =>
        createComponent(NotePreview, {
          noteId: props.noteId,
          view: earlyViewOf(text, { mode, locale, editable: !readOnly, annotations: initial, me: ME.id }),
          mode,
          readOnly,
          historyIncomplete: false,
        }),
      );
      const serialized = JSON.stringify(toJSON(props)).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
      return new Response(
        `<!doctype html><html lang="${locale}"${url.searchParams.has("dark") ? ' class="dark"' : ""}><head>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>
        <style>solid-client,solid-island{display:contents}#layout{display:flex;height:100dvh}#navigation{width:264px;flex:none;padding:16px;font:14px sans-serif;color:#555}#main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}#panel{width:360px;flex:none;padding:16px;font:14px sans-serif}@media(max-width:700px){#navigation{display:none}}</style>
        </head><body class="k2b-ui" style="margin:0"><div id="layout"><nav id="navigation">Ruderverein Seewind</nav><main id="main" class="k2-ui">
        <div class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col" data-comments=""${initial?.items.some((item) => item.state === "open") ? " data-comment-cards" : ""}><solid-client data-id="note-editor"><!--ssr-props:${serialized}--></solid-client>${preview}</div>
        </main>${panel ? '<aside id="panel">Details</aside>' : ""}</div><script type="module" src="/editor.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
    websocket: {
      open(socket) {
        const updates = [{ cursor: null, payload: committedSnapshot, originPeerId: null, restoreRevision: "0" }];
        socket.send(
          JSON.stringify({
            type: notebooksYjs.wsType.syncPush,
            payload: { noteId: "note01", restoreRevision: "0", historyIncomplete: false, updates },
          }),
        );
        socket.send(JSON.stringify({ type: notebooksYjs.wsType.replayReady, payload: { noteId: "note01", restoreRevision: "0" } }));
      },
      message() {},
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, calls, stop: () => server.stop(true) };
};

if (import.meta.main) {
  const { url } = await startCommentsServer();
  console.log(`Comments harness on ${url}/?s=base`);
}
