import { encoding } from "@k2b/stdlib";
import type { Page, WebSocketRoute } from "playwright";
import * as Y from "yjs";
import type { DraftEditableContent } from "../contracts";
import { createDraftDocument, DRAFT_BODY, readDraftDocument } from "../lib/draft-document";
import { mailDraftDocumentRequestSchema } from "../lib/draft-document-protocol";
import type { MailboxPageData } from "../service/workspace";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { answerReplyApi } from "./mail-v2-suite.test-fixture";

const DRAFT = "DrfNew";
/** The open conversation of the demo; a reply's draft belongs to it. */
const CONVERSATION = "Demo01";
const holder = (id: string, displayName: string) => ({ kind: "user", id, displayName, avatarHash: null });

/** For `hold`: the server has changed who gets the reply already, and only its answer waits. */
export const INTENT_ANSWER = "answer to POST /intent";

/** An answer that waits: `reached` resolves once the page asked for it, `release` lets it go. */
type Gate = { reached: Promise<void>; release: () => void };
type HeldGate = Gate & { arrive: () => void; released: Promise<void> };
/** One page's connection to the live document. Frames of a paused one wait in both directions, in their order. */
type Line = { sockets: Set<WebSocketRoute>; state: "open" | "paused" | "lost"; waiting: VoidFunction[] };

/** What the server holds of a draft that exists before the page asks for it. */
export const storedDraftContent = (content: Partial<DraftEditableContent> = {}): DraftEditableContent => ({
  senderIdentityId: "Send01",
  signatureTemplateId: null,
  quoteSource: null,
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  body: "",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  ...content,
});

/**
 * Mail's draft API with answers a test can hold back, in both ways a mailbox edits its drafts: with one writer at a
 * time (`lock`) or together in a live document (`shared`, the default of a mailbox). The live document is a real one:
 * the page's own client opens it, sends its updates over the socket and asks for the durable copy.
 */
export const answerDraftRoom = async (
  page: Page,
  options: {
    mode: "lock" | "shared";
    /** A draft that is there already; without it the page's own first save creates one. */
    stored?: DraftEditableContent;
    /** What another person wrote into the live document since the draft was read. */
    peer?: (doc: Y.Doc) => void;
    /** Another person writes in this draft right now. */
    heldBy?: string;
    /** Who gets the reply when it changes between Reply, Reply all and Forward. */
    recipients?: (intent: string) => Pick<DraftEditableContent, "to" | "cc">;
  },
) => {
  const gates = new Map<string, HeldGate>();
  const failing = new Map<string, number>();
  const lines = new Map<Page, Line>();
  let document: Y.Doc | undefined;
  let durable: Uint8Array | undefined;
  let saved: DraftEditableContent | undefined = options.stored;
  let revision = 1;
  let sequence = 1;
  /** The live document's generation. A change between Reply, Reply all and Forward replaces the document with a new one. */
  let generation = 1;
  const replaced = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  let intent = "reply";
  let source: string | null = null;
  let assigned = false;
  let seedId: string | undefined;
  const published: { before: number; after: number }[] = [];
  const cursor = () => `s6t.fixture.${sequence}`;
  const closeSockets = (sockets: Set<WebSocketRoute>) => {
    const open = [...sockets];
    sockets.clear();
    return Promise.all(open.map((socket) => socket.close({ code: 1012, reason: "Restarting" })));
  };
  const openRoom = (content: DraftEditableContent) => {
    document = createDraftDocument(content);
    durable = Y.encodeStateAsUpdate(document);
    options.peer?.(document);
  };
  const snapshot = (state: Uint8Array) => {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      return { state: encoding.toBase64(state), cursor: cursor(), content: readDraftDocument(doc) };
    } finally {
      doc.destroy();
    }
  };
  /** As on the server, the draft gets a new revision only if the live document has something that is not stored yet. */
  const store = (live: Y.Doc) => {
    const state = Y.encodeStateAsUpdate(live);
    const covered = durable !== undefined && encoding.toBase64(durable) === encoding.toBase64(state);
    if (!covered) {
      durable = state;
      saved = readDraftDocument(live);
      revision += 1;
    }
    return { status: covered ? "covered" : "saved", durable: snapshot(state) };
  };
  if (options.stored && options.mode === "shared") openRoom(options.stored);

  const draftOf = (content: DraftEditableContent, conversationId: string | null) => ({
    id: DRAFT,
    mailboxId: "Box001",
    conversationId,
    intent: conversationId ? intent : "new",
    sourceMessageId: source,
    derivedFromMessageId: null,
    derivationKind: null,
    ...content,
    attachments: [],
    createdBy: { kind: "user", userId: "Usr001" },
    lastEditedBy: { kind: "user", userId: "Usr001" },
    lastEditedByDisplayName: "Mira Solberg",
    recoveryCopyCount: 0,
    revision,
    editMode: options.mode,
    generation: String(generation),
    state: "draft",
    deliveryClass: "normal",
    suggestion: false,
    suggestedBy: null,
    createdAt: MAIL_V2_NOW,
    updatedAt: MAIL_V2_NOW,
  });
  /** The open conversation as the server knows it now: with its reply's draft, and with who was assigned to it. */
  const inConversation = (detail: Pick<MailboxPageData, "conversationDrafts" | "collaborationState" | "assignableUsers">) => ({
    ...detail,
    conversationDrafts: saved
      ? [
          {
            id: DRAFT,
            intent,
            subject: saved.subject,
            updatedAt: MAIL_V2_NOW,
            bodyPreview: saved.body,
            createdByDisplayName: "Mira Solberg",
            suggestion: false,
          },
        ]
      : [],
    collaborationState: detail.collaborationState && {
      ...detail.collaborationState,
      assignees: assigned ? detail.assignableUsers.slice(0, 2) : detail.collaborationState.assignees,
    },
  });
  const push = (socket: WebSocketRoute, type: string, payload: object) =>
    socket.send(JSON.stringify({ type, payload: { docId: DRAFT, generation: String(generation), ...payload } }));

  /** Answers one page. Every page the test sets up works on the same draft, as people in one mailbox do. */
  const join = async (page: Page) => {
    const line: Line = { sockets: new Set(), state: "open", waiting: [] };
    lines.set(page, line);
    const pass = (frame: VoidFunction) => void (line.state === "paused" ? line.waiting.push(frame) : frame());
    const now = (content: DraftEditableContent) => draftOf(content, options.stored ? null : CONVERSATION);
    const existing = saved && now(saved);
    const api = await answerReplyApi(page, { draft: existing });

    // Registered after the reply's API, so it sees each request first; what it does not hold or answer falls through.
    await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace("/api/mail/mailboxes/Box001", "").replace(`/drafts/${DRAFT}`, "");
      const call = `${request.method()} ${path || "/"}`;
      const gate = gates.get(call);
      if (gate) {
        gate.arrive();
        await gate.released;
      }
      const failures = failing.get(call) ?? 0;
      if (failures > 0) {
        failing.set(call, failures - 1);
        return route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "Mail antwortet gerade nicht." } });
      }
      if (call === `GET /workspace-detail/${CONVERSATION}`) {
        const answer = await route.fetch();
        return route.fulfill({ response: answer, json: inConversation(await answer.json()) });
      }
      if (call === "GET /workspace-route") {
        const answer = await route.fetch();
        const data: MailboxPageData = await answer.json();
        return route.fulfill({ response: answer, json: data.selectedConversationId === CONVERSATION ? inConversation(data) : data });
      }
      if (call === "GET /assignable-users") return route.fulfill({ json: [] });
      if (call === "POST /conversations/assign") {
        assigned = true;
        return route.fulfill({ json: { results: [{ conversationId: CONVERSATION, status: "ok" }] } });
      }
      // Every seed has an ID of its own, so a box that opens later never finds the device copy of an earlier one.
      if (call === "POST /draft-seeds") {
        const answer = await route.fetch();
        return route.fulfill({ response: answer, json: { ...(await answer.json()), id: crypto.randomUUID() } });
      }
      if (call === "POST /draft-seeds/materialize") {
        const body = request.postDataJSON();
        // The seed that created the draft gets it again; another one meets the occupied place.
        if (saved && !options.stored)
          return body.idempotencyKey === seedId
            ? route.fulfill({ json: draftOf(saved, CONVERSATION) })
            : route.fulfill({ status: 409, json: { code: "DRAFT_REPLY_BOX_OCCUPIED", message: "", draftId: DRAFT } });
        seedId = body.idempotencyKey;
        saved = body.draft;
        intent = body.origin.input.intent;
        source = body.origin.input.sourceMessageId;
        if (options.mode === "shared") openRoom(body.draft);
        return route.fallback({
          postData: JSON.stringify({ ...body, draft: { ...body.draft, editMode: options.mode, generation: String(generation) } }),
        });
      }
      // As on the server, a request names the revision it was made for, and every change of the draft gives it a new one.
      const outdated = (expected: number) =>
        expected === revision ? null : { status: 409, json: { code: "CONFLICT", message: "Draft changed elsewhere", revision } };
      if (call === "PUT /" && saved) {
        const body = request.postDataJSON();
        const refused = outdated(body.expectedRevision);
        if (refused) return route.fulfill(refused);
        saved = body.draft as DraftEditableContent;
        revision += 1;
        return route.fulfill({ json: now(saved) });
      }
      if (call === "POST /safety-review")
        return route.fulfill({ json: { revision, fingerprint: "f".repeat(64), warnings: [], contentHash: "a".repeat(64) } });
      if (call === "POST /commands" && saved) {
        const refused = outdated(request.postDataJSON().expectedDraftRevision ?? revision);
        if (refused) return route.fulfill(refused);
      }
      if (call === "POST /intent" && saved && options.recipients) {
        const body = request.postDataJSON();
        // Letters that are not stored yet are stored first, and the change is refused then.
        const refused =
          outdated(body.expectedRevision) ?? (document && store(document).status === "saved" ? outdated(body.expectedRevision) : null);
        if (refused) return route.fulfill(refused);
        if (body.intent === intent) return route.fulfill({ json: now(saved) });
        intent = body.intent;
        revision += 1;
        const changed = options.recipients(intent);
        saved = { ...(document ? readDraftDocument(document) : saved), ...changed };
        if (document) {
          generation += 1;
          openRoom(saved);
          for (const { sockets } of lines.values()) void closeSockets(sockets);
        }
        const answer = gates.get(INTENT_ANSWER);
        if (answer) {
          answer.arrive();
          await answer.released;
        }
        return route.fulfill({ json: now(saved) });
      }
      // What an ended document had is in the new one: a change waits until every letter is stored.
      if (document && call === "POST /document/rest")
        return route.fulfill({ json: { status: "unchanged", durableSourceState: request.postDataJSON().state } });
      // A shared draft's row follows its live document, so an opened draft names the last durable copy.
      if (saved && !(options.stored && document) && call === "GET /") return route.fulfill({ json: now(saved) });
      if (options.heldBy && path === "/lease" && request.method() === "GET")
        return route.fulfill({
          json: { holder: holder("Usr002", options.heldBy), acquiredAt: MAIL_V2_NOW, expiresAt: "2026-11-27T10:10:00.000Z" },
        });
      if (options.heldBy && path === "/lease" && request.method() === "POST")
        return route.fulfill({ status: 409, json: { code: "DRAFT_LEASE_HELD", message: "" } });
      if (document && durable && call === "GET /document")
        return route.fulfill({
          json: {
            generation: String(generation),
            revision,
            lifecycle: "draft",
            historyComplete: true,
            fresh: snapshot(Y.encodeStateAsUpdate(document)),
            durable: snapshot(durable),
            frozen: null,
          },
        });
      if (document && call === "POST /document/snapshot") {
        // An editor of the document before the last change: the new one is none of its business.
        if (request.postDataJSON().generation !== String(generation))
          return route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Draft generation changed" } });
        opened.resolve();
        const stored = store(document);
        return route.fulfill({ json: { generation: String(generation), revision, ...stored } });
      }
      return route.fallback();
    });

    await page.routeWebSocket(/\/document\/socket/, (socket) => {
      if (line.state === "lost") return void socket.close({ code: 1012, reason: "Restarting" });
      line.sockets.add(socket);
      socket.onClose(() => void line.sockets.delete(socket));
      socket.onMessage((data) =>
        pass(() => {
          const { type, payload } = mailDraftDocumentRequestSchema.parse(JSON.parse(String(data)));
          if (!document || !durable) throw new Error("The page opened the live document of a draft that does not exist");
          if (type === "replayRequest") {
            push(socket, "syncPush", {
              snapshot: true,
              updates: [{ payload: encoding.toBase64(durable), generation: String(generation), cursor: cursor() }],
            });
            push(socket, "syncPush", {
              updates: [{ payload: encoding.toBase64(Y.encodeStateAsUpdate(document)), generation: String(generation), cursor: cursor() }],
            });
            push(socket, "replayReady", { cursor: cursor(), peerId: "fixture" });
            if (generation > 1) replaced.resolve();
          } else if (type === "syncPublish") {
            const before = document.getText(DRAFT_BODY).length;
            Y.applyUpdate(document, encoding.fromBase64(payload.payload));
            published.push({ before, after: document.getText(DRAFT_BODY).length });
            sequence += 1;
            const update = { updates: [{ payload: payload.payload, generation: String(generation), cursor: cursor() }] };
            for (const { sockets, state, waiting } of lines.values())
              for (const open of sockets) {
                const deliver = () => push(open, "syncPush", update);
                if (state === "paused") waiting.push(deliver);
                else deliver();
              }
          }
        }),
      );
    });
    return api.calls;
  };
  const calls = await join(page);
  const lineOf = (page: Page) => {
    const line = lines.get(page);
    if (!line) throw new Error("This page has no part in the draft's room");
    return line;
  };

  return {
    calls,
    /** Another person's page in the same mailbox; set it up before it opens. */
    join: async (page: Page) => void (await join(page)),
    /** A slow connection to the live document: what the page and the server send waits until `resume`. */
    pause: (page: Page) => {
      lineOf(page).state = "paused";
    },
    /** A lost connection to the live document: every socket closes, and none opens until `resume`. */
    drop: async (page: Page) => {
      const line = lineOf(page);
      Object.assign(line, { state: "lost", waiting: [] });
      await closeSockets(line.sockets);
    },
    resume: (page: Page) => {
      const line = lineOf(page);
      line.state = "open";
      for (const frame of line.waiting.splice(0)) frame();
    },
    /** An editor has connected again after a change replaced the live document, so it hears of the new one. */
    replaced: replaced.promise,
    /** The editor of the live document stands on the page and has saved through it once. A shared draft only. */
    opened: options.mode === "shared" ? opened.promise : Promise.resolve(),
    /** How long the text was before and after each change the live document took, oldest first. */
    published: (): readonly { before: number; after: number }[] => published,
    /**
     * Holds the answer to `call`, such as `GET /document` or `GET /lease` of the draft, until `release`. It keeps
     * whoever asks next: where two composers make the same call, wait for the first one's before you hold the second's.
     */
    hold: (call: string): Gate => {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      const gate: HeldGate = {
        reached: reached.promise,
        arrive: reached.resolve,
        released: released.promise,
        release: () => {
          gates.delete(call);
          released.resolve();
        },
      };
      gates.set(call, gate);
      return gate;
    },
    /** The next `times` answers to `call` are a server error. */
    fail: (call: string, times = 1) => void failing.set(call, times),
    /** Somebody else writes in the live document; the connected pages get it. */
    write: (change: (live: Y.Doc) => void) => {
      if (!document) throw new Error("This draft has no live document");
      const before = Y.encodeStateVector(document);
      change(document);
      sequence += 1;
      const payload = encoding.toBase64(Y.encodeStateAsUpdate(document, before));
      for (const { sockets } of lines.values())
        for (const socket of sockets)
          push(socket, "syncPush", { updates: [{ payload, generation: String(generation), cursor: cursor() }] });
    },
    /** What the server has of the draft now: the live document, or the last save where one writes at a time. */
    content: (): DraftEditableContent | undefined => (document ? readDraftDocument(document) : saved),
  };
};
