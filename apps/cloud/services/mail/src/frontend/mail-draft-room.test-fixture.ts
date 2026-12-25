import { encoding } from "@k2b/stdlib";
import type { Page, WebSocketRoute } from "playwright";
import * as Y from "yjs";
import type { DraftEditableContent } from "../contracts";
import { createDraftDocument, readDraftDocument } from "../lib/draft-document";
import { mailDraftDocumentRequestSchema } from "../lib/draft-document-protocol";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { answerReplyApi } from "./mail-v2-suite.test-fixture";

const DRAFT = "DrfNew";
const GENERATION = "1";
const holder = (id: string, displayName: string) => ({ kind: "user", id, displayName, avatarHash: null });

/** An answer that waits: `reached` resolves once the page asked for it, `release` lets it go. */
type Gate = { reached: Promise<void>; release: () => void };
type HeldGate = Gate & { arrive: () => void; released: Promise<void> };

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
  },
) => {
  const gates = new Map<string, HeldGate>();
  const failing = new Map<string, number>();
  const sockets = new Set<WebSocketRoute>();
  let document: Y.Doc | undefined;
  let durable: Uint8Array | undefined;
  let saved: DraftEditableContent | undefined = options.stored;
  let revision = 1;
  let sequence = 1;
  const cursor = () => `s6t.fixture.${sequence}`;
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
  if (options.stored && options.mode === "shared") openRoom(options.stored);

  const api = await answerReplyApi(page, {
    draft: options.stored && {
      id: DRAFT,
      mailboxId: "Box001",
      conversationId: null,
      intent: "new",
      sourceMessageId: null,
      derivedFromMessageId: null,
      derivationKind: null,
      ...options.stored,
      attachments: [],
      createdBy: { kind: "user", userId: "Usr001" },
      lastEditedBy: { kind: "user", userId: "Usr001" },
      lastEditedByDisplayName: "Mira Solberg",
      recoveryCopyCount: 0,
      revision,
      editMode: options.mode,
      generation: GENERATION,
      state: "draft",
      deliveryClass: "normal",
      suggestion: false,
      suggestedBy: null,
      createdAt: MAIL_V2_NOW,
      updatedAt: MAIL_V2_NOW,
    },
  });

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
    if (call === "POST /draft-seeds/materialize") {
      const body = request.postDataJSON();
      saved = body.draft;
      if (options.mode === "shared") openRoom(body.draft);
      return route.fallback({
        postData: JSON.stringify({ ...body, draft: { ...body.draft, editMode: options.mode, generation: GENERATION } }),
      });
    }
    if (call === "PUT /") saved = request.postDataJSON().draft;
    if (options.heldBy && path === "/lease" && request.method() === "GET")
      return route.fulfill({
        json: { holder: holder("Usr002", options.heldBy), acquiredAt: MAIL_V2_NOW, expiresAt: "2026-11-27T10:10:00.000Z" },
      });
    if (options.heldBy && path === "/lease" && request.method() === "POST")
      return route.fulfill({ status: 409, json: { code: "DRAFT_LEASE_HELD", message: "" } });
    if (document && durable && call === "GET /document")
      return route.fulfill({
        json: {
          generation: GENERATION,
          revision,
          lifecycle: "draft",
          historyComplete: true,
          fresh: snapshot(Y.encodeStateAsUpdate(document)),
          durable: snapshot(durable),
          frozen: null,
        },
      });
    if (document && call === "POST /document/snapshot") {
      durable = Y.encodeStateAsUpdate(document);
      revision += 1;
      const stored = snapshot(durable);
      saved = stored.content;
      return route.fulfill({ json: { generation: GENERATION, revision, status: "saved", durable: stored } });
    }
    return route.fallback();
  });

  const push = (socket: WebSocketRoute, type: string, payload: object) =>
    socket.send(JSON.stringify({ type, payload: { docId: DRAFT, generation: GENERATION, ...payload } }));
  await page.routeWebSocket(/\/document\/socket/, (socket) => {
    sockets.add(socket);
    socket.onClose(() => void sockets.delete(socket));
    socket.onMessage((data) => {
      const { type, payload } = mailDraftDocumentRequestSchema.parse(JSON.parse(String(data)));
      if (!document || !durable) throw new Error("The page opened the live document of a draft that does not exist");
      if (type === "replayRequest") {
        push(socket, "syncPush", {
          snapshot: true,
          updates: [{ payload: encoding.toBase64(durable), generation: GENERATION, cursor: cursor() }],
        });
        push(socket, "syncPush", {
          updates: [{ payload: encoding.toBase64(Y.encodeStateAsUpdate(document)), generation: GENERATION, cursor: cursor() }],
        });
        push(socket, "replayReady", { cursor: cursor(), peerId: "fixture" });
      } else if (type === "syncPublish") {
        Y.applyUpdate(document, encoding.fromBase64(payload.payload));
        sequence += 1;
        for (const open of sockets)
          push(open, "syncPush", { updates: [{ payload: payload.payload, generation: GENERATION, cursor: cursor() }] });
      }
    });
  });

  return {
    calls: api.calls,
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
    /** What the server has of the draft now: the live document, or the last save where one writes at a time. */
    content: (): DraftEditableContent | undefined => (document ? readDraftDocument(document) : saved),
  };
};
