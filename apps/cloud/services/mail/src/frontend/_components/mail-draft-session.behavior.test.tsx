import { afterAll, afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { clearTimeout as clearRealTimeout, setImmediate, setTimeout as setRealTimeout } from "node:timers";
import * as sharedText from "@k2b/cloud/browser/shared-text";
import { crypto as cryptoUtils, encoding } from "@k2b/stdlib";
import { createRenderEffect, createSignal, createRoot as createSolidRoot } from "solid-js";
import { isServer } from "solid-js/web";
import * as Y from "yjs";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { DraftEditableContent, DraftLease, MailDraft, MailDraftSeed } from "../../contracts";
import { createDraftDocument, readDraftDocument } from "../../lib/draft-document";
import { openMailUserDraftStorage } from "../../lib/mail-user-draft-storage";
import { mailDraftJournalKey } from "./mail-draft-journal";

type Fixture = { id: number; closed: boolean; requests: Array<{ method: string; url: string; body: unknown }> };
const requestOwner = new AsyncLocalStorage<{ fixture: Fixture; disposed: boolean }>();

const MAILBOX_ID = "Box001";
const DRAFT_ID = "Drf001";
const now = "2026-10-04T10:00:00.000Z";

const content = (body: string, to: string): DraftEditableContent => ({
  quoteSource: null,
  senderIdentityId: "Idn001",
  to: [{ name: null, address: to }],
  cc: [],
  bcc: [],
  subject: "Offer",
  body,
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
});

const seed: MailDraftSeed = {
  id: "10000000-0000-4000-8000-000000000001",
  mailboxId: MAILBOX_ID,
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  content: content("", "first@example.test"),
  attachments: [],
  origin: {
    kind: "compose",
    input: {
      quoteSource: null,
      senderIdentityId: "Idn001",
      to: [],
      cc: [],
      bcc: [],
      subject: "",
      body: "",
      intent: "new",
      conversationId: null,
      sourceMessageId: null,
      includeSourceAttachments: false,
    },
  },
  createdAt: now,
};

const draft = (revision: number, editable: DraftEditableContent): MailDraft => ({
  id: DRAFT_ID,
  mailboxId: MAILBOX_ID,
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  ...editable,
  signatureTemplateId: editable.signatureTemplateId ?? null,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId: "Usr001" },
  lastEditedBy: { kind: "user", userId: "Usr001" },
  lastEditedByDisplayName: "Ada Example",
  recoveryCopyCount: 0,
  revision,
  state: "draft",
  deliveryClass: "normal",
  createdAt: now,
  updatedAt: now,
});

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  static acknowledge: boolean | "echo" = true;
  /** Refuses the next draft sockets during their upgrade, which the browser sees only as a close without opening. */
  static refuse = false;
  private readonly owner = requestOwner.getStore();
  private deliver(callback: () => void) {
    if (this.owner) requestOwner.run(this.owner, callback);
    else callback();
  }
  readyState = FakeWebSocket.CONNECTING;
  sent: Array<{
    t: string;
    id?: string;
    channel?: string;
    scope?: unknown;
    after?: string;
    type?: string;
    payload?: { payload?: string };
  }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    if (new URL(url).pathname.endsWith("/document/socket"))
      queueMicrotask(() => {
        if (this.readyState !== FakeWebSocket.CONNECTING) return;
        if (FakeWebSocket.refuse) this.close(1006);
        else this.open();
      });
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
    if (!new URL(this.url).pathname.endsWith("/document/socket")) return;
    const packet: { type: string; payload: { payload?: string } } = JSON.parse(data);
    const position = { docId: DRAFT_ID, generation: "1", cursor: "s6t.fixture.1" };
    if (packet.type === "replayRequest")
      queueMicrotask(() => this.message({ type: "replayReady", payload: { ...position, peerId: "peer1" } }));
    if (FakeWebSocket.acknowledge && packet.type === "syncPublish" && packet.payload.payload)
      queueMicrotask(() =>
        this.message({
          type: "syncPush",
          payload: {
            docId: position.docId,
            generation: position.generation,
            updates: [
              {
                generation: position.generation,
                ...(FakeWebSocket.acknowledge === true ? { cursor: position.cursor } : {}),
                payload: packet.payload.payload,
              },
            ],
          },
        }),
      );
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.deliver(() => this.onopen?.());
  }
  message(frame: unknown) {
    this.deliver(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.deliver(() => this.onclose?.({ code, reason }));
  }
}

const lease: DraftLease = {
  holder: { kind: "user", id: "Usr001", displayName: "Ada Example", avatarHash: null },
  own: true,
  acquiredAt: now,
  expiresAt: "2026-10-04T10:00:30.000Z",
};

/** Waits for a condition the session reaches on its own, within a deadline. */
const waitFor = async (check: () => boolean, deadline = 3_000) => {
  const end = performance.now() + deadline;
  while (!check()) {
    if (performance.now() > end) throw new Error("Condition not reached in time");
    await Bun.sleep(5);
  }
};

/**
 * Runs `edit` as a loaded machine would: the thread stalls for more than one 60 Hz frame right after its first clock
 * read. Device preemption must not count as diff work or reject a small external edit.
 */
const afterSchedulerStall = (edit: () => void) => {
  const readClock = Date.now;
  let stalled = false;
  const clock = spyOn(Date, "now").mockImplementation(() => {
    const read = readClock.call(Date);
    if (!stalled) {
      stalled = true;
      for (const end = performance.now() + 20; performance.now() < end; );
    }
    return read;
  });
  try {
    edit();
  } finally {
    clock.mockRestore();
  }
};

describe("Mail draft session", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let dom: DomTestHarness;
  let requests: Fixture["requests"];
  let dispose = () => {};
  let onLeaseRelease = (_token: string) => {};
  let fixture: Fixture;
  let fixtureId = 0;
  let sharedClosers: Array<() => Promise<void>>;
  /** What Cloud's sign-in check (`/api/me/browser`) answers for shared fixtures. */
  let browserSignIn: "active" | "expired" = "active";
  const closeSharedFixtures = () => Promise.all(sharedClosers.map((close) => close()));
  const lateRequests: string[] = [];
  const createRoot = <T,>(run: (dispose: () => void) => T): T => {
    const owner = { fixture, disposed: false };
    const result = requestOwner.run(owner, () =>
      createSolidRoot((disposeRoot) =>
        run(() => {
          owner.disposed = true;
          requestOwner.run(owner, disposeRoot);
        }),
      ),
    );
    // Calls made by the test, such as persist(), retain the session's owner across native promises too.
    if (result && typeof result === "object")
      return new Proxy(result, {
        get(target, key, receiver) {
          const value: unknown = Reflect.get(target, key, receiver);
          return typeof value === "function"
            ? (...args: unknown[]) => requestOwner.run(owner, () => Reflect.apply(value, target, args))
            : value;
        },
      });
    return result;
  };

  beforeEach(() => {
    // Fixture dates and lease deadlines use one fixed instant.
    setSystemTime(new Date(now));
    dom = createDomTestHarness();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
    sharedClosers = [];
    requests = [];
    fixture = { id: ++fixtureId, closed: false, requests };
    onLeaseRelease = () => {};
    Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => "visible" });
    FakeWebSocket.instances = [];
    FakeWebSocket.acknowledge = true;
    FakeWebSocket.refuse = false;
    browserSignIn = "active";
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  });

  afterEach(async () => {
    await closeSharedFixtures();
    dispose();
    // A disposed session still saves the typing it held before it releases its lease. Let that finish against this
    // test's server, so it never reaches the next test's.
    const end = performance.now() + 1_000;
    for (let quiet = 0, seen = requests.length; quiet < 3 && performance.now() < end; ) {
      await Bun.sleep(5);
      quiet = requests.length === seen ? quiet + 1 : 0;
      seen = requests.length;
    }
    fixture.closed = true;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
    dom.cleanup();
    setSystemTime();
    expect(lateRequests.splice(0)).toEqual([]);
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    expect(lateRequests.splice(0)).toEqual([]);
  });

  const respondWith = (handler: (method: string, url: string, body: unknown) => Response | Promise<Response>) => {
    const serverFixture = fixture;
    const release = onLeaseRelease;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
        const url = new URL(request.url).pathname;
        request.signal.throwIfAborted();
        const owner = requestOwner.getStore();
        const origin = owner?.fixture ?? serverFixture;
        const closeSave =
          (request.method === "PUT" && url.endsWith(`/drafts/${DRAFT_ID}`)) ||
          (request.method === "DELETE" && url.endsWith("/lease")) ||
          (request.method === "POST" && url.endsWith("/document/snapshot")) ||
          // A draft that closes while it opens still opens its live document to save what was typed.
          (request.method === "GET" && url.endsWith("/document"));
        const violation =
          origin.closed || origin !== serverFixture
            ? "after fixture completion"
            : owner?.disposed && !closeSave
              ? "after session disposal"
              : null;
        if (violation) {
          const message = `Fixture ${origin.id}: ${request.method} ${url} ${violation} (server fixture ${serverFixture.id})`;
          lateRequests.push(message);
          throw new Error(message);
        }
        const text = await request.text();
        const body = text ? JSON.parse(text) : null;
        origin.requests.push({ method: request.method, url, body });
        if (origin.closed) {
          const message = `Fixture ${origin.id}: ${request.method} ${url} body completed after fixture completion`;
          lateRequests.push(message);
          throw new Error(message);
        }
        if (
          request.method === "DELETE" &&
          url.endsWith("/lease") &&
          body &&
          typeof body === "object" &&
          "token" in body &&
          typeof body.token === "string"
        )
          release(body.token);
        const response = await handler(request.method, url, body);
        request.signal.throwIfAborted();
        return response;
      },
      { preconnect: originalFetch.preconnect },
    );
  };

  test("request accounting rejects disposed writers and requests from completed fixtures", async () => {
    const handler = jest.fn(() => Response.json({ ok: true }));
    respondWith(handler);
    try {
      await expect(requestOwner.run({ fixture, disposed: true }, () => fetch("/api/mail/lease", { method: "POST" }))).rejects.toThrow(
        "after session disposal",
      );
      const previous = { ...fixture, id: fixture.id - 1, closed: true };
      await expect(requestOwner.run({ fixture: previous, disposed: false }, () => fetch("/api/mail/draft"))).rejects.toThrow(
        "after fixture completion",
      );
      expect(lateRequests).toHaveLength(2);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      lateRequests.length = 0;
    }
  });

  for (const editMode of ["lock", "shared"] as const) {
    for (const answer of ["conflict", "conflict without id", "existing"] as const) {
      test(`occupied seed preserves the journal and never writes the other draft (${editMode}, ${answer})`, async () => {
        setSystemTime(new Date(now));
        const local = content("Local recovery text", "first@example.test");
        const occupant = { ...draft(7, content("Other person's text", "first@example.test")), editMode, creationOutcome: "existing" };
        respondWith((_method, url) => {
          if (url.endsWith("/materialize"))
            return answer !== "existing"
              ? Response.json(
                  { code: "DRAFT_REPLY_BOX_OCCUPIED", message: "Existing draft", ...(answer === "conflict" ? { draftId: DRAFT_ID } : {}) },
                  { status: 409 },
                )
              : Response.json(occupant);
          throw new Error(`Unexpected occupant write: ${url}`);
        });
        const { createMailDraftSession } = await import("./mail-draft-session");
        const [current, setCurrent] = createSignal(local);
        const materialized = jest.fn();
        const session = createRoot((disposeRoot) => {
          dispose = disposeRoot;
          return createMailDraftSession({
            mailboxId: MAILBOX_ID,
            currentActor: { kind: "user", id: "Usr001" },
            initialSeed: { ...seed, intent: "reply", conversationId: "Cnv001", content: local },
            hasVerifiedIdentity: () => true,
            content: current,
            applyDraftContent: setCurrent,
            isDisposed: () => false,
            onRecovered: () => undefined,
            onMaterialized: materialized,
            locale: () => "en",
          });
        });
        await session.ensureDraft();
        expect(await session.persist()).toBeNull();
        expect(session.occupiedReplyDraftId()).toBe(answer === "conflict without id" ? null : DRAFT_ID);
        expect(session.draft()).toBeNull();
        expect(materialized).not.toHaveBeenCalled();
        setCurrent({ ...current(), body: "Later local text" });
        await Bun.sleep(0);
        expect(await session.persist()).toBeNull();
        const journal = openMailUserDraftStorage(localStorage, "Usr001").getItem(mailDraftJournalKey(MAILBOX_ID, seed.id));
        expect(JSON.parse(journal!).content.body).toBe("Later local text");
        expect(requests).toHaveLength(1);
        expect(FakeWebSocket.instances).toHaveLength(0);
        dispose();
        await Bun.sleep(0);
        expect(requests).toHaveLength(1);
      });
    }
  }

  const sharedFixture = async (
    fromSeed = false,
    initializing = false,
    /** Holds or replaces an answer; nothing leaves the fixture's own. */
    answer?: (method: string, url: string) => Promise<Response | undefined>,
  ) => {
    const editable = content("Saved shared text", "first@example.test");
    const currentDraft: MailDraft = { ...draft(3, editable), editMode: "shared", generation: "1" };
    const document = createDraftDocument(editable);
    const bytes = Y.encodeStateAsUpdate(document);
    document.destroy();
    const snapshot = { state: encoding.toBase64(bytes), cursor: "s6t.fixture.1", content: editable };
    const authorization = {
      generation: "1",
      revision: 3,
      lifecycle: "draft",
      historyComplete: true,
      fresh: snapshot,
      durable: snapshot,
      frozen: null,
    };
    const live = createDraftDocument(editable);
    const receivePublished = () => {
      for (const socket of FakeWebSocket.instances)
        for (const packet of socket.sent)
          if (packet.type === "syncPublish" && packet.payload?.payload) Y.applyUpdate(live, encoding.fromBase64(packet.payload.payload));
    };
    let revision = 3;
    const closedUnsaved = jest.fn();
    respondWith(async (method, url) => {
      const replaced = await answer?.(method, url);
      if (replaced) return replaced;
      if (answer && url.endsWith("/document/snapshot")) {
        receivePublished();
        const stored = { state: encoding.toBase64(Y.encodeStateAsUpdate(live)), cursor: "s6t.fixture.1", content: readDraftDocument(live) };
        return Response.json({ generation: "1", status: "saved", revision: ++revision, durable: stored });
      }
      if (url === "/api/me/browser")
        return browserSignIn === "active"
          ? Response.json({ sharedWorkstation: false, idle: null })
          : Response.json({ code: "UNAUTHORIZED", message: "Authentication required" }, { status: 401 });
      if (url.endsWith("/materialize")) return Response.json(currentDraft);
      if (url.endsWith("/document") && !initializing) return Response.json(authorization);
      return Response.json({ message: "Session expired" }, { status: 401 });
    });
    const { createMailDraftSession } = await import("./mail-draft-session");
    const [current, setCurrent] = createSignal(editable);
    let disposed = false;
    let closeRoot = () => {};
    const session = createRoot((disposeRoot) => {
      closeRoot = () => {
        if (disposed) return;
        disposed = true;
        disposeRoot();
      };
      dispose = closeRoot;
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialDraft: fromSeed ? undefined : currentDraft,
        initialSeed: fromSeed ? { ...seed, content: editable } : undefined,
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => disposed,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        onClosedUnsaved: closedUnsaved,
        locale: () => "en",
      });
    });
    const close = async () => {
      closeRoot();
      // Initialization and IndexedDB work must finish before the next test replaces their spies and browser.
      await session.ensureDraft();
      const client = session.shared();
      if (!client) return;
      const saving = client.state().saving ? client.save().catch(() => undefined) : Promise.resolve();
      client.dispose();
      await saving;
      await client.flushLocal();
    };
    sharedClosers.push(close);
    /** What the server holds: every update the page published to the live document. */
    const saved = () => {
      receivePublished();
      return readDraftDocument(live).body;
    };
    return { session, current, setCurrent, close, closeRoot, closedUnsaved, saved };
  };

  describe("input while a shared draft opens", () => {
    beforeEach(() => localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "no"));
    /** Holds the answer to `path` until `release`, then lets the fixture answer, or fails it `failures` times. */
    const heldAnswer = (path: string, failures = 0) => {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      return {
        reached: reached.promise,
        release: () => released.resolve(),
        answer: async (_method: string, url: string) => {
          if (!url.endsWith(path)) return undefined;
          reached.resolve();
          await released.promise;
          return failures-- > 0 ? Response.json({ message: "Mail is not available" }, { status: 503 }) : undefined;
        },
      };
    };

    test("the draft takes input from the start and counts it as unsaved until the document has it", async () => {
      const document = heldAnswer("/document");
      const f = await sharedFixture(false, false, document.answer);
      await document.reached;
      expect({ opening: f.session.opening(), unsaved: f.session.hasUnsavedChanges() }).toEqual({ opening: true, unsaved: false });
      f.setCurrent({ ...f.current(), body: "Saved shared text and more" });
      expect(f.session.hasUnsavedChanges()).toBe(true);
      document.release();
      await f.session.ensureDraft();
      expect(f.current().body).toBe("Saved shared text and more");
      expect(f.session.shared()?.content().body).toBe("Saved shared text and more");
      await waitFor(() => !f.session.opening());
    });

    test("closing meanwhile still opens the document once and saves the input", async () => {
      const document = heldAnswer("/document");
      const f = await sharedFixture(false, false, document.answer);
      await document.reached;
      f.setCurrent({ ...f.current(), body: "Typed and closed at once" });
      f.closeRoot();
      document.release();
      await waitFor(() => f.saved() === "Typed and closed at once");
      expect(requests.filter((request) => request.url.endsWith("/document"))).toHaveLength(1);
      expect(f.closedUnsaved).not.toHaveBeenCalled();
      const socket = FakeWebSocket.instances.find((entry) => entry.url.includes("/document/socket"))!;
      await waitFor(() => socket.readyState === FakeWebSocket.CLOSED);
    });

    test("closing without input ends the opening and saves nothing", async () => {
      const document = heldAnswer("/document");
      const f = await sharedFixture(false, false, document.answer);
      await document.reached;
      f.closeRoot();
      document.release();
      await f.session.ensureDraft();
      await Bun.sleep(0);
      expect(FakeWebSocket.instances.filter((entry) => entry.url.includes("/document/socket"))).toHaveLength(0);
      expect(f.closedUnsaved).not.toHaveBeenCalled();
    });

    test("closing says so when the document never opens", async () => {
      const document = heldAnswer("/document", Number.POSITIVE_INFINITY);
      const f = await sharedFixture(false, false, document.answer);
      await document.reached;
      f.setCurrent({ ...f.current(), body: "Typed without a server" });
      f.closeRoot();
      document.release();
      await waitFor(() => f.closedUnsaved.mock.calls.length > 0);
      expect(f.closedUnsaved).toHaveBeenCalledTimes(1);
    });

    test.each([false, true])("a failed opening keeps the input for the next try (created by this first save: %p)", async (fromSeed) => {
      const document = heldAnswer("/document", 1);
      const f = await sharedFixture(fromSeed, false, document.answer);
      if (fromSeed) {
        f.setCurrent({ ...f.current(), body: "First words" });
        void f.session.persist();
      }
      await document.reached;
      f.setCurrent({ ...f.current(), body: "First words and the rest" });
      document.release();
      await waitFor(() => f.session.status() === "error");
      expect({ opening: f.session.opening(), body: f.current().body }).toEqual({ opening: false, body: "First words and the rest" });
      await f.session.persist();
      expect(f.saved()).toBe("First words and the rest");
      expect(f.current().body).toBe("First words and the rest");
    });

    test("closing while the first save creates the draft adds what was typed since", async () => {
      const creating = heldAnswer("/materialize");
      const f = await sharedFixture(true, false, creating.answer);
      f.setCurrent({ ...f.current(), body: "First words" });
      void f.session.persist();
      await creating.reached;
      f.setCurrent({ ...f.current(), body: "First words and the rest" });
      f.closeRoot();
      creating.release();
      await waitFor(() => f.saved() === "First words and the rest");
      expect(f.closedUnsaved).not.toHaveBeenCalled();
    });
  });

  /**
   * The sign-in state with the steps before it: did the shared client open, did the save reach the server? A failure
   * then names the step that went wrong instead of one bare `false` (#3846).
   */
  const sharedSignInState = (f: Awaited<ReturnType<typeof sharedFixture>>) => ({
    opened: Boolean(f.session.shared()),
    snapshotRequested: requests.some((request) => request.method === "POST" && request.url.endsWith("/document/snapshot")),
    authenticationRequired: f.session.authenticationRequired(),
    status: f.session.status(),
    message: f.session.statusMessage(),
  });
  const SIGN_IN_EXPIRED = "Your sign-in expired. Sign in again to continue with this draft.";

  test("closing a shared fixture waits for initialization before restoring its dependencies", async () => {
    const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
    const loading = Promise.withResolvers<void>();
    const generationsReady = Promise.withResolvers<string[]>();
    const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockImplementation(() => {
      loading.resolve();
      return generationsReady.promise;
    });
    let closing: Promise<void> | undefined;
    try {
      const state = await sharedFixture();
      await loading.promise;
      let closed = false;
      closing = state.close().then(() => {
        closed = true;
      });
      await Bun.sleep(0);
      expect(closed).toBe(false);
      generationsReady.resolve([]);
      await closing;
      expect(FakeWebSocket.instances.every((socket) => socket.readyState === FakeWebSocket.CLOSED)).toBe(true);
    } finally {
      generationsReady.resolve([]);
      await closing;
      generations.mockRestore();
      if (originalIndexedDB) Object.defineProperty(globalThis, "indexedDB", originalIndexedDB);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });

  test("closing an offline shared fixture cancels reconnects before the next fixture", async () => {
    const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockResolvedValue([]);
    jest.useFakeTimers();
    setSystemTime(Date.parse(now));
    localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "no");
    try {
      const state = await sharedFixture();
      await state.session.ensureDraft();
      const socket = FakeWebSocket.instances.find((entry) => entry.url.includes("/document/socket"))!;
      const sockets = [...FakeWebSocket.instances];
      socket.close(1006);
      state.setCurrent({ ...state.current(), body: "Offline input at close" });
      state.session.shared()!.edit(state.current());
      const posts = requests.filter((request) => request.method === "POST");
      await state.close();
      jest.advanceTimersByTime(1_000);
      for (let round = 0; round < 30; round++) await Promise.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(requests.filter((request) => request.method === "POST")).toEqual(posts);
      expect(FakeWebSocket.instances).toEqual(sockets);
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    } finally {
      await closeSharedFixtures();
      generations.mockRestore();
      jest.useRealTimers();
    }
  });

  test("shared transport echoes and offline input never claim durable server storage", async () => {
    FakeWebSocket.acknowledge = false;
    localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "no");
    const f = await sharedFixture();
    await f.session.ensureDraft();
    await Bun.sleep(0);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(f.session.shared()!.doc));
    afterSchedulerStall(() => f.setCurrent({ ...f.current(), body: "Unpersisted shared input" }));
    await Bun.sleep(0);
    const socket = FakeWebSocket.instances.find((socket) => socket.url.includes("/document/socket"))!;
    const payload = socket.sent.findLast((packet) => packet.type === "syncPublish")?.payload?.payload;
    if (!payload) throw new Error("Missing local publication");
    expect(f.session.shared()?.provider.hasUnsentChanges()).toBe(true);
    expect(f.session.status()).toBe("saving");
    expect(f.session.saveStatus()).toBe("pending");
    // A transport echo lacks the cursor that proves broker retention.
    socket.message({ type: "syncPush", payload: { docId: DRAFT_ID, generation: "1", updates: [{ generation: "1", payload }] } });
    await Bun.sleep(0);
    expect(f.session.shared()?.provider.hasUnsentChanges()).toBe(false);
    expect(f.session.status()).not.toBe("saved");
    expect(f.session.saveStatus()).toBe("pending");
    const vector = Y.encodeStateVector(peer);
    peer.getText("codemirror").insert(0, "Peer ");
    socket.message({
      type: "syncPush",
      payload: {
        docId: DRAFT_ID,
        generation: "1",
        updates: [
          {
            generation: "1",
            cursor: "s6t.fixture.2",
            originPeerId: "other",
            payload: encoding.toBase64(Y.encodeStateAsUpdate(peer, vector)),
          },
        ],
      },
    });
    peer.destroy();
    await Bun.sleep(0);
    expect(f.session.status()).not.toBe("saved");
    expect(f.session.saveStatus()).toBe("pending");
    // Only the retained ack covering this person's latest input clears pending.
    socket.message({
      type: "syncPush",
      payload: {
        docId: DRAFT_ID,
        generation: "1",
        updates: [{ generation: "1", cursor: "s6t.fixture.3", originPeerId: "peer1", payload }],
      },
    });
    await Bun.sleep(0);
    expect(f.session.status()).toBe("saved");
    expect(f.session.saveStatus()).toBe("saved");
    expect(requests.some((request) => request.url.endsWith("/snapshot"))).toBe(false);
    socket.close(1006);
    f.setCurrent({ ...f.current(), body: "Offline input" });
    await Bun.sleep(0);
    expect(f.session.status()).not.toBe("saved");
    expect(f.session.saveStatus()).toBe("pending");
  });

  test.each(["initialize", "save", "materialize-initialize", "materialize-save"])(
    "shared %s 401 keeps the sign-in action through client errors and later state updates",
    async (phase) => {
      localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "no");
      const initializing = phase.endsWith("initialize");
      const f = await sharedFixture(phase.startsWith("materialize"), initializing);
      if (phase.startsWith("materialize")) {
        f.setCurrent({ ...f.current(), body: "Materializing input" });
        expect(await f.session.persist()).toBeNull();
        expect(f.session.materializedLeasePending()).toBe(false);
      } else {
        await f.session.ensureDraft();
        if (!initializing) {
          f.setCurrent({ ...f.current(), body: "Pending shared input" });
          await Bun.sleep(0); // Deliver the publication echo before requesting its snapshot.
          expect(await f.session.persist()).toBeNull();
        }
      }
      expect({
        authenticationRequired: f.session.authenticationRequired(),
        status: f.session.status(),
        message: f.session.statusMessage(),
      }).toEqual({ authenticationRequired: true, status: "readonly", message: SIGN_IN_EXPIRED });
      if (initializing) {
        if (!phase.startsWith("materialize")) {
          await f.session.prepareSignIn(); // Unchanged SSR content already exists on the server.
          f.setCurrent({ ...f.current(), body: "Input without a shared client" });
        }
        await expect(f.session.prepareSignIn()).rejects.toThrow();
      }
      const before = requests.length;
      await f.session.resumeCurrentLease();
      expect(await f.session.persist()).toBeNull();
      expect(requests).toHaveLength(before);
    },
  );

  test.each(["tab-only", "remembered", "storage-failed"])(
    "shared sign-in preparation uses reload-safe document storage: %s",
    async (mode) => {
      FakeWebSocket.acknowledge = "echo";
      const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockResolvedValue([]);
      localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, mode === "tab-only" ? "no" : "yes");
      let stored: Uint8Array | null = null;
      const write = Promise.withResolvers<void>();
      const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize, signal) => {
        const authorization = await authorize(signal ?? new AbortController().signal);
        return {
          authorization,
          state: stored,
          baseCursor: "s6t.fixture.1",
          session: {
            signal: new AbortController().signal,
            load: async () => stored,
            loadPending: async () => (stored ? { state: stored, baseCursor: "s6t.fixture.1" } : null),
            save: async (bytes) => {
              await write.promise;
              if (mode === "storage-failed") throw new Error("Device storage full");
              stored = bytes.slice();
              return stored;
            },
            acknowledgeSnapshot: async () => false,
            forget: async () => {},
            close: () => {},
          },
        };
      });
      try {
        const f = await sharedFixture();
        await f.session.ensureDraft();
        f.setCurrent({ ...f.current(), body: "Only on this device" });
        await Bun.sleep(0);
        expect(f.session.saveStatus()).toBe("pending");
        expect(await f.session.persist()).toBeNull();
        expect(sharedSignInState(f)).toEqual({
          opened: true,
          snapshotRequested: true,
          authenticationRequired: true,
          status: "readonly",
          message: SIGN_IN_EXPIRED,
        });
        if (mode === "tab-only") {
          await expect(f.session.prepareSignIn()).rejects.toThrow();
          expect(offline).not.toHaveBeenCalled();
        } else {
          let finished = false;
          const preparing = f.session.prepareSignIn().finally(() => {
            finished = true;
          });
          const outcome = preparing.then(
            () => "ready",
            () => "blocked",
          );
          await Bun.sleep(0);
          expect(finished).toBe(false); // A queued write is not yet a reload guarantee.
          write.resolve();
          expect(await outcome).toBe(mode === "remembered" ? "ready" : "blocked");
          expect(f.session.saveStatus()).toBe(mode === "remembered" ? "local" : "pending");
          if (mode === "remembered") {
            await f.close();
            const reloaded = await sharedFixture();
            await reloaded.session.ensureDraft();
            expect(reloaded.current().body).toBe("Only on this device");
          }
        }
        expect(openMailUserDraftStorage(localStorage, "Usr001").getItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID))).toBeNull();
      } finally {
        write.resolve();
        await closeSharedFixtures();
        offline.mockRestore();
        generations.mockRestore();
      }
    },
  );

  test.each(["remembered", "tab-only"])(
    "an expired sign-in that closes the shared socket asks to sign in and keeps the typed text: %s",
    async (mode) => {
      // The server never confirms the typing: it exists only in this tab and, when remembered, on this device.
      FakeWebSocket.acknowledge = false;
      const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockResolvedValue([]);
      localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, mode === "remembered" ? "yes" : "no");
      let stored: Uint8Array | null = null;
      const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize, signal) => ({
        authorization: await authorize(signal ?? new AbortController().signal),
        state: stored,
        baseCursor: "s6t.fixture.1",
        session: {
          signal: new AbortController().signal,
          load: async () => stored,
          loadPending: async () => (stored ? { state: stored, baseCursor: "s6t.fixture.1" } : null),
          save: async (bytes) => {
            stored = bytes.slice();
            return stored;
          },
          acknowledgeSnapshot: async () => false,
          forget: async () => {},
          close: () => {},
        },
      }));
      try {
        const f = await sharedFixture();
        await f.session.ensureDraft();
        afterSchedulerStall(() => f.setCurrent({ ...f.current(), body: "Typed before the sign-in expired" }));
        await Bun.sleep(0);
        const socket = FakeWebSocket.instances.find((entry) => entry.url.includes("/document/socket"))!;
        socket.close(1008, "SESSION_EXPIRED");
        expect({
          authenticationRequired: f.session.authenticationRequired(),
          status: f.session.status(),
          message: f.session.statusMessage(),
        }).toEqual({
          authenticationRequired: true,
          status: "readonly",
          message: "Your sign-in expired. Sign in again to continue with this draft.",
        });
        // The editor hint says the same in Mail's words, not the transport's.
        expect(f.session.sharedState()?.message).toBe("Your sign-in expired. Your unsent text remains here until you sign in again.");
        expect(f.current().body).toBe("Typed before the sign-in expired");
        if (mode === "tab-only") {
          // Without device storage a reload would lose the text, so sign-in keeps the page open instead.
          await expect(f.session.prepareSignIn()).rejects.toThrow("Draft could not be saved");
          expect(f.current().body).toBe("Typed before the sign-in expired");
          return;
        }
        await f.session.prepareSignIn();
        await f.close();
        // After sign-in the page reloads: the device copy returns and the server confirms it.
        FakeWebSocket.acknowledge = true;
        const reloaded = await sharedFixture();
        await reloaded.session.ensureDraft();
        expect(reloaded.current().body).toBe("Typed before the sign-in expired");
        await waitFor(() => reloaded.session.saveStatus() === "saved");
        expect(reloaded.session.authenticationRequired()).toBe(false);
      } finally {
        await closeSharedFixtures();
        offline.mockRestore();
        generations.mockRestore();
      }
    },
  );

  test.each(["expired", "active"])("a reconnect refused while the network was down checks the sign-in: %s", async (signIn) => {
    // The server never confirmed the typing; when remembered it exists only on this device.
    FakeWebSocket.acknowledge = false;
    const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockResolvedValue([]);
    localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "yes");
    let stored: Uint8Array | null = null;
    const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize, signal) => ({
      authorization: await authorize(signal ?? new AbortController().signal),
      state: stored,
      baseCursor: "s6t.fixture.1",
      session: {
        signal: new AbortController().signal,
        load: async () => stored,
        loadPending: async () => (stored ? { state: stored, baseCursor: "s6t.fixture.1" } : null),
        save: async (bytes) => {
          stored = bytes.slice();
          return stored;
        },
        acknowledgeSnapshot: async () => false,
        forget: async () => {},
        close: () => {},
      },
    }));
    try {
      const f = await sharedFixture();
      await f.session.ensureDraft();
      afterSchedulerStall(() => f.setCurrent({ ...f.current(), body: "Typed while the network was down" }));
      await Bun.sleep(0);
      // The network drops; meanwhile the sign-in ends or stays, and the next upgrade is refused.
      browserSignIn = signIn === "expired" ? "expired" : "active";
      FakeWebSocket.refuse = true;
      FakeWebSocket.instances.find((entry) => entry.url.includes("/document/socket"))!.close(1006);
      f.session.shared()!.provider.reconnectNow();
      await waitFor(() => requests.some((request) => request.url === "/api/me/browser"));
      expect(f.current().body).toBe("Typed while the network was down");
      if (signIn === "active") {
        // Only the network was gone: the draft reconnects and the server confirms the text.
        FakeWebSocket.refuse = false;
        FakeWebSocket.acknowledge = true;
        f.session.shared()!.provider.reconnectNow();
        await waitFor(() => f.session.saveStatus() === "saved");
        expect(f.session.authenticationRequired()).toBe(false);
        return;
      }
      await waitFor(() => f.session.authenticationRequired());
      expect({
        authenticationRequired: f.session.authenticationRequired(),
        status: f.session.status(),
        message: f.session.statusMessage(),
      }).toEqual({
        authenticationRequired: true,
        status: "readonly",
        message: "Your sign-in expired. Sign in again to continue with this draft.",
      });
      await f.session.prepareSignIn();
      await f.close();
      // After sign-in the page reloads: the device copy returns and the server confirms it.
      FakeWebSocket.refuse = false;
      FakeWebSocket.acknowledge = true;
      browserSignIn = "active";
      const reloaded = await sharedFixture();
      await reloaded.session.ensureDraft();
      expect(reloaded.current().body).toBe("Typed while the network was down");
      await waitFor(() => reloaded.session.saveStatus() === "saved");
    } finally {
      await closeSharedFixtures();
      offline.mockRestore();
      generations.mockRestore();
    }
  });

  test("lost access that closes the shared socket stays read-only without a sign-in action", async () => {
    localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "no");
    const f = await sharedFixture();
    await f.session.ensureDraft();
    await Bun.sleep(0);
    FakeWebSocket.instances.find((entry) => entry.url.includes("/document/socket"))!.close(1008, "app_access_denied");
    expect({ authenticationRequired: f.session.authenticationRequired(), status: f.session.status() }).toEqual({
      authenticationRequired: false,
      status: "readonly",
    });
  });

  test.each(["saved", "pending-save"])("invalidated shared storage blocks sign-in reload: %s", async (mode) => {
    FakeWebSocket.acknowledge = "echo";
    const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockResolvedValue([]);
    localStorage.setItem(`cloud:mail:shared:Usr001:${DRAFT_ID}:1:remember`, "yes");
    const controller = new AbortController();
    const write = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    let delayWrite = false;
    const storage: { state: Uint8Array | null } = { state: null };
    const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize) => ({
      authorization: await authorize(controller.signal),
      state: storage.state,
      baseCursor: "s6t.fixture.1",
      session: {
        signal: controller.signal,
        load: async () => storage.state,
        loadPending: async () => (storage.state ? { state: storage.state, baseCursor: "s6t.fixture.1" } : null),
        save: async (bytes) => {
          const saved = bytes.slice();
          if (delayWrite) {
            writeStarted.resolve();
            await write.promise;
          }
          if (!controller.signal.aborted) storage.state = saved;
          return saved;
        },
        acknowledgeSnapshot: async () => false,
        forget: async () => {},
        close: () => controller.abort(),
      },
    }));
    try {
      const f = await sharedFixture();
      await f.session.ensureDraft();
      const client = f.session.shared()!;
      f.setCurrent({ ...f.current(), body: "Only on this device" });
      client.edit(f.current());
      expect(await client.flushLocal()).toBe(true);
      expect(storage.state).toEqual(Y.encodeStateAsUpdate(client.doc));
      expect(client.state().locallySaved).toBe(true);
      if (mode === "pending-save") {
        delayWrite = true;
        f.setCurrent({ ...f.current(), body: "More unsent input" });
        client.edit(f.current());
        await writeStarted.promise;
      }
      const unsent = f.current();
      // Invalidation deletes the saved bytes while this tab retains its unsent document.
      storage.state = null;
      controller.abort(new Error("Offline store invalidated"));
      expect(client.state()).toMatchObject({ terminal: true, dirty: true, locallySaved: false, error: true });
      // A write may already have completed before invalidation; deliver its result afterwards.
      write.resolve();
      expect(await client.flushLocal()).toBe(false);
      expect(storage.state).toBeNull();
      expect(client.state()).toMatchObject({ locallySaved: false, error: true });
      respondWith(() => Response.json({ message: "Session expired" }, { status: 401 }));
      await expect(client.retry()).rejects.toThrow("Your sign-in expired");
      expect(f.session.authenticationRequired()).toBe(true);
      expect(f.session.statusMessage()).toBe("Your sign-in expired. Sign in again to continue with this draft.");
      await expect(f.session.prepareSignIn()).rejects.toThrow("Draft could not be saved");
      expect(await client.flushLocal()).toBe(false);
      expect(client.content()).toEqual(unsent);
      expect(f.current()).toEqual(unsent);
      const leaving = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);
    } finally {
      write.resolve();
      await closeSharedFixtures();
      offline.mockRestore();
      generations.mockRestore();
    }
  });

  test("a draft that closes inside the page saves typing newer than a save in flight before it releases the lease", async () => {
    const firstSave = Promise.withResolvers<void>();
    let saves = 0;
    let serverDraft = draft(1, content("", "first@example.test"));
    respondWith(async (method, url, body) => {
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "POST") return Response.json({ ...lease, token: crypto.randomUUID() });
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "DELETE") return new Response(null, { status: 204 });
      if (url.endsWith(`/drafts/${DRAFT_ID}`) && method === "PUT") {
        saves += 1;
        if (saves === 1) await firstSave.promise;
        const next = body as { expectedRevision: number; draft: DraftEditableContent };
        if (next.expectedRevision !== serverDraft.revision)
          return Response.json({ code: "CONFLICT", message: "Draft changed" }, { status: 409 });
        serverDraft = draft(serverDraft.revision + 1, next.draft);
        return Response.json(serverDraft);
      }
      return Response.json({ code: "NOT_FOUND", message: `Unexpected ${method} ${url}` }, { status: 404 });
    });
    const { createMailDraftSession } = await import("./mail-draft-session");
    const [current, setCurrent] = createSignal(content("", "first@example.test"));
    let disposed = false;
    const session = createRoot((disposeRoot) => {
      dispose = () => {
        disposed = true;
        disposeRoot();
      };
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialDraft: draft(1, content("", "first@example.test")),
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => disposed,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await session.ensureDraft();
    setCurrent(content("First", "first@example.test"));
    void session.persist();
    await waitFor(() => saves === 1);
    // The person types on and the conversation changes while the first save is still on its way.
    setCurrent(content("LATEST", "first@example.test"));
    dispose();
    firstSave.resolve();
    await waitFor(() => requests.some((request) => request.method === "DELETE"));

    const puts = requests
      .filter((request) => request.method === "PUT")
      .map((request) => (request.body as { draft: DraftEditableContent }).draft.body);
    expect(puts).toEqual(["First", "LATEST"]);
    expect(serverDraft.body).toBe("LATEST");
    expect(serverDraft.revision).toBe(3);
    const order = requests.map((request) => request.method);
    expect(order.lastIndexOf("PUT")).toBeLessThan(order.indexOf("DELETE"));
  });

  test("a send after a lost save response stores the current recipients and text before it uses the draft", async () => {
    // The first save reached the server, but its response was lost, so the browser still has no draft.
    // The own-key retry returns the original stored snapshot with no creationOutcome (same as REST).
    const stored = { ...draft(1, content("First meaningful edit", "first@example.test")), creationOutcome: undefined };
    respondWith((method, url, body) => {
      if (url.endsWith("/draft-seeds/materialize")) return Response.json(stored);
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "POST") return Response.json({ ...lease, token: crypto.randomUUID() });
      if (url.endsWith(`/drafts/${DRAFT_ID}`) && method === "PUT") {
        const next = body as { expectedRevision: number; draft: DraftEditableContent };
        return Response.json(draft(next.expectedRevision + 1, next.draft));
      }
      return Response.json({ code: "NOT_FOUND", message: `Unexpected ${method} ${url}` }, { status: 404 });
    });
    const { createMailDraftSession } = await import("./mail-draft-session");
    const [current, setCurrent] = createSignal(content("First meaningful edit", "first@example.test"));
    const editingGaps: boolean[] = [];
    const session = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      const session = createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialSeed: seed,
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => false,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
      createRenderEffect(() => editingGaps.push(Boolean(session.draft()) && !session.lease() && !session.materializedLeasePending()));
      return session;
    });

    // Before the next autosave, the user changes the recipient and the text, then selects Send.
    setCurrent(content("Final text", "second@example.test"));
    const saved = await session.persist();

    expect(editingGaps).not.toContain(true);
    expect(saved?.revision).toBe(2);
    expect(saved?.body).toBe("Final text");
    expect(saved?.to).toEqual([{ name: null, address: "second@example.test" }]);
    expect(requests.find((request) => request.method === "PUT")?.body).toEqual({
      expectedRevision: 1,
      draft: content("Final text", "second@example.test"),
    });
  });

  test("a change of the draft's conversation or of its mailbox checks the draft and its lease, other conversations do not", async () => {
    const reply = { ...draft(3, content("Reply", "first@example.test")), conversationId: "Conv01", intent: "reply" as const };
    respondWith((method, url) => {
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "POST") return Response.json({ ...lease, token: crypto.randomUUID() });
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "PUT") return Response.json({ ...lease, token: crypto.randomUUID() });
      if (url.endsWith(`/drafts/${DRAFT_ID}`) && method === "GET") return Response.json(reply);
      return Response.json({ code: "NOT_FOUND", message: `Unexpected ${method} ${url}` }, { status: 404 });
    });
    const { createMailDraftSession } = await import("./mail-draft-session");
    const [current, setCurrent] = createSignal(content("Reply", "first@example.test"));
    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialDraft: reply,
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => false,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await Bun.sleep(20);
    const socket = FakeWebSocket.instances.at(-1)!;
    socket.open();
    expect(socket.url).toBe("ws://localhost/api/mail/live");
    expect(socket.sent).toEqual([{ t: "sub", id: "1", channel: "mailbox", scope: { mailbox: MAILBOX_ID } }]);
    socket.message({ t: "ready", id: "1", cursor: "s6t.mail.4" });

    const checks = () => requests.filter((request) => request.method === "GET" && request.url.endsWith(`/drafts/${DRAFT_ID}`)).length;
    const heartbeats = () => requests.filter((request) => request.method === "PUT" && request.url.endsWith("/lease")).length;
    await Bun.sleep(20);
    expect({ checks: checks(), heartbeats: heartbeats() }).toEqual({ checks: 0, heartbeats: 0 });

    socket.message({ t: "event", id: "1", cursor: "s6t.mail.5", data: { conversationId: "Conv02" } });
    await Bun.sleep(20);
    expect({ checks: checks(), heartbeats: heartbeats() }).toEqual({ checks: 0, heartbeats: 0 });

    socket.message({ t: "event", id: "1", cursor: "s6t.mail.6", data: { conversationId: "Conv01" } });
    await Bun.sleep(20);
    expect({ checks: checks(), heartbeats: heartbeats() }).toEqual({ checks: 1, heartbeats: 0 });

    socket.message({ t: "event", id: "1", cursor: "s6t.mail.7", data: { conversationId: null } });
    await Bun.sleep(20);
    expect({ checks: checks(), heartbeats: heartbeats() }).toEqual({ checks: 2, heartbeats: 0 });
  });

  test("expired authentication preserves the journal and stops automatic lease retries", async () => {
    let expired = false;
    respondWith((method, url) => {
      if (expired) return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
      if (url.endsWith("/lease") && method === "POST") return Response.json({ ...lease, token: "lease-token" });
      return Response.json({}, { status: 404 });
    });
    const { createMailDraftSession } = await import("./mail-draft-session");
    const [current, setCurrent] = createSignal(content("Saved", "first@example.test"));
    const session = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialDraft: draft(3, current()),
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => false,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await session.ensureDraft();
    setCurrent(content("Unsaved text", "first@example.test"));
    expired = true;
    await session.resumeCurrentLease();
    expect(session.statusMessage()).toBe("Your sign-in expired. Sign in again to continue with this draft.");
    expect(session.status()).toBe("readonly");
    expect(
      JSON.parse(openMailUserDraftStorage(localStorage, "Usr001").getItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID))!).content.body,
    ).toBe("Unsaved text");
    const before = requests.length;
    await session.resumeCurrentLease();
    expect(requests).toHaveLength(before);
  });

  test("sign-in recovery stores edits before a seed has a server draft", async () => {
    respondWith(() => Response.json({ code: "UNAUTHORIZED" }, { status: 401 }));
    const { createMailDraftSession } = await import("./mail-draft-session");
    const { readMailDraftSeed } = await import("./mail-draft-seed-store");
    const [current, setCurrent] = createSignal(content("Unsaved seed text", "first@example.test"));
    const session = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialSeed: seed,
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => false,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await session.persist();
    expect(session.authenticationRequired()).toBe(true);
    expect(session.draft()).toBeNull();
    await session.prepareSignIn();
    expect(readMailDraftSeed(openMailUserDraftStorage(localStorage, "Usr001"), MAILBOX_ID, seed.id)?.content).toEqual(seed.content);
    expect(JSON.parse(openMailUserDraftStorage(localStorage, "Usr001").getItem(mailDraftJournalKey(MAILBOX_ID, seed.id))!).content).toEqual(
      current(),
    );
    expect(localStorage.getItem(mailDraftJournalKey(MAILBOX_ID, seed.id))).toBeNull();
    expect(readMailDraftSeed(localStorage, MAILBOX_ID, seed.id)).toBeNull();
    // happy-dom's Storage proxy ignores assigned methods, so a spy would never run; only a defined property replaces one.
    const write = localStorage.setItem;
    const replaceWrite = (value: Storage["setItem"]) =>
      Object.defineProperty(localStorage, "setItem", { configurable: true, writable: true, value });
    replaceWrite(() => {
      throw new Error("Storage full");
    });
    try {
      await expect(session.prepareSignIn()).rejects.toThrow("Storage full");
    } finally {
      replaceWrite(write);
    }
    localStorage.setItem("cloud:user-epoch:Usr001", "ended");
    await expect(session.prepareSignIn()).rejects.toThrow("This browser session ended");
  });

  test("a late successful save cannot hide expired sign-in or discard newer journal text", async () => {
    const pending = Promise.withResolvers<Response>();
    respondWith((method, url) => {
      if (url.endsWith("/lease") && method === "GET") return Response.json(null);
      if (url.endsWith("/lease"))
        return method === "POST"
          ? Response.json({ ...lease, token: "lease-token" })
          : Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
      return pending.promise;
    });
    const { createMailDraftSession } = await import("./mail-draft-session");
    const [current, setCurrent] = createSignal(content("Saved", "first@example.test"));
    const session = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialDraft: draft(3, current()),
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => false,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await session.ensureDraft();
    setCurrent(content("Saving", "first@example.test"));
    const saving = session.persist();
    for (let i = 0; i < 100 && !requests.some((r) => r.method === "PUT" && !r.url.endsWith("/lease")); i++) await Bun.sleep(1);
    setCurrent(content("Newer text", "first@example.test"));
    await session.resumeCurrentLease();
    let ready = false;
    const prepare = session.prepareSignIn().then(() => {
      ready = true;
    });
    await Bun.sleep(1);
    expect(ready).toBe(false);
    pending.resolve(Response.json(draft(4, content("Saving", "first@example.test"))));
    await saving;
    await prepare;
    expect(ready).toBe(true);
    expect(session.status()).toBe("readonly");
    expect(session.statusMessage()).toBe("Your sign-in expired. Sign in again to continue with this draft.");
    expect(session.authenticationRequired()).toBe(true);
    expect(JSON.parse(openMailUserDraftStorage(localStorage, "Usr001").getItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID))!)).toMatchObject({
      revision: 4,
      content: current(),
    });
  });

  test("a lease failure followed by lifecycle 401 keeps the sign-in action", async () => {
    respondWith((_method, url) =>
      Response.json({ code: url.endsWith("/lease") ? "FORBIDDEN" : "UNAUTHORIZED" }, { status: url.endsWith("/lease") ? 403 : 401 }),
    );
    const { createMailDraftSession } = await import("./mail-draft-session");
    const session = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialDraft: draft(3, content("Saved", "first@example.test")),
        hasVerifiedIdentity: () => true,
        content: () => content("Saved", "first@example.test"),
        applyDraftContent: () => undefined,
        isDisposed: () => false,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await session.ensureDraft();
    await session.acquireLease(session.draft()!);
    expect(session.authenticationRequired()).toBe(true);
    expect(session.status()).toBe("readonly");
    expect(session.statusMessage()).toBe("Your sign-in expired. Sign in again to continue with this draft.");
  });

  test("an offline composer retains its lease and reconnects without a live update", async () => {
    let reachable = true;
    respondWith((method, url) => {
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "POST") return Response.json({ ...lease, token: crypto.randomUUID() });
      if (url.endsWith(`/drafts/${DRAFT_ID}/lease`) && method === "PUT") {
        if (!reachable) throw new TypeError("Failed to fetch");
        return Response.json({ ...lease, token: crypto.randomUUID() });
      }
      return Response.json({ code: "NOT_FOUND", message: `Unexpected ${method} ${url}` }, { status: 404 });
    });
    // Lease timers run a thousand times faster: the 10-second heartbeat takes 10 milliseconds.
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((run: () => void, delay = 0) => originalSetTimeout(run, delay / 1_000)) as typeof setTimeout;
    try {
      const { createMailDraftSession } = await import("./mail-draft-session");
      const [current, setCurrent] = createSignal(content("Offer text", "first@example.test"));
      const session = createRoot((disposeRoot) => {
        dispose = disposeRoot;
        return createMailDraftSession({
          mailboxId: MAILBOX_ID,
          currentActor: { kind: "user", id: "Usr001" },
          initialDraft: draft(3, content("Offer text", "first@example.test")),
          hasVerifiedIdentity: () => true,
          content: current,
          applyDraftContent: setCurrent,
          isDisposed: () => false,
          onRecovered: () => undefined,
          onMaterialized: () => undefined,
          locale: () => "en",
        });
      });
      const until = async (condition: () => boolean) => {
        for (let waited = 0; !condition() && waited < 2_000; waited += 5) await Bun.sleep(5);
        expect(condition()).toBe(true);
      };
      await until(() => session.status() === "saved");
      await session.acquireLease(session.draft()!);

      reachable = false;
      await until(() => session.status() === "local");
      expect(session.lease()).not.toBeNull();

      reachable = true;
      await until(() => session.status() === "saved");
      expect(session.statusMessage()).toBe("");
      expect(session.lease()).not.toBeNull();
      // No live socket ever opened: the lease recovered on its own.
      expect(FakeWebSocket.instances.flatMap((socket) => socket.sent)).toEqual([]);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });
  test("closing while the first save creates a draft with a lock adds what was typed since", async () => {
    const { createMailDraftSession } = await import("./mail-draft-session");
    const creating = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const bodies: string[] = [];
    respondWith(async (method, url, body) => {
      if (url.endsWith("/materialize")) {
        reached.resolve();
        await creating.promise;
        return Response.json(draft(1, (body as { draft: DraftEditableContent }).draft));
      }
      if (method === "PUT") {
        const next = body as { expectedRevision: number; draft: DraftEditableContent };
        bodies.push(next.draft.body);
        return Response.json(draft(next.expectedRevision + 1, next.draft));
      }
      return Response.json(null);
    });
    const [current, setCurrent] = createSignal(content("", "first@example.test"));
    let disposed = false;
    const session = createRoot((disposeRoot) => {
      dispose = () => {
        disposed = true;
        disposeRoot();
      };
      return createMailDraftSession({
        mailboxId: MAILBOX_ID,
        currentActor: { kind: "user", id: "Usr001" },
        initialSeed: seed,
        hasVerifiedIdentity: () => true,
        content: current,
        applyDraftContent: setCurrent,
        isDisposed: () => disposed,
        onRecovered: () => undefined,
        onMaterialized: () => undefined,
        locale: () => "en",
      });
    });
    await session.ensureDraft();
    setCurrent(content("First words", "first@example.test"));
    void session.persist();
    await reached.promise;
    setCurrent(content("First words and the rest", "first@example.test"));
    dispose();
    creating.resolve();
    await waitFor(() => bodies.length > 0);
    expect(bodies).toEqual(["First words and the rest"]);
  });

  describe("own write treated as foreign", () => {
    const flush = async () => {
      for (let i = 0; i < 60; i++) await Promise.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms);
      await flush();
    };
    let closingSessions: Promise<void>[];
    let sessionDisposers: Array<() => void>;
    let leaseExits: Array<{ token: string; resolve: () => void }>;
    const finishSessions = async () => {
      dispose();
      let deadline: ReturnType<typeof setRealTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all(closingSessions),
          new Promise<never>((_resolve, reject) => {
            deadline = setRealTimeout(() => reject(new Error("Draft fixture cleanup did not release its lease")), 3_000);
          }),
        ]);
      } finally {
        clearRealTimeout(deadline);
      }
    };
    let restoreRandom = () => {};
    beforeEach(() => {
      closingSessions = [];
      sessionDisposers = [];
      leaseExits = [];
      onLeaseRelease = (token) => {
        const index = leaseExits.findIndex((exit) => exit.token === token);
        if (index >= 0) leaseExits.splice(index, 1)[0]!.resolve();
      };
      const random = spyOn(Math, "random").mockReturnValue(0.5);
      restoreRandom = () => random.mockRestore();
      jest.useFakeTimers();
      setSystemTime(Date.parse(now));
    });
    afterEach(async () => {
      // Close-time retries must be able to run even if an assertion interrupted the test clock.
      jest.useRealTimers();
      try {
        await finishSessions();
      } finally {
        restoreRandom();
      }
    });

    const mountSession = async (
      initial: MailDraft = { ...draft(3, content("Local text", "ada@example.test")), conversationId: "Conv01" },
      writing = true,
    ) => {
      const { createMailDraftSession } = await import("./mail-draft-session");
      const [current, setCurrent] = createSignal<DraftEditableContent>({
        ...content(initial.body, initial.to[0]!.address),
        signatureTemplateId: initial.signatureTemplateId,
      });
      const trace: Array<{ status: string; message: string; conflict: unknown }> = [];
      let disposed = false;
      const session = createRoot((disposeRoot) => {
        sessionDisposers.push(() => {
          if (disposed) return;
          disposed = true;
          const token = session.lease()?.token;
          if (token) {
            const exited = Promise.withResolvers<void>();
            leaseExits.push({ token, resolve: () => exited.resolve() });
            closingSessions.push(exited.promise);
          }
          disposeRoot();
        });
        dispose = () => sessionDisposers.forEach((close) => close());
        const session = createMailDraftSession({
          mailboxId: MAILBOX_ID,
          currentActor: { kind: "user", id: "Usr001" },
          initialDraft: initial,
          hasVerifiedIdentity: () => true,
          content: current,
          applyDraftContent: setCurrent,
          isDisposed: () => disposed,
          onRecovered: () => undefined,
          onMaterialized: () => undefined,
          locale: () => "en",
        });
        createRenderEffect(() =>
          trace.push({ status: session.status(), message: session.statusMessage(), conflict: session.leaseConflict() }),
        );
        return session;
      });
      await flush();
      if (writing) {
        void session.acquireLease(initial);
        await flush();
      }
      return { session, current, setCurrent, trace };
    };
    let heartbeatAnswers: Response[];
    let acquireAnswer: ((body: unknown) => Response | Promise<Response>) | undefined;
    let saveAnswer: ((body: { expectedRevision: number; draft: DraftEditableContent }) => Response | Promise<Response>) | undefined;
    let stored: MailDraft;
    let heldLease: typeof lease | null;
    let offline: boolean;
    let nextLease: number;
    beforeEach(() => {
      offline = false;
      nextLease = 0;
      heartbeatAnswers = [];
      acquireAnswer = undefined;
      saveAnswer = undefined;
      stored = { ...draft(3, content("Local text", "ada@example.test")), conversationId: "Conv01" };
      heldLease = null;
      respondWith((method, url, body) => {
        if (offline) throw new TypeError("Failed to fetch");
        if (url.endsWith("/lease")) {
          if (method === "POST") return acquireAnswer?.(body) ?? Response.json({ ...lease, token: `local-token-${++nextLease}` });
          if (method === "GET") return Response.json(heldLease);
          if (method === "PUT") {
            if (!body || typeof body !== "object" || !("token" in body) || typeof body.token !== "string")
              throw new Error("Heartbeat request is missing its lease token");
            return heartbeatAnswers.shift() ?? Response.json({ ...lease, token: body.token });
          }
          return Response.json({ ok: true });
        }
        if (method === "GET") return Response.json(stored);
        if (method === "PUT") {
          const input = body as { expectedRevision: number; draft: DraftEditableContent };
          if (saveAnswer) return saveAnswer(input);
          stored = { ...stored, ...input.draft, revision: input.expectedRevision + 1 };
          return Response.json(stored);
        }
        throw new Error(`Unexpected ${method} ${url}`);
      });
    });
    const healthy = ({ session, trace }: Awaited<ReturnType<typeof mountSession>>) => {
      expect(session.status()).toBe("saved");
      expect(session.lease()).not.toBeNull();
      expect(session.leaseConflict()).toBeNull();
      expect(trace.every((entry) => entry.conflict === null)).toBe(true);
      expect(trace.map((entry) => entry.message).join("\n")).not.toMatch(/elsewhere|another tab|another session|an anderer Stelle/);
    };
    test("lease edits stop claiming server storage during debounce and report device storage until confirmation", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Unconfirmed input" });
      await flush();
      expect(state.session.status()).not.toBe("saved");
      expect(state.session.saveStatus()).toBe("local");
      expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
      await state.session.persist();
      expect(state.session.saveStatus()).toBe("saved");
    });
    const editableThroughout = (trace: Array<{ status: string }>) => {
      expect(trace.map((entry) => entry.status)).not.toContain("preparing");
      expect(trace.map((entry) => entry.status)).not.toContain("readonly");
    };

    test("opening a draft for reading never acquires a lease", async () => {
      const state = await mountSession(undefined, false);
      expect(state.session.status()).toBe("saved");
      expect(state.session.lease()).toBeNull();
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(0);
      expect((await state.session.persist())?.id).toBe(DRAFT_ID);
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(0);
      state.setCurrent({ ...state.current(), body: "First input" });
      await state.session.persist();
      expect(state.session.lease()).not.toBeNull();
      expect(stored.body).toBe("First input");
    });

    test("closing before the first lease arrives still saves the first input", async () => {
      const state = await mountSession(undefined, false);
      const saved = Promise.withResolvers<void>();
      saveAnswer = (input) => {
        stored = { ...stored, ...input.draft, revision: input.expectedRevision + 1 };
        saved.resolve();
        return Response.json(stored);
      };
      state.setCurrent({ ...state.current(), body: "Typed and immediately closed" });
      dispose();
      await saved.promise;
      expect(stored.body).toBe("Typed and immediately closed");
    });

    test("offline typing stays editable and saves after reconnect without another writer", async () => {
      const state = await mountSession();
      offline = true;
      state.setCurrent({ ...state.current(), body: "Typed offline" });
      expect(await state.session.persist()).toBeNull();
      await advance(10_000);
      await advance(500);
      await advance(1_000);
      expect(state.session.status()).not.toBe("readonly");
      state.setCurrent({ ...state.current(), body: "Still typing offline" });
      await flush();
      expect(state.session.saveStatus()).toBe("local");
      offline = false;
      window.dispatchEvent(new Event("online"));
      expect((await state.session.persist())?.body).toBe("Still typing offline");
      expect(state.session.saveStatus()).toBe("saved");
    });

    test("offline input and another person's saved text both survive takeover and recovery", async () => {
      const state = await mountSession();
      offline = true;
      state.setCurrent({ ...state.current(), body: "My offline proposal" });
      expect(await state.session.persist()).toBeNull();
      await advance(10_000);
      await advance(500);
      await advance(1_000);
      expect(state.session.status()).not.toBe("readonly");
      stored = { ...stored, body: "Grace's saved text", revision: 4 };
      heldLease = { ...lease, own: false, holder: { ...lease.holder, id: "Usr002", displayName: "Grace Example" } };
      acquireAnswer = () => Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 });
      offline = false;
      window.dispatchEvent(new Event("online"));
      expect(await state.session.persist()).toBeNull();
      expect(state.session.leaseConflict()).toMatchObject({ lease: heldLease });
      expect(state.session.revisionConflict()).toBe(true);
      expect(state.current().body).toBe("My offline proposal");
      expect(state.session.saveStatus()).toBe("local");
      expect(stored.body).toBe("Grace's saved text");
      acquireAnswer = () => Response.json({ ...lease, token: "taken-over" });
      await state.session.acquireLease(state.session.draft()!, true);
      expect(state.session.restoreCurrentInput()).toBe(true);
      expect(state.session.localRecoveryCopies().map((copy) => copy.content.body)).toContain("Grace's saved text");
      expect((await state.session.persist())?.body).toBe("My offline proposal");
      expect(state.session.localRecoveryCopies().map((copy) => copy.content.body)).toContain("Grace's saved text");
    });

    test.each(["idle", "hidden"])("a %s editor stops renewing the writing lease", async (reason) => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Finished typing" });
      await state.session.persist();
      if (reason === "hidden") {
        Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => "hidden" });
        dom.document.dispatchEvent(new Event("visibilitychange"));
      }
      await advance(10_001);
      const renewals = requests.filter((r) => r.method === "PUT" && r.url.endsWith("/lease")).length;
      await advance(30_000);
      expect(requests.filter((r) => r.method === "PUT" && r.url.endsWith("/lease"))).toHaveLength(renewals);
      expect(state.session.status()).toBe("saved");
    });

    test("disposing while an acquire is pending releases the granted token exactly once", async () => {
      let grant: (() => void) | undefined;
      acquireAnswer = () =>
        new Promise<Response>((resolve) => {
          grant = () => resolve(Response.json({ ...lease, token: "disposed-token" }));
        });
      const state = await mountSession();
      expect(grant).toBeDefined();
      expect(state.session.lease()).toBeNull();

      dispose();
      grant?.();
      await flush();

      expect(requests.filter((r) => r.method === "DELETE" && r.url.endsWith(`/drafts/${DRAFT_ID}/lease`)).map((r) => r.body)).toEqual([
        { token: "disposed-token" },
      ]);
    });

    test("own lease expired while the tab was hidden silently acquires again", async () => {
      const state = await mountSession();
      state.trace.length = 0;
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      healthy(state);
      editableThroughout(state.trace);
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(2);
    });

    test("BFCache restore resumes after a pending silent re-acquire is cancelled", async () => {
      const state = await mountSession();
      let grant: (() => void) | undefined;
      acquireAnswer = () =>
        new Promise<Response>((resolve) => {
          grant = () => resolve(Response.json({ ...lease, token: "cancelled-token" }));
        });
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      expect(grant).toBeDefined();
      for (const type of ["pagehide", "pageshow"]) {
        const event = new Event(type);
        Object.defineProperty(event, "persisted", { value: true });
        window.dispatchEvent(event);
      }
      await flush();
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(2);
      acquireAnswer = () => Response.json({ ...lease, token: "resumed-token" });
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      grant?.();
      await flush();

      healthy(state);
      expect(state.session.lease()?.token).toBe("resumed-token");
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(3);
      expect(requests.filter((r) => r.method === "DELETE").map((r) => r.body)).toEqual([{ token: "cancelled-token" }]);
      const heartbeats = requests.filter((r) => r.method === "PUT" && r.url.endsWith("/lease")).length;
      await advance(10_000);
      expect(requests.filter((r) => r.method === "PUT" && r.url.endsWith("/lease"))).toHaveLength(heartbeats);
      healthy(state);
    });

    test("BFCache return after inactivity stays editable without reserving the draft", async () => {
      const state = await mountSession();
      await advance(40_000);
      const acquisitions = requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease")).length;
      for (const type of ["pagehide", "pageshow"]) {
        const event = new Event(type);
        Object.defineProperty(event, "persisted", { value: true });
        window.dispatchEvent(event);
      }
      await flush();
      expect(state.session.status()).toBe("saved");
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(acquisitions);
      state.setCurrent({ ...state.current(), body: "After returning" });
      expect((await state.session.persist())?.body).toBe("After returning");
    });

    test("reconnecting an idle saved editor does not acquire or renew a lease", async () => {
      const state = await mountSession();
      heartbeatAnswers.push(Response.json({}, { status: 503 }), Response.json({}, { status: 503 }), Response.json({}, { status: 503 }));
      await advance(10_000);
      await advance(500);
      await advance(1_000);
      expect(state.session.status()).toBe("local");
      const writes = requests.filter((r) => r.url.endsWith("/lease") && ["POST", "PUT"].includes(r.method)).length;
      await advance(40_000);
      expect(requests.filter((r) => r.url.endsWith("/lease") && ["POST", "PUT"].includes(r.method))).toHaveLength(writes);
      expect(state.session.status()).toBe("saved");
    });

    test("new typing after idle revalidates the lease even when the client clock moves backwards", async () => {
      const state = await mountSession();
      await advance(10_000);
      await advance(30_000);
      setSystemTime(new Date("2026-10-04T09:00:00.000Z"));
      const acquisitions = requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease")).length;
      state.setCurrent({ ...state.current(), body: "New typing after idle" });
      await state.session.persist();
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(acquisitions + 1);
    });

    test("an idle saved reader reports an occupied draft without claiming unsaved input was taken over", async () => {
      const state = await mountSession();
      await advance(40_000);
      heldLease = { ...lease, own: false, holder: { ...lease.holder, id: "Usr002" } };
      await state.session.resumeCurrentLease();
      expect(state.session.leaseConflict()?.reason).toBe("occupied");
      expect(state.session.revisionConflict()).toBe(false);
    });

    test("an internal TypeError is a visible save error rather than an offline status", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Input awaiting hashing" });
      const hash = spyOn(cryptoUtils.common, "hash").mockRejectedValue(new TypeError("Hashing failed"));
      try {
        expect(await state.session.persist()).toBeNull();
        expect(state.session.status()).toBe("error");
        expect(state.session.statusMessage()).toBe("Hashing failed");
      } finally {
        hash.mockRestore();
      }
    });

    test("a live echo during a silent re-acquire waits for it instead of orphaning the granted lease", async () => {
      const state = await mountSession();
      state.trace.length = 0;
      // The fake server grants each acquire; a granted lease whose token never reached the tab still blocks the next.
      let serverToken: string | null = null;
      let grant: (() => void) | undefined;
      acquireAnswer = () => {
        if (serverToken) return Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 });
        serverToken = "regained-token";
        return new Promise<Response>((resolve) => {
          grant = () => resolve(Response.json({ ...lease, token: "regained-token" }));
        });
      };
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      const socket = FakeWebSocket.instances.at(-1)!;
      socket.open();
      socket.message({ t: "ready", id: "1", cursor: "s6t.mail.4" });
      await advance(10_000);
      expect(grant).toBeDefined();
      socket.message({ t: "event", id: "1", cursor: "s6t.mail.5", data: { conversationId: "Conv01" } });
      await flush();
      grant?.();
      await flush();
      healthy(state);
      editableThroughout(state.trace);
      expect(state.session.lease()?.token).toBe("regained-token");
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(2);
    });

    test("a re-acquire whose granted answer was lost gets its own lease back on retry", async () => {
      const state = await mountSession();
      state.trace.length = 0;
      // The fake server keeps the editor id of the lease it granted, like the lease service.
      const grants: Array<{ editorId: unknown; token: string }> = [];
      acquireAnswer = (body) => {
        const editorId = (body as { editorId?: unknown } | null)?.editorId;
        const granted = grants[0];
        if (granted) {
          return granted.editorId === editorId
            ? Response.json({ ...lease, token: granted.token })
            : Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 });
        }
        grants.push({ editorId, token: "granted-token" });
        throw new TypeError("Failed to fetch");
      };
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      await advance(2_000);
      healthy(state);
      expect(state.session.lease()?.token).toBe("granted-token");
      expect(typeof grants[0]?.editorId).toBe("string");
    });

    test.each([
      ["busy lease state", 409, "DRAFT_LEASE_BUSY"],
      ["temporary server failure", 503, "INTERNAL"],
    ])("heartbeat retries %s without a lease dialog", async (_name, status, code) => {
      const state = await mountSession();
      state.trace.length = 0;
      heartbeatAnswers.push(Response.json({ code }, { status }));
      await advance(10_000);
      await advance(2_000);
      healthy(state);
      editableThroughout(state.trace);
      expect(requests.filter((r) => r.method === "PUT" && r.url.endsWith("/lease"))).toHaveLength(2);
    });

    test("live callbacks keep their session's request owner across fixture replacement", async () => {
      const state = await mountSession();
      await state.session.ensureDraft();
      const socket = FakeWebSocket.instances.at(-1)!;
      socket.open();
      socket.message({ t: "ready", id: "1", cursor: "s6t.mail.4" });
      await flush();
      const previous = fixture;
      const previousFetch = globalThis.fetch;
      const handler = jest.fn(() => Response.json(stored));
      const following: Fixture = { id: previous.id + 1, closed: false, requests: [] };
      try {
        previous.closed = true;
        fixture = following;
        respondWith(handler);
        socket.message({ t: "event", id: "1", cursor: "s6t.mail.5", data: { conversationId: null } });
        await flush();
        expect(lateRequests).toContain(
          `Fixture ${previous.id}: GET /api/mail/mailboxes/${MAILBOX_ID}/drafts/${DRAFT_ID} after fixture completion (server fixture ${following.id})`,
        );
        expect(handler).not.toHaveBeenCalled();
        expect(following.requests).toEqual([]);
      } finally {
        fixture = previous;
        previous.closed = false;
        globalThis.fetch = previousFetch;
        lateRequests.length = 0;
      }
    });

    test("reload shares its person's lease without waiting for the predecessor's release", async () => {
      acquireAnswer = () => Response.json({ ...lease, token: "same-person-token" });
      const state = await mountSession();
      expect(state.session.lease()?.token).toBe("same-person-token");
      const socket = FakeWebSocket.instances.at(-1)!;
      socket.open();
      socket.message({ t: "ready", id: "1", cursor: "s6t.mail.4" });
      socket.message({ t: "event", id: "1", cursor: "s6t.mail.5", data: { conversationId: null } });
      await flush();
      healthy(state);
      expect(state.trace.map((entry) => entry.status)).not.toContain("readonly");
      expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    });

    test("live echo of an own save stays quiet for mailbox and conversation events, including a pending save", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Own saved text" });
      await state.session.persist();
      state.trace.length = 0;
      const socket = FakeWebSocket.instances.at(-1)!;
      socket.open();
      socket.message({ t: "ready", id: "1", cursor: "s6t.mail.4" });
      for (const [cursor, conversationId] of [
        ["s6t.mail.5", null],
        ["s6t.mail.6", "Conv01"],
      ] as const) {
        socket.message({ t: "event", id: "1", cursor, data: { conversationId } });
        await flush();
      }
      healthy(state);
      editableThroughout(state.trace);
      const putStarted = Promise.withResolvers<(response: Response) => void>();
      saveAnswer = () =>
        new Promise<Response>((resolve) => {
          putStarted.resolve(resolve);
        });
      state.setCurrent({ ...state.current(), body: "Still typing" });
      const saving = state.session.persist();
      // The PUT starts only after native SHA-256 hashing, which flushing timers and microtasks does not finish.
      const completeSave = await putStarted.promise;
      expect(state.session.status()).toBe("saving");
      socket.message({ t: "event", id: "1", cursor: "s6t.mail.7", data: { conversationId: null } });
      await flush();
      expect(state.session.status()).toBe("saving");
      completeSave(Response.json({ ...stored, ...state.current(), revision: 5 }));
      await saving;
      healthy(state);
      editableThroughout(state.trace);
    });

    test.each(["timeout", "network"])("a lost PUT answer (%s) is confirmed before newer typing is saved", async (failure) => {
      if (failure === "network") jest.useRealTimers();
      const state = await mountSession();
      const writes: Array<{ expectedRevision: number; draft: DraftEditableContent }> = [];
      let loseAnswer = true;
      saveAnswer = (input) => {
        writes.push(input);
        const same = input.draft.body === stored.body && input.draft.subject === stored.subject;
        if (!same && input.expectedRevision !== stored.revision)
          return Response.json({ code: "CONFLICT", message: "Draft changed" }, { status: 409 });
        if (!same) stored = { ...stored, ...input.draft, revision: stored.revision + 1 };
        if (loseAnswer) {
          loseAnswer = false;
          if (failure === "network") throw new TypeError("Failed to fetch");
          return Response.json({ code: "INTERNAL", message: "Gateway timeout after commit" }, { status: 504 });
        }
        return Response.json(stored);
      };
      state.setCurrent({ ...state.current(), body: "Committed before timeout" });
      expect(await state.session.persist()).toBeNull();
      expect(stored.revision).toBe(4);
      state.setCurrent({ ...state.current(), body: "Latest text", subject: "Latest subject", to: [{ address: "latest@example.test" }] });
      const saved = await state.session.persist();
      expect(writes.map(({ expectedRevision, draft }) => [expectedRevision, draft.body])).toEqual([
        [3, "Committed before timeout"],
        [3, "Committed before timeout"],
        [4, "Latest text"],
      ]);
      expect(saved).toMatchObject({
        revision: 5,
        body: "Latest text",
        subject: "Latest subject",
        to: [{ address: "latest@example.test" }],
      });
      expect(state.current().body).toBe("Latest text");
      expect(state.session.revisionConflict()).toBe(false);
      healthy(state);
    });

    test("unavailable local storage does not block initialization or server persistence", async () => {
      const read = localStorage.getItem;
      Object.defineProperty(localStorage, "getItem", {
        configurable: true,
        writable: true,
        value: () => {
          throw new Error("Device storage unavailable");
        },
      });
      try {
        const state = await mountSession();
        expect(state.session.status()).toBe("saved");
        state.setCurrent({ ...state.current(), body: "Server-saved without local storage" });
        expect((await state.session.persist())?.body).toBe("Server-saved without local storage");
        expect(state.session.localCopyFailed()).toBe(true);
      } finally {
        Object.defineProperty(localStorage, "getItem", { configurable: true, writable: true, value: read });
      }
    });

    test("full local storage never blocks server autosave", async () => {
      const state = await mountSession();
      const write = localStorage.setItem;
      Object.defineProperty(localStorage, "setItem", {
        configurable: true,
        writable: true,
        value: () => {
          throw new DOMException("Full", "QuotaExceededError");
        },
      });
      try {
        state.setCurrent({ ...state.current(), body: "Large pasted message" });
        await advance(700);
        expect(["saving", "saved"]).toContain(state.session.status());
        expect((await state.session.persist())?.revision).toBe(4);
        expect(stored.body).toBe("Large pasted message");
        expect(state.session.localCopyFailed()).toBe(true);
        state.setCurrent({ ...state.current(), body: "Still typing" });
        expect((await state.session.persist())?.revision).toBe(5);
        expect(state.session.revisionConflict()).toBe(false);
      } finally {
        Object.defineProperty(localStorage, "setItem", { configurable: true, writable: true, value: write });
      }
    });

    test("cleanup failure cannot leave a committed save at an old client revision", async () => {
      const state = await mountSession();
      const remove = localStorage.removeItem;
      Object.defineProperty(localStorage, "removeItem", {
        configurable: true,
        writable: true,
        value: () => {
          throw new Error("Device cleanup unavailable");
        },
      });
      try {
        state.setCurrent({ ...state.current(), body: "First saved version" });
        expect((await state.session.persist())?.revision).toBe(4);
        state.setCurrent({ ...state.current(), body: "Next saved version" });
        expect((await state.session.persist())?.revision).toBe(5);
        expect(state.session.revisionConflict()).toBe(false);
      } finally {
        Object.defineProperty(localStorage, "removeItem", { configurable: true, writable: true, value: remove });
      }
    });

    test("reverting to confirmed text during an uncertain save survives reload", async () => {
      const state = await mountSession();
      const confirmed = state.current();
      state.setCurrent({ ...confirmed, body: "Uncertain text" });
      saveAnswer = (input) => {
        stored = { ...stored, ...input.draft, revision: 4 };
        return Response.json({ message: "Timeout" }, { status: 504 });
      };
      await state.session.persist();
      state.setCurrent(confirmed);
      await flush();
      const journal = openMailUserDraftStorage(localStorage, "Usr001").getItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID));
      expect(JSON.parse(journal!).content.body).toBe(confirmed.body);
      dispose();
      saveAnswer = undefined;
      const reopened = await mountSession();
      expect(reopened.current().body).toBe(confirmed.body);
      expect(reopened.session.revisionConflict()).toBe(false);
      expect((await reopened.session.persist())?.body).toBe(confirmed.body);
    });

    test("overlapping save requests coalesce current input behind one in-flight PUT", async () => {
      const state = await mountSession();
      const gate = Promise.withResolvers<void>();
      let active = 0,
        maximum = 0;
      const bodies: string[] = [];
      saveAnswer = async (input) => {
        active++;
        maximum = Math.max(maximum, active);
        bodies.push(input.draft.body);
        if (bodies.length === 1) await gate.promise;
        expect(input.expectedRevision).toBe(stored.revision);
        stored = { ...stored, ...input.draft, revision: stored.revision + 1 };
        active--;
        return Response.json(stored);
      };
      state.setCurrent({ ...state.current(), body: "First" });
      const saves = [state.session.persist()];
      await flush();
      for (let index = 0; index < 30; index++) {
        state.setCurrent({ ...state.current(), body: `Typing ${index}`, subject: `Subject ${index}` });
        saves.push(state.session.persist());
      }
      gate.resolve();
      await Promise.all(saves);
      expect(maximum).toBe(1);
      expect(bodies).toEqual(["First", "Typing 29"]);
      expect(stored).toMatchObject({ body: "Typing 29", subject: "Subject 29" });
      healthy(state);
    });

    test("an unconfirmed attachment revision is refreshed without replacing typed text", async () => {
      const state = await mountSession();
      stored = { ...stored, revision: 4 };
      saveAnswer = (input) => {
        if (input.expectedRevision !== stored.revision)
          return Response.json({ code: "CONFLICT", message: "Draft changed" }, { status: 409 });
        stored = { ...stored, ...input.draft, revision: 5 };
        return Response.json(stored);
      };
      state.setCurrent({ ...state.current(), body: "Typed during attachment finalization" });
      const result = await state.session.persist();
      expect(result).toMatchObject({ body: "Typed during attachment finalization", revision: 5 });
      expect(state.current().body).toBe("Typed during attachment finalization");
      expect(state.session.revisionConflict()).toBe(false);
      healthy(state);
    });

    test("reload confirms a lost save answer from its journal before saving later input", async () => {
      const initial = draft(3, content("Committed answer lost", "ada@example.test"));
      const pending = content("Typed after lost answer", "ada@example.test");
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      storage.setItem(
        mailDraftJournalKey(MAILBOX_ID, DRAFT_ID),
        JSON.stringify({
          revision: 2,
          content: pending,
          confirmedContent: content("Earlier base", "ada@example.test"),
          pendingSave: { revision: 2, content: content(initial.body, "ada@example.test") },
        }),
      );
      stored = initial;
      const state = await mountSession(initial);
      expect(state.current().body).toBe(pending.body);
      expect(state.session.revisionConflict()).toBe(false);
      expect((await state.session.persist())?.body).toBe(pending.body);
    });

    test("a non-revision conflict does not block choosing another sender", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Keep this text" });
      saveAnswer = () => Response.json({ code: "CONFLICT", message: "Sender identity is no longer available" }, { status: 409 });
      expect(await state.session.persist()).toBeNull();
      expect(state.session.revisionConflict()).toBe(false);
      saveAnswer = undefined;
      state.setCurrent({ ...state.current(), senderIdentityId: "Idn002" });
      expect((await state.session.persist())?.body).toBe("Keep this text");
    });

    test("reload resolves a still-unconfirmed save before newer journal input", async () => {
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      storage.setItem(
        mailDraftJournalKey(MAILBOX_ID, DRAFT_ID),
        JSON.stringify({
          revision: 3,
          content: content("Typing after uncertain request", "ada@example.test"),
          confirmedContent: content(stored.body, "ada@example.test"),
          pendingSave: { revision: 3, content: content("Unconfirmed request", "ada@example.test") },
        }),
      );
      const state = await mountSession();
      expect(state.session.revisionConflict()).toBe(false);
      expect((await state.session.persist())?.body).toBe("Typing after uncertain request");
      expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease")).map((r) => r.body)).toMatchObject([
        { expectedRevision: 3, draft: { body: "Unconfirmed request" } },
        { expectedRevision: 4, draft: { body: "Typing after uncertain request" } },
      ]);
    });

    test("restoring a server recovery clears the conflict fence and resumes autosave", async () => {
      const state = await mountSession();
      stored = { ...stored, body: "Peer text", revision: 4 };
      state.setCurrent({ ...state.current(), body: "Local text for recovery" });
      saveAnswer = () => Response.json({ code: "CONFLICT", message: "Draft changed" }, { status: 409 });
      expect(await state.session.persist()).toBeNull();
      expect(state.session.revisionConflict()).toBe(true);
      expect(state.session.draft()?.revision).toBe(4);
      state.setCurrent({ ...state.current(), body: "New input typed after the conflict" });
      state.session.keepCurrentRecoveryCopy();
      stored = { ...stored, body: "Restored server copy", revision: 5 };
      state.session.setDraft(stored);
      state.setCurrent(content(stored.body, "ada@example.test"));
      state.session.acceptRestoredContent();
      state.session.forgetJournal(DRAFT_ID);
      expect(state.session.localRecoveryCopies().map((copy) => copy.content.body)).toContain("New input typed after the conflict");
      saveAnswer = undefined;
      state.setCurrent({ ...state.current(), body: "Typing after recovery" });
      expect((await state.session.persist())?.body).toBe("Typing after recovery");
      expect(state.session.revisionConflict()).toBe(false);
    });

    test("explicit local recovery can save in the same conversation while preserving replaced versions", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Later local input" });
      stored = { ...stored, body: "Peer server version", revision: 4 };
      state.session.acceptMutationDraft(stored);
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      storage.setItem(
        `${mailDraftJournalKey(MAILBOX_ID, DRAFT_ID)}:editor:recovery-fixture`,
        JSON.stringify({ revision: 2, content: content("Selected older local input", "ada@example.test") }),
      );
      // A browser storage event refreshes the recovery chooser snapshot.
      window.dispatchEvent(new Event("storage"));
      const copy = state.session.localRecoveryCopies().find((copy) => copy.content.body === "Selected older local input");
      expect(copy).toBeDefined();
      expect(state.session.restoreLocalRecoveryCopy(copy!.id)).toBe(true);
      expect(state.session.revisionConflict()).toBe(false);
      expect((await state.session.persist())?.body).toBe("Selected older local input");
      expect(stored.conversationId).toBe("Conv01");
      expect(state.session.localRecoveryCopies().map((copy) => copy.content.body)).toEqual(
        expect.arrayContaining(["Later local input", "Peer server version"]),
      );
    });

    test("recovery backups deduplicate and terminal cleanup preserves other tabs' unsent input", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Local input to preserve" });
      state.session.keepCurrentRecoveryCopy();
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      const key = mailDraftJournalKey(MAILBOX_ID, DRAFT_ID);
      const copies = () => storage.keys().filter((entry) => entry.startsWith(`${key}:editor:recovery:`));
      expect(copies()).toHaveLength(2);
      state.session.keepCurrentRecoveryCopy();
      expect(copies()).toHaveLength(2);
      const other = `${mailDraftJournalKey(MAILBOX_ID, "Drf002")}:editor:other`;
      storage.setItem(other, JSON.stringify({ revision: 1, content: state.current() }));
      const peer = `${key}:editor:peer`;
      storage.setItem(peer, JSON.stringify({ revision: 3, content: content("Unsent peer input", "ada@example.test") }));
      state.session.forgetJournal(DRAFT_ID, { closed: true });
      expect(storage.keys().filter((entry) => entry === key || entry.startsWith(`${key}:editor:`))).toEqual([peer]);
      expect(storage.getItem(other)).not.toBeNull();
    });

    test("reload of a peer-closed draft retains this tab's late unsent typing", async () => {
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      const key = `${mailDraftJournalKey(MAILBOX_ID, DRAFT_ID)}:editor:offline`;
      storage.setItem(key, JSON.stringify({ revision: 3, content: content("Late offline typing", "ada@example.test") }));
      window.sessionStorage.setItem(`cloud:user:Usr001:mail:journal:${MAILBOX_ID}:${DRAFT_ID}`, key);
      stored = { ...stored, state: "sent", revision: 4, body: "Peer sent version" };
      const state = await mountSession(stored);
      await state.session.ensureDraft();
      expect(state.current().body).toBe("Late offline typing");
      expect(state.session.lifecycleTransition()?.hasUnsavedChanges).toBe(true);
      expect(state.session.status()).toBe("readonly");
      expect(await state.session.persist()).toBeNull();
      expect(requests.filter((request) => request.method === "PUT")).toEqual([]);
    });

    test("an attachment retry cannot adopt a peer's revision for this editor's older text", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "This tab's unsaved input" });
      state.session.acceptMutationDraft({ ...stored, body: "Peer's saved text", revision: 5 });
      expect(state.current().body).toBe("This tab's unsaved input");
      expect(state.session.revisionConflict()).toBe(true);
      expect(state.session.status()).toBe("error");
      expect(await state.session.persist()).toBeNull();
      expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
    });

    test("a clean editor adopts a peer version returned by a metadata mutation", async () => {
      const state = await mountSession();
      stored = { ...stored, body: "Peer saved text", revision: 4 };
      state.session.acceptMutationDraft(stored);
      expect(state.current().body).toBe("Peer saved text");
      expect(state.session.revisionConflict()).toBe(false);
      state.setCurrent({ ...state.current(), body: "New input on the peer base" });
      expect((await state.session.persist())?.revision).toBe(5);
    });

    test("a canceled intentional navigation does not disable the next unsaved-input guard", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Unsaved navigation input" });
      state.session.allowNavigation();
      const own = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(own);
      expect(own.defaultPrevented).toBe(false);
      const next = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(next);
      expect(next.defaultPrevented).toBe(true);
    });

    test("a predecessor's close-save finishes before the next attachment fixture starts", async () => {
      const predecessor = await mountSession();
      await predecessor.session.ensureDraft();
      if (!predecessor.session.lease()) await predecessor.session.acquireLease(predecessor.session.draft()!);
      const hashing = Promise.withResolvers<void>();
      const proceed = Promise.withResolvers<void>();
      const originalHash = cryptoUtils.common.hash;
      let block = true;
      const hash = spyOn(cryptoUtils.common, "hash").mockImplementation(async (...args) => {
        if (block) {
          block = false;
          hashing.resolve();
          await proceed.promise;
        }
        return originalHash(...args);
      });
      predecessor.setCurrent({ ...predecessor.current(), body: "Previous fixture's unsaved input" });
      const closing = finishSessions();
      const following = closing.then(async () => {
        // Start the next fixture with an empty server log and browser storage.
        requests.length = 0;
        stored = { ...draft(3, content("Local text", "ada@example.test")), conversationId: "Conv01" };
        localStorage.clear();
        const state = await mountSession();
        await state.session.ensureDraft();
        if (!state.session.lease()) await state.session.acquireLease(state.session.draft()!);
        return state;
      });
      try {
        await hashing.promise;
        // Request silence is not completion: hold SHA-256 across the old cleanup deadline.
        for (let round = 0; round < 4; round++) await advance(500);
        proceed.resolve();
        const state = await following;
        await predecessor.session.persist();
        state.setCurrent({ ...state.current(), body: "Typed during attachment retry" });
        state.session.acceptMutationDraft({ ...stored, revision: 4 });
        expect(state.session.revisionConflict()).toBe(false);
        expect((await state.session.persist())?.body).toBe("Typed during attachment retry");
        expect(requests.find((request) => request.method === "PUT" && !request.url.endsWith("/lease"))?.body).toMatchObject({
          expectedRevision: 4,
        });
      } finally {
        proceed.resolve();
        hash.mockRestore();
        await following;
      }
    });

    test("an attachment-only returned revision keeps newer typing saveable", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Typed during attachment retry" });
      state.session.acceptMutationDraft({ ...stored, revision: 4 });
      expect(state.session.revisionConflict()).toBe(false);
      expect((await state.session.persist())?.body).toBe("Typed during attachment retry");
      expect(requests.find((r) => r.method === "PUT" && !r.url.endsWith("/lease"))?.body).toMatchObject({ expectedRevision: 4 });
    });

    test("a resumed lease restores the revision-conflict action after BFCache or disconnection", async () => {
      const state = await mountSession();
      state.setCurrent({ ...state.current(), body: "Local unsaved input" });
      state.session.acceptMutationDraft({ ...stored, body: "Peer text", revision: 4 });
      for (const status of ["preparing", "readonly"] as const) {
        state.session.setStatus(status);
        state.session.setStatusMessage("Connection lost");
        await state.session.resumeCurrentLease();
        expect(state.session.status()).toBe("error");
        expect(state.session.statusMessage()).toContain("changed elsewhere");
        expect(state.session.revisionConflict()).toBe(true);
      }
    });

    test("reload moves its own predecessor backup instead of offering acknowledged text as recovery", async () => {
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      const oldKey = `${mailDraftJournalKey(MAILBOX_ID, DRAFT_ID)}:editor:predecessor`;
      storage.setItem(oldKey, JSON.stringify({ revision: 3, content: content(stored.body, "ada@example.test") }));
      window.sessionStorage.setItem(`cloud:user:Usr001:mail:journal:${MAILBOX_ID}:${DRAFT_ID}`, oldKey);
      const state = await mountSession();
      expect(storage.getItem(oldKey)).toBeNull();
      state.setCurrent({ ...state.current(), body: "Typed after reload" });
      await state.session.persist();
      expect(state.session.localRecoveryCopies()).toEqual([]);
    });

    test.each(["Usr001", "Usr002"])("a reading tab does not adopt holder %s's live handoff journal", async (holderId) => {
      const storage = openMailUserDraftStorage(localStorage, "Usr001");
      storage.setItem(
        mailDraftJournalKey(MAILBOX_ID, DRAFT_ID),
        JSON.stringify({ revision: 3, content: content("Other tab's pending text", "ada@example.test") }),
      );
      heldLease = { ...lease, own: holderId === "Usr001", holder: { ...lease.holder, id: holderId } };
      const state = await mountSession(undefined, false);
      expect(state.current().body).toBe(stored.body);
      expect(state.session.lease()).toBeNull();
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease"))).toHaveLength(0);
      expect(JSON.parse(storage.getItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID))!).content.body).toBe("Other tab's pending text");
    });

    test("a granted lease cannot bypass journal recovery while its native hash is pending", async () => {
      const journal = openMailUserDraftStorage(localStorage, "Usr001");
      const pending = content("Unsaved input awaiting recovery", "local@example.test");
      const key = mailDraftJournalKey(MAILBOX_ID, DRAFT_ID);
      journal.setItem(key, JSON.stringify({ revision: 1, content: pending }));
      const hashing = Promise.withResolvers<void>();
      const proceed = Promise.withResolvers<void>();
      const originalHash = cryptoUtils.common.hash;
      const hash = spyOn(cryptoUtils.common, "hash").mockImplementation(async (...args) => {
        hashing.resolve();
        await proceed.promise;
        return originalHash(...args);
      });
      try {
        const state = await mountSession();
        await hashing.promise;
        expect(state.session.lease()).not.toBeNull();
        expect(state.session.status()).toBe("preparing");
        let ready = false;
        const initialized = state.session.ensureDraft().then(() => {
          ready = true;
        });
        const saving = state.session.persist();
        await flush();
        expect(ready).toBe(false);
        expect(JSON.parse(journal.getItem(key)!).content).toEqual(pending);
        expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
        proceed.resolve();
        await initialized;
        expect(state.current()).toEqual(pending);
        expect(state.session.revisionConflict()).toBe(true);
        expect(await saving).toBeNull();
        expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
      } finally {
        proceed.resolve();
        hash.mockRestore();
      }
    });

    test("input typed before the lock answers joins this device's recovered text", async () => {
      openMailUserDraftStorage(localStorage, "Usr001").setItem(
        mailDraftJournalKey(MAILBOX_ID, DRAFT_ID),
        JSON.stringify({ revision: 3, content: content("Recovered. Local text", "ada@example.test") }),
      );
      const answered = Promise.withResolvers<void>();
      const server = globalThis.fetch;
      globalThis.fetch = Object.assign(
        async (...args: Parameters<typeof fetch>) => {
          const request = args[0] instanceof Request ? args[0] : new Request(new URL(String(args[0]), "http://localhost"), args[1]);
          if (request.method === "GET" && new URL(request.url).pathname.endsWith("/lease")) await answered.promise;
          return server(...args);
        },
        { preconnect: server.preconnect },
      );
      const state = await mountSession(undefined, false);
      expect(state.session.opening()).toBe(true);
      expect(state.session.hasUnsavedChanges()).toBe(false);
      state.setCurrent({ ...state.current(), body: "Local text, typed" });
      expect(state.session.hasUnsavedChanges()).toBe(true);
      answered.resolve();
      await state.session.ensureDraft();
      expect(state.current().body).toBe("Recovered. Local text, typed");
      expect(state.session.opening()).toBe(false);
      await state.session.persist();
      expect(stored.body).toBe("Recovered. Local text, typed");
    });

    test("another person's lock ends the opening and keeps what was typed until then", async () => {
      heldLease = { ...lease, own: false, holder: { ...lease.holder, id: "Usr002", displayName: "Grace Example" } };
      const state = await mountSession(undefined, false);
      expect({ opening: state.session.opening(), status: state.session.status() }).toEqual({ opening: false, status: "readonly" });
    });

    test("reacquiring does not reload another tab's journal over current typing", async () => {
      const state = await mountSession();
      await state.session.ensureDraft();
      state.session.setLease(null);
      const pending = content("Offline input from an older revision", "local@example.test");
      openMailUserDraftStorage(localStorage, "Usr001").setItem(
        mailDraftJournalKey(MAILBOX_ID, DRAFT_ID),
        JSON.stringify({ revision: 1, content: pending }),
      );
      expect((await state.session.persist())?.body).toBe("Local text");
      expect(state.current().body).toBe("Local text");
      expect(state.session.revisionConflict()).toBe(false);
      expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
      expect(stored.body).toBe("Local text");
    });

    test.each(["sign-in expired", "peer sent"] as const)("journal recovery preserves %s during its pending hash", async (change) => {
      openMailUserDraftStorage(localStorage, "Usr001").setItem(
        mailDraftJournalKey(MAILBOX_ID, DRAFT_ID),
        JSON.stringify({ revision: 1, content: content("Offline input", "local@example.test") }),
      );
      const hashing = Promise.withResolvers<void>();
      const proceed = Promise.withResolvers<void>();
      const originalHash = cryptoUtils.common.hash;
      const hash = spyOn(cryptoUtils.common, "hash").mockImplementation(async (...args) => {
        hashing.resolve();
        await proceed.promise;
        return originalHash(...args);
      });
      try {
        const state = await mountSession();
        await hashing.promise;
        const initialized = state.session.ensureDraft();
        respondWith(() =>
          change === "sign-in expired"
            ? Response.json({ message: "Session expired" }, { status: 401 })
            : Response.json({ ...stored, state: "sent", revision: 4 }),
        );
        const socket = FakeWebSocket.instances.at(-1)!;
        socket.open();
        socket.message({ t: "ready", id: "1", cursor: "s6t.mail.4" });
        socket.message({ t: "event", id: "1", cursor: "s6t.mail.5", data: { conversationId: "Conv01" } });
        await flush();
        expect(state.session.status()).toBe("readonly");
        const message = state.session.statusMessage();
        proceed.resolve();
        await initialized;
        expect(state.session.status()).toBe("readonly");
        expect(state.session.statusMessage()).toBe(message);
        expect(state.session.lease()).toBeNull();
        expect(state.session.authenticationRequired()).toBe(change === "sign-in expired");
        expect(Boolean(state.session.lifecycleTransition())).toBe(change === "peer sent");
        expect(state.current().body).toBe("Offline input");
        if (change === "peer sent") expect(state.session.lifecycleTransition()?.hasUnsavedChanges).toBe(true);
        await advance(1_000);
        expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
      } finally {
        proceed.resolve();
        hash.mockRestore();
      }
    });

    test("an older journal keeps newer input visible and blocks overwriting the server across reloads", async () => {
      const journal = openMailUserDraftStorage(localStorage, "Usr001");
      const pending = content("Text typed after the lost answer", "local@example.test");
      journal.setItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID), JSON.stringify({ revision: 1, content: pending }));
      for (let reload = 0; reload < 2; reload++) {
        const state = await mountSession();
        await state.session.ensureDraft();
        expect(state.current()).toEqual(pending);
        expect(state.session.revisionConflict()).toBe(true);
        expect(state.session.status()).toBe("error");
        expect(await state.session.persist()).toBeNull();
        expect(requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"))).toHaveLength(0);
        expect(JSON.parse(journal.getItem(mailDraftJournalKey(MAILBOX_ID, DRAFT_ID))!).revision).toBe(1);
        dispose();
      }
    });

    test("silent re-acquire preserves the old expectedRevision and local text for recovery-copy handling", async () => {
      const state = await mountSession();
      state.trace.length = 0;
      stored = { ...stored, body: "Foreign revision", revision: 8, recoveryCopyCount: 1 };
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      healthy(state);
      expect(state.session.draft()?.revision).toBe(3);
      saveAnswer = () =>
        Response.json({ code: "CONFLICT", message: "Draft changed; local text stored in a recovery copy" }, { status: 409 });
      state.setCurrent({ ...state.current(), body: "My next local edit" });
      expect(await state.session.persist()).toBeNull();
      expect(requests.find((r) => r.method === "PUT" && !r.url.endsWith("/lease"))?.body).toMatchObject({
        expectedRevision: 3,
        draft: { body: "My next local edit" },
      });
      expect(state.current().body).toBe("My next local edit");
      expect(state.session.draft()?.recoveryCopyCount).toBe(1);
      expect(state.session.leaseConflict()).toBeNull();
      expect(state.session.lease()).not.toBeNull();
      // The existing recovery-copy error remains editable; recovery must not hide that save result.
      expect(state.session.status()).toBe("error");
      editableThroughout(state.trace);
    });

    test("another person holding the lease opens the occupied dialog immediately", async () => {
      heldLease = { ...lease, own: false, holder: { ...lease.holder, id: "Usr002", displayName: "Grace Example" } };
      acquireAnswer = () => Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 });
      const state = await mountSession();
      expect(state.session.leaseConflict()).toEqual({ lease: heldLease, reason: "occupied" });
      expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
      const { mailDraftCollaborationCopy } = await import("./MailDraftCollaborationDialog");
      expect(mailDraftCollaborationCopy(state.session.leaseConflict()!, "en")).toMatchObject({
        title: "Grace Example is editing this draft",
        takeoverLabel: "Take over",
      });
    });

    test("a draft that the person's own program holds opens and stays editable, also after a takeover and a pause", async () => {
      const program = { kind: "service_account" as const, id: "Svc001", displayName: "Backup script", avatarHash: null };
      heldLease = { ...lease, holder: program };
      acquireAnswer = () => Response.json({ ...lease, holder: program, token: "shared-token" });
      const state = await mountSession(stored, false);
      expect(await state.session.ensureDraft()).toBeTruthy();
      expect(state.session.leaseConflict()).toBeNull();
      expect((await state.session.acquireLease(state.session.draft()!, true))?.token).toBe("shared-token");
      await advance(12_000);
      await state.session.resumeCurrentLease();
      healthy(state);
    });

    test("a same-person tab never opens an occupied dialog", async () => {
      acquireAnswer = () => Response.json({ ...lease, token: "shared-person-token" });
      const state = await mountSession();
      expect(state.session.leaseConflict()).toBeNull();
      expect(state.session.lease()?.token).toBe("shared-person-token");
      for (const ms of [250, 500, 1_000, 2_000, 4_000, 2_250]) await advance(ms);
      expect(state.session.leaseConflict()).toBeNull();
    });

    test("Take over grants the other person's occupied lease with one request", async () => {
      heldLease = { ...lease, own: false, holder: { ...lease.holder, id: "Usr002", displayName: "Grace Example" } };
      acquireAnswer = (body) =>
        (body as { takeover?: boolean }).takeover
          ? Response.json({ ...lease, token: "takeover-token" })
          : Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 });
      const state = await mountSession();
      expect(state.session.status()).toBe("readonly");
      state.session.stopHeartbeat();
      const acquired = await state.session.acquireLease(state.session.draft()!, true);
      await flush();
      expect(acquired?.token).toBe("takeover-token");
      expect(state.session.leaseConflict()).toBeNull();
      expect(requests.filter((r) => r.method === "POST" && r.url.endsWith("/lease")).map((r) => r.body)).toMatchObject([
        { takeover: false },
        { takeover: true },
      ]);
    });

    test("a heartbeat followed by Grace's live lease opens the lost dialog without grace", async () => {
      const state = await mountSession();
      heldLease = { ...lease, own: false, holder: { ...lease.holder, id: "Usr002", displayName: "Grace Example" } };
      acquireAnswer = () => Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 });
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      expect(state.session.leaseConflict()).toEqual({ lease: heldLease, reason: "lost" });
      const { mailDraftCollaborationCopy } = await import("./MailDraftCollaborationDialog");
      expect(mailDraftCollaborationCopy(state.session.leaseConflict()!, "en").takeoverLabel).toBe("Take over");
    });

    test("another device of the same person resumes without takeover or a dialog", async () => {
      const state = await mountSession();
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      expect(state.session.leaseConflict()).toBeNull();
      expect(state.session.lease()).not.toBeNull();
    });

    test("an unreadable held lease is retried without inventing another editor", async () => {
      const state = await mountSession();
      state.trace.length = 0;
      heldLease = null;
      let acquisitions = 0;
      acquireAnswer = () =>
        ++acquisitions === 1
          ? Response.json({ code: "DRAFT_LEASE_HELD" }, { status: 409 })
          : Response.json({ ...lease, token: "new-token" });
      heartbeatAnswers.push(Response.json({ code: "DRAFT_LEASE_NOT_OWNED" }, { status: 409 }));
      await advance(10_000);
      await advance(250);
      healthy(state);
      editableThroughout(state.trace);
    });

    test("failed heartbeat answers show the localized editing error, never a lease dialog", async () => {
      const state = await mountSession();
      heartbeatAnswers.push(Response.json({ code: "FORBIDDEN", message: "Raw server detail" }, { status: 403 }));
      await advance(10_000);
      expect(state.session.status()).toBe("error");
      expect(state.session.statusMessage()).toBe("Draft editing could not be started");
      expect(state.session.leaseConflict()).toBeNull();
    });

    test("BUSY exhaustion shows the localized save error and a 503 PUT is never retried", async () => {
      const state = await mountSession();
      let attempts = 0;
      const firstAttempt = Promise.withResolvers<void>();
      saveAnswer = () => {
        attempts++;
        firstAttempt.resolve();
        return Response.json({ code: "DRAFT_LEASE_BUSY", message: "Raw server detail" }, { status: 409 });
      };
      state.setCurrent({ ...state.current(), body: "Unsaved text" });
      const saving = state.session.persist();
      // Native hashing must finish before advancing the retry clock.
      await firstAttempt.promise;
      await flush();
      state.session.stopScheduledSave();
      for (const ms of [500, 1_000]) await advance(ms);
      await saving;
      expect(attempts).toBe(3);
      expect(state.session.status()).toBe("error");
      expect(state.session.statusMessage()).toBe("Draft could not be saved");
      expect(state.session.leaseConflict()).toBeNull();
      state.session.stopScheduledSave();
      attempts = 0;
      saveAnswer = () => {
        attempts++;
        return Response.json({ code: "INTERNAL", message: "Response lost after commit" }, { status: 503 });
      };
      await state.session.persist();
      expect(attempts).toBe(1);
    });

    test("a draft PUT retries only BUSY, preserving content and expectedRevision", async () => {
      const state = await mountSession();
      let attempts = 0;
      const firstAttempt = Promise.withResolvers<void>();
      saveAnswer = (input) => {
        firstAttempt.resolve();
        return ++attempts === 1
          ? Response.json({ code: "DRAFT_LEASE_BUSY" }, { status: 409 })
          : Response.json({ ...stored, ...input.draft, revision: 4 });
      };
      state.setCurrent({ ...state.current(), body: "Retry this write" });
      const saving = state.session.persist();
      await firstAttempt.promise;
      await flush();
      state.session.stopScheduledSave();
      await advance(2_000);
      await saving;
      healthy(state);
      expect(attempts).toBe(2);
      const writes = requests.filter((r) => r.method === "PUT" && !r.url.endsWith("/lease"));
      expect(writes[0]?.body).toEqual(writes[1]?.body);
    });
  });
});
