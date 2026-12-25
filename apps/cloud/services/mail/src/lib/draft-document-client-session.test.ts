import { expect, jest, setSystemTime, spyOn, test } from "bun:test";
import * as sharedText from "@k2b/cloud/browser/shared-text";
import { encoding } from "@k2b/stdlib";
import * as Y from "yjs";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { type DraftEditableContent, draftEditableContentInputSchema, type MailDraft } from "../contracts";
import { draftDocumentSessionSchema } from "../draft-document-contracts";
import { createDraftDocument, readDraftDocument } from "./draft-document";
import { type MailDraftDocumentClient, openMailDraftDocumentClient } from "./draft-document-client";
import { synchronizeMailDraftStorageUser } from "./mail-user-draft-storage";

const base: DraftEditableContent = {
  quoteSource: null,
  senderIdentityId: "Send01",
  signatureTemplateId: null,
  to: [{ name: null, address: "ada@example.test" }],
  cc: [],
  bcc: [],
  subject: "Offer",
  body: "Hello",
  format: "markdown",
  priority: "normal",
  requestReadReceipt: false,
  requestDeliveryReceipt: false,
};
/** Polls recorded client state with a bounded deadline. */
const until = async (condition: () => boolean, ms = 2_000) => {
  for (const deadline = performance.now() + ms; !condition(); ) {
    if (performance.now() > deadline) throw new Error("Condition not met in time");
    await Bun.sleep(5);
  }
};

const draft = (generation: string): MailDraft => ({
  ...base,
  signatureTemplateId: null,
  id: "Draft1",
  mailboxId: "Box001",
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId: "Usr001" },
  lastEditedBy: { kind: "user", userId: "Usr001" },
  lastEditedByDisplayName: "Ada",
  revision: 1,
  generation,
  editMode: "shared",
  recoveryCopyCount: 0,
  state: "draft",
  deliveryClass: "normal",
  createdAt: "2026-10-04T10:00:00.000Z",
  updatedAt: "2026-10-04T10:00:00.000Z",
});

// Real client/provider/Yjs with an in-memory transport. No browser process, database, or server is started.
const fixture = (generation = "1", closed = false, unavailableStorage = false) => {
  const dom = createDomTestHarness();
  const originals = new Map(
    ["fetch", "WebSocket", "localStorage", "indexedDB"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const document = createDraftDocument(base);
  const initial = Y.encodeStateAsUpdate(document);
  const requests: { url: string; body: unknown; cache: RequestCache | undefined }[] = [];
  let expired = false;
  let authenticationRequests = 0;
  const admitted: string[] = [];
  let currentUser = "Usr001";
  let switchAfterAuthorization = false;
  let restFailsOnce = false;
  let pendingGenerations: string[] = [];
  let reconnectSnapshot: Uint8Array | undefined;
  let silent = false;
  const generations = spyOn(sharedText, "listSharedTextOfflineGenerations").mockImplementation(async () => pendingGenerations);
  // Only the metadata enumeration is stubbed; native storage belongs to the browser suite.
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
  let afterSnapshot: (() => Promise<void>) | undefined;
  let saveFails = false,
    revision = 1,
    durable = initial;
  const cursor = "s6t.fixture.1";
  const snapshot = (state: Uint8Array) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    try {
      return { state: encoding.toBase64(state), content: readDraftDocument(doc), cursor };
    } finally {
      doc.destroy();
    }
  };
  const session = () => ({
    generation,
    revision,
    lifecycle: closed ? "sent" : "draft",
    historyComplete: true,
    fresh: snapshot(Y.encodeStateAsUpdate(document)),
    durable: snapshot(durable),
    frozen: closed ? { generation, revision, cursor, state: encoding.toBase64(durable) } : null,
  });
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: string[] = [];
    constructor(readonly url: string) {
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState === 0) {
          if (expired || new URL(url).searchParams.get("expectedUserId") !== currentUser) {
            this.readyState = 3;
            // Browsers hide an HTTP 401/403 upgrade response behind an abnormal close.
            this.onclose?.({ code: 1006, reason: "" });
            return;
          }
          this.readyState = 1;
          this.onopen?.();
        }
      });
    }
    receive(type: string, payload: unknown) {
      this.onmessage?.({ data: JSON.stringify({ type, payload }) });
    }
    send(raw: string) {
      this.sent.push(raw);
      if (silent) return;
      const packet: { type: string; payload: { payload?: string } } = JSON.parse(raw);
      if (packet.type === "replayRequest")
        queueMicrotask(() => {
          if (reconnectSnapshot)
            this.receive("syncPush", {
              docId: "Draft1",
              generation,
              snapshot: true,
              updates: [{ payload: encoding.toBase64(reconnectSnapshot), generation, cursor: "s6t.fixture.10" }],
            });
          this.receive("replayReady", {
            docId: "Draft1",
            generation,
            cursor: reconnectSnapshot ? "s6t.fixture.10" : cursor,
            peerId: "peer1",
          });
        });
      if (packet.type === "syncPublish" && packet.payload.payload) {
        const payload = packet.payload.payload;
        Y.applyUpdate(document, encoding.fromBase64(payload));
        queueMicrotask(() => this.receive("syncPush", { docId: "Draft1", generation, updates: [{ generation, payload, cursor }] }));
      }
    }
    close() {
      this.readyState = 3;
    }
  }
  const fetcher = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, cache: init?.cache });
      if (expired) return Response.json({ message: "Session expired" }, { status: 401 });
      const parsed = new URL(url, "http://localhost");
      if (parsed.searchParams.get("expectedUserId") !== currentUser)
        return Response.json({ code: "DRAFT_ACCOUNT_MISMATCH", message: "Account changed" }, { status: 403 });
      admitted.push(parsed.pathname);
      if (parsed.pathname.endsWith("/snapshot")) {
        if (saveFails) return Response.json({ message: "durable storage failed" }, { status: 503 });
        durable = Y.encodeStateAsUpdate(document);
        revision++;
        const response = Response.json({ generation, status: "saved", revision, durable: snapshot(durable) });
        await afterSnapshot?.();
        return response;
      }
      if (parsed.pathname.endsWith("/rest")) {
        if (restFailsOnce) {
          restFailsOnce = false;
          return Response.json({ message: "Recovery answer lost" }, { status: 503 });
        }
        return Response.json({ status: "unchanged", durableSourceState: encoding.toBase64(durable) });
      }
      const response = Response.json(session());
      if (switchAfterAuthorization) {
        currentUser = "Usr002";
        switchAfterAuthorization = false;
      }
      return response;
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetcher });
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FakeSocket });
  Object.defineProperty(
    globalThis,
    "localStorage",
    unavailableStorage
      ? {
          configurable: true,
          get: () => {
            throw new Error("device storage blocked");
          },
        }
      : { configurable: true, value: dom.window.localStorage },
  );
  let client: MailDraftDocumentClient | undefined;
  const controller = new AbortController();
  let lastRevision: number | undefined;
  return {
    requests,
    admitted,
    sockets,
    silence: () => {
      silent = true;
    },
    resume: () => {
      silent = false;
      for (const socket of sockets)
        for (const raw of [...socket.sent]) {
          const packet = JSON.parse(raw);
          if (packet.type === "syncPublish") socket.send(raw);
        }
    },
    reload: async () => {
      client?.dispose();
      await Bun.sleep(0);
    },
    expireSession: () => {
      expired = true;
    },
    authenticationRequests: () => authenticationRequests,
    switchAccount: () => {
      currentUser = "Usr002";
    },
    switchAfterNextAuthorization: () => {
      switchAfterAuthorization = true;
    },
    closeDraft: () => {
      closed = true;
    },
    replaceGeneration: (next: string) => {
      generation = next;
    },
    loseRecoveryAnswer: () => {
      restFailsOnce = true;
    },
    pendingGenerations: (values: string[]) => {
      pendingGenerations = values;
    },
    reconnectWithSnapshot: (bytes: Uint8Array) => {
      reconnectSnapshot = bytes;
    },
    disconnect: () => {
      for (const socket of sockets) {
        socket.readyState = 3;
        socket.onclose?.({ code: 1012, reason: "offline" });
      }
    },
    afterSnapshot: (callback: () => Promise<void>) => {
      afterSnapshot = callback;
    },
    failSave: () => {
      saveFails = true;
    },
    allowSave: () => {
      saveFails = false;
    },
    lastRevision: () => lastRevision,
    /** What a peer writes into the live document while this page has only read the draft. */
    peer: (body: string) => {
      const text = document.getText("codemirror");
      text.insert(text.length, body);
    },
    recoverySource: () => {
      const rest = requests.find((request) => new URL(request.url, "http://localhost").pathname.endsWith("/rest"));
      if (!rest) return null;
      return snapshot(encoding.fromBase64((rest.body as { state: string }).state)).content;
    },
    open: async (
      ssrGeneration = generation,
      rememberDevice = false,
      typed: () => DraftEditableContent = () => base,
      onContent: (content: DraftEditableContent) => void = () => {},
    ) => {
      client = await openMailDraftDocumentClient({
        mailboxId: "Box001",
        draft: draft(ssrGeneration),
        userId: "Usr001",
        signal: controller.signal,
        rememberDevice,
        locale: () => "en",
        input: () => ({ base, current: typed() }),
        onContent,
        onState: () => {},
        onFrozen: () => {},
        onAuthenticationRequired: () => {
          authenticationRequests++;
        },
        onDurable: (_content, revision) => {
          lastRevision = revision;
        },
      });
      await Bun.sleep(0);
      return client;
    },
    cleanup: async () => {
      controller.abort();
      client?.dispose();
      generations.mockRestore();
      for (const socket of sockets) socket.close();
      await Bun.sleep(0);
      document.destroy();
      dom.cleanup();
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
};

test("shared initialization reports an expired session before opening a provider", async () => {
  const f = fixture();
  try {
    f.expireSession();
    await expect(f.open()).rejects.toThrow("Your sign-in expired");
    expect(f.authenticationRequests()).toBe(1);
    expect(f.sockets).toHaveLength(0);
  } finally {
    await f.cleanup();
  }
});

test("shared snapshot, table action, refresh and recovery report 401 to the owning session", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    client.edit({ ...client.content(), body: "Pending input" });
    await Bun.sleep(0);
    f.expireSession();
    await expect(client.save()).rejects.toThrow("Your sign-in expired");
    expect((await client.postAction({ generation: "1", actionId: "action" }, new AbortController().signal)).status).toBe(401);
    await expect(client.refresh()).rejects.toThrow("Your sign-in expired");
    await expect(client.recover()).rejects.toThrow("Your sign-in expired");
    expect(f.authenticationRequests()).toBe(4);
    expect(client.content().body).toBe("Pending input");
    expect(client.state().dirty).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("an expired socket session also requests sign-in while retaining unsaved input", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    client.edit({ ...client.content(), body: "Pending input" });
    f.sockets[0]!.receive("error", { docId: "Draft1", code: "SESSION_EXPIRED", message: "Session expired" });
    expect(f.authenticationRequests()).toBe(1);
    expect(client.state()).toMatchObject({
      terminal: true,
      dirty: true,
      message: "Your sign-in expired. Your unsent text remains here until you sign in again.",
    });
    expect(client.content().body).toBe("Pending input");
  } finally {
    await f.cleanup();
  }
});

test("a busy server reconnects, sends pending input again and clears its error once replay succeeds", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    client.edit({ ...client.content(), body: "Typed while busy" });
    const busy = f.sockets[0]!;
    busy.receive("error", { docId: "Draft1", code: "BACKPRESSURE", message: "The server is busy." });
    busy.onclose?.({ code: 1013, reason: "BACKPRESSURE" });
    expect(client.state()).toMatchObject({ terminal: false, error: true, message: "The server is busy." });
    client.provider.reconnectNow();
    await Bun.sleep(10);
    expect(f.sockets).toHaveLength(2);
    expect(client.state()).toMatchObject({ terminal: false, connected: true, ready: true, error: false });
    expect(client.provider.hasUnsentChanges()).toBe(false);
    expect(client.content().body).toBe("Typed while busy");
  } finally {
    await f.cleanup();
  }
});

test("saving during delayed replay waits for recovery instead of leaving a permanent connecting error", async () => {
  const f = fixture();
  try {
    f.silence();
    const client = await f.open();
    expect(client.state()).toMatchObject({ connected: true, ready: false });
    let settled = false;
    const saving = client.save().finally(() => {
      settled = true;
    });
    // Attach rejection handling before yielding: the old implementation rejects immediately.
    const outcome = saving.then(
      () => "saved",
      () => "failed",
    );
    await Bun.sleep(0);
    const settledBeforeReady = settled;
    f.resume();
    f.sockets.at(-1)!.receive("replayReady", { docId: "Draft1", generation: "1", cursor: "s6t.fixture.1", peerId: "peer2" });
    const result = await outcome;
    expect(client.state()).toMatchObject({ connected: true, ready: true, error: false, dirty: false });
    expect(settledBeforeReady).toBe(false);
    expect(result).toBe("saved");
    expect(client.content().body).toBe(base.body);
    expect(client.provider.hasUnsentChanges()).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("a replay timeout clears after automatic recovery without losing the reply", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    jest.useFakeTimers();
    setSystemTime(new Date("2026-11-18T08:00:00Z"));
    f.disconnect();
    f.silence();
    client.provider.reconnectNow();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    client.edit({ ...client.content(), body: "Reply after background interruption" });
    const saving = client.save().then(
      () => "saved",
      () => "failed",
    );
    jest.advanceTimersByTime(sharedText.SHARED_TEXT_ACK_TIMEOUT_MS);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(await saving).toBe("failed");
    expect(client.state()).toMatchObject({ connected: false, ready: false, dirty: true, error: true, saving: false });
    expect(client.state().message).toContain("Synchronization timed out");
    f.resume();
    jest.advanceTimersByTime(1_000);
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(client.state()).toMatchObject({ connected: true, ready: true, dirty: false, error: false });
    expect(client.provider.hasUnsentChanges()).toBe(false);
    expect(client.content().body).toBe("Reply after background interruption");
  } finally {
    jest.useRealTimers();
    await f.cleanup();
  }
});

test("a BUSY retry on the same socket clears the transient error before a rejected proposal is discarded", async () => {
  const f = fixture();
  const random = spyOn(Math, "random").mockReturnValue(0.5);
  try {
    const client = await f.open();
    jest.useFakeTimers();
    setSystemTime(new Date("2026-11-18T08:00:00Z"));
    f.silence();
    client.edit({ ...client.content(), body: "Busy reply" });
    f.sockets[0]!.receive("error", { docId: "Draft1", code: "BUSY", message: "Busy" });
    f.resume();
    jest.advanceTimersByTime(1_000);
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(f.sockets).toHaveLength(1);
    expect(client.state()).toMatchObject({ connected: true, ready: true, dirty: false, error: false });
    const compilation = spyOn(draftEditableContentInputSchema.shape.body, "parse").mockImplementation(() => {
      throw new Error("Fixture: body compilation failed");
    });
    try {
      expect(() => client.edit({ ...client.content(), body: "Entirely different proposal" })).toThrow("applied safely");
    } finally {
      compilation.mockRestore();
    }
    // Promote the rejected proposal's visible error through the ordinary save path.
    await expect(client.save()).rejects.toThrow("applied safely");
    client.discardRejectedEdit();
    expect(client.state()).toMatchObject({ error: false, rejectedEdit: null });
  } finally {
    random.mockRestore();
    jest.useRealTimers();
    await f.cleanup();
  }
});

test("a socket handshake rejected after the sign-in expired requests sign-in on its own and retains unsaved input", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    f.disconnect();
    client.edit({ ...client.content(), body: "Pending disconnected input" });
    f.expireSession();
    // Exercise the same failed upgrade as an automatic reconnect; no protocol packet can arrive.
    client.provider.reconnectNow();
    await Bun.sleep(0);
    expect(f.sockets).toHaveLength(2);
    expect(f.sockets[1]!.readyState).toBe(3);
    expect(f.sockets[1]!.sent).toEqual([]);
    // The refused upgrade shows no status, so the provider asks Cloud's sign-in check, which answers 401.
    expect(f.requests).toHaveLength(2);
    expect(new URL(f.requests[1]!.url, "http://localhost").pathname).toBe("/api/me/browser");
    expect(f.authenticationRequests()).toBe(1);
    expect(client.state()).toMatchObject({
      connected: false,
      ready: false,
      dirty: true,
      terminal: true,
      message: "Your sign-in expired. Your unsent text remains here until you sign in again.",
    });
    await expect(client.retry()).rejects.toThrow("Your sign-in expired");
    expect(f.authenticationRequests()).toBe(2);
    expect(f.requests).toHaveLength(3);
    expect(f.requests[2]!.body).toBeNull();
    expect(new URL(f.requests[2]!.url, "http://localhost").pathname).toEndWith("/document");
    expect(f.sockets).toHaveLength(2);
    expect(client.content().body).toBe("Pending disconnected input");
    expect(await client.flushLocal()).toBe(false);
    await expect(client.retry()).rejects.toThrow("Your sign-in expired");
    expect(f.authenticationRequests()).toBe(3);
    expect(f.sockets).toHaveLength(2);
  } finally {
    await f.cleanup();
  }
});

test.each(["closed", "replaced"])("disconnected retry recovers a %s draft without reconnecting the old generation", async (change) => {
  const f = fixture();
  try {
    const client = await f.open();
    f.disconnect();
    client.edit({ ...client.content(), body: "Pending disconnected input" });
    if (change === "closed") f.closeDraft();
    else f.replaceGeneration("2");
    expect(await client.retry()).toMatchObject({ status: "unchanged" });
    expect(f.sockets).toHaveLength(1);
    const recovery = f.requests.find((request) => new URL(request.url, "http://localhost").pathname.endsWith("/rest"));
    expect(recovery?.body).toMatchObject({ generation: "1" });
    expect(client.generation).toBe("1");
    expect(client.content().body).toBe("Pending disconnected input");
    expect(client.state()).toMatchObject({ connected: false, ready: false, dirty: true });
    expect(f.authenticationRequests()).toBe(0);
  } finally {
    await f.cleanup();
  }
});

test("typing after a snapshot starts keeps newer input pending without reporting a failed save", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    client.edit({ ...client.content(), body: "Snapshot input" });
    await Bun.sleep(0);
    f.afterSnapshot(async () => {
      f.silence();
      client.edit({ ...client.content(), body: "New typing during the request", subject: "New header" });
      await Bun.sleep(0);
    });
    await client.save();
    expect(client.state()).toMatchObject({ dirty: true, error: false });
    expect(client.content()).toMatchObject({ body: "New typing during the request", subject: "New header" });
    f.afterSnapshot(async () => {});
    f.resume();
    await client.save();
    expect(client.state()).toMatchObject({ dirty: false, error: false });
  } finally {
    await f.cleanup();
  }
});

test("JetStream echo is durable without a snapshot POST; explicit save still advances Mail revision", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    client.edit({ ...client.content(), subject: "Local subject", body: "Hello device" });
    await Bun.sleep(0);
    expect(client.provider.hasUnsentChanges()).toBe(false);
    expect(client.state().dirty).toBe(false);
    expect(f.lastRevision()).toBeUndefined();
    expect(f.requests.some((request) => request.url.endsWith("/snapshot"))).toBe(false);
    f.failSave();
    await expect(client.save()).rejects.toThrow("durable storage failed");
    expect(client.state().dirty).toBe(false);
    expect(client.content().body).toBe("Hello device");
    f.allowSave();
    await client.save();
    expect(f.lastRevision()).toBe(2);
    expect(client.state().dirty).toBe(false);
    expect(f.requests.find((request) => new URL(request.url, "http://localhost").pathname.endsWith("/snapshot"))?.body).toEqual({
      generation: "1",
    });
    expect(f.requests.some((request) => request.url.includes("lease"))).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("a reopen without unsent input of this device keeps nothing as a copy", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    await until(() => client.state().ready);
    // An access or history check closes the room with a reopen; this device has nothing the room refused.
    f.sockets[0]!.receive("error", { docId: "Draft1", code: "RESYNC_REQUIRED", message: "Reopen required", reopen: true });
    await until(() => client.state().terminal && client.state().message.includes("changed"));
    await expect(client.retry()).rejects.toThrow("changed");
    const rests = () => f.requests.filter((request) => new URL(request.url, "http://localhost").pathname.endsWith("/rest"));
    expect(rests()).toHaveLength(0);
    expect(client.state()).toMatchObject({ restCopied: null, recoveryDraft: null, restUnchanged: false });
  } finally {
    await f.cleanup();
  }
});

test("old SSR generation without offline bytes opens the freshly authorized generation once, then unchanged creates no Rest draft", async () => {
  const f = fixture("2", true);
  try {
    const client = await f.open("1");
    // A closed generation starts its recovery by itself. Calling recover() again would start a second one, with its own
    // authorization, once the first has finished; its asynchronous content fingerprint decides which comes first.
    await until(() => client.state().restUnchanged);
    expect(client.generation).toBe("2");
    expect(f.requests.filter((request) => new URL(request.url, "http://localhost").pathname.endsWith("/document"))).toHaveLength(3); // two opens, one recovery authorization
    expect(client.state().restUnchanged).toBe(true);
    expect(client.state().recoveryDraft).toBeNull();
    expect(client.state().dirty).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("explicit device opt-out works even when localStorage is blocked", async () => {
  const f = fixture("1", false, true);
  try {
    const client = await f.open();
    expect(client.state().remembering).toBe(false);
    client.edit({ ...client.content(), body: "Memory only" });
    expect(await client.flushLocal()).toBe(false);
    expect(client.content().body).toBe("Memory only");
    await Bun.sleep(0);
    await client.save();
    expect(await client.flushLocal()).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("a structural action still guards navigation after its connection drops", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    const pending = client.provider.beginAction("structural-action-1");
    expect(client.state().structuring).toBe(true);
    f.disconnect();
    expect(client.state().connected).toBe(false);
    expect(client.state().structuring).toBe(true);
    const event = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    pending.cancel(new Error("explicitly stopped waiting"));
    await Bun.sleep(0);
    expect(client.state().structuring).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("SSR account A cannot open the same authorized draft under current account B", async () => {
  const f = fixture();
  try {
    f.switchAccount();
    await expect(f.open()).rejects.toThrow("Account changed");
    expect(f.admitted).toEqual([]);
    expect(f.sockets).toHaveLength(0);
    expect(new URL(f.requests[0]!.url, "http://localhost").searchParams.get("expectedUserId")).toBe("Usr001");
  } finally {
    await f.cleanup();
  }
});

test("SSR A / authorized B fails before the offline boundary can load A's bytes", async () => {
  const f = fixture();
  let loaded = false;
  const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (identity, authorize, signal) => {
    expect(identity.userId).toBe("Usr001");
    await authorize(signal ?? new AbortController().signal);
    loaded = true;
    throw new Error("A's private bytes would have loaded");
  });
  try {
    f.switchAccount();
    await expect(f.open("1", true)).rejects.toThrow("Account changed");
    expect(offline).toHaveBeenCalledTimes(1);
    expect(loaded).toBe(false);
    expect(f.sockets).toHaveLength(0);
  } finally {
    offline.mockRestore();
    await f.cleanup();
  }
});

test("an external body compile failure changes no header or body and leaves visible recovery feedback", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    const original = Y.encodeStateAsUpdate(client.doc);
    const compilation = spyOn(draftEditableContentInputSchema.shape.body, "parse").mockImplementation(() => {
      throw new Error("Fixture: body compilation failed");
    });
    try {
      expect(() => client.edit({ ...client.content(), subject: "Changed header", body: "Entirely different body" })).toThrow(
        "applied safely",
      );
    } finally {
      compilation.mockRestore();
    }
    expect(Y.encodeStateAsUpdate(client.doc)).toEqual(original);
    expect(client.state()).toMatchObject({ error: true });
    expect(client.state().message).toContain("Keep your proposed text");
    expect(await client.flushLocal()).toBe(false);
    await expect(client.save()).rejects.toThrow("applied safely");
    const event = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    client.discardRejectedEdit();
    expect(await client.flushLocal()).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("a rejected proposal survives peer headers, durable snapshots and reload until explicitly discarded", async () => {
  const f = fixture();
  const storageController = new AbortController();
  const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize, signal) => ({
    authorization: await authorize(signal ?? new AbortController().signal),
    state: null,
    baseCursor: null,
    session: {
      signal: storageController.signal,
      load: async () => null,
      loadPending: async () => null,
      save: async (bytes) => bytes,
      acknowledgeSnapshot: async () => true,
      forget: async () => {},
      close: () => {},
    },
  }));
  try {
    const client = await f.open("1", true);
    const proposed = { ...client.content(), subject: "My subject", body: "Valuable rejected body proposal" };
    const now = Date.parse("2026-11-09T12:00:00Z");
    setSystemTime(now);
    const compilation = spyOn(draftEditableContentInputSchema.shape.body, "parse").mockImplementation(() => {
      throw new Error("Fixture: body compilation failed");
    });
    try {
      expect(() => client.edit(proposed)).toThrow("applied safely");
    } finally {
      compilation.mockRestore();
    }
    const peer = new Y.Doc();
    try {
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(client.doc));
      peer.getText("mail.subject").insert(0, "Peer ");
      f.sockets[0]!.receive("syncPush", {
        docId: "Draft1",
        generation: "1",
        updates: [{ generation: "1", cursor: "s6t.fixture.2", payload: encoding.toBase64(Y.encodeStateAsUpdate(peer)) }],
      });
    } finally {
      peer.destroy();
    }
    // The owning session projects foreign content back into edit(). That is not an explicit discard.
    client.edit(client.content());
    await client.refresh();
    expect(client.state().rejectedEdit).toEqual(proposed);
    await expect(client.save()).rejects.toThrow("applied safely");
    await f.reload();
    const reopened = await f.open("1", true);
    expect(reopened.state().rejectedEdit).toEqual(proposed);
    reopened.restoreRejectedEdit();
    expect(reopened.content()).toEqual(proposed);
    expect(reopened.state().rejectedEdit).toBeNull();
    await reopened.save();
    const rejectAgain = spyOn(draftEditableContentInputSchema.shape.body, "parse").mockImplementation(() => {
      throw new Error("Fixture: body compilation failed");
    });
    try {
      expect(() => reopened.edit({ ...proposed, body: "Another refused proposal" })).toThrow("applied safely");
    } finally {
      rejectAgain.mockRestore();
    }
    storageController.abort(new Error("Device storage invalidated"));
    reopened.discardRejectedEdit();
    expect(reopened.state()).toMatchObject({ terminal: true, error: true, rejectedEdit: null });
    expect(reopened.state().message).toContain("device could not save");
    synchronizeMailDraftStorageUser(localStorage, "Usr002");
    await reopened.discardLocal();
    expect(reopened.state()).toMatchObject({ dirty: false, rejectedEdit: null });
  } finally {
    setSystemTime();
    offline.mockRestore();
    await f.cleanup();
  }
});

test("retry after local backpressure keeps the real provider fenced and offers reopening", async () => {
  const f = fixture();
  const createProvider = sharedText.createSharedTextProvider;
  const budget = spyOn(sharedText, "createSharedTextProvider").mockImplementation((options) =>
    createProvider({ ...options, maxSyncPayloadLength: 1_000 }),
  );
  try {
    const client = await f.open();
    f.silence();
    // Exercise the real provider's overflow with a small transport budget.
    client.doc.getText("codemirror").insert(0, "x".repeat(1_000));
    await Promise.resolve();
    expect(client.state().terminal).toBe(true);
    await expect(client.retry()).rejects.toThrow("reopen");
    expect(client.state()).toMatchObject({ terminal: true, ready: false, error: true });
    expect(f.sockets).toHaveLength(1);
    expect(client.provider.hasUnsentChanges()).toBe(true);
  } finally {
    budget.mockRestore();
    await f.cleanup();
  }
});

test.each(["STREAM_FAILED", "ACCESS_DENIED"])("discarding a rejected proposal preserves %s feedback", async (code) => {
  const f = fixture();
  try {
    const client = await f.open();
    const proposed = { ...client.content(), body: "Keep this refused proposal" };
    const compilation = spyOn(draftEditableContentInputSchema.shape.body, "parse").mockImplementation(() => {
      throw new Error("Fixture: body compilation failed");
    });
    try {
      expect(() => client.edit(proposed)).toThrow("applied safely");
    } finally {
      compilation.mockRestore();
    }
    f.sockets[0]!.receive("error", { code, message: "Connection stopped", docId: "Draft1" });
    client.discardRejectedEdit();
    expect(client.state()).toMatchObject({ rejectedEdit: null, error: true, message: "Connection stopped" });
  } finally {
    await f.cleanup();
  }
});

test("a shared draft still opens with visible feedback when account metadata cannot be written", async () => {
  const f = fixture();
  const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize, signal) => ({
    authorization: await authorize(signal ?? new AbortController().signal),
    state: null,
    baseCursor: null,
    session: {
      signal: new AbortController().signal,
      load: async () => null,
      loadPending: async () => null,
      save: async (bytes) => bytes,
      acknowledgeSnapshot: async () => true,
      forget: async () => {},
      close: () => {},
    },
  }));
  const storage = localStorage;
  const full: Storage = {
    get length() {
      return storage.length;
    },
    key: (index) => storage.key(index),
    getItem: (key) => storage.getItem(key),
    removeItem: (key) => storage.removeItem(key),
    clear: () => storage.clear(),
    setItem: (key, value) => {
      if (key === "cloud:mail:storage-user") throw new DOMException("Storage full", "QuotaExceededError");
      storage.setItem(key, value);
    },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: full });
  try {
    const client = await f.open("1", true);
    expect(client.state()).toMatchObject({ ready: true, terminal: false, error: true, locallySaved: false });
    expect(client.state().message).toContain("device could not save");
    f.sockets[0]!.receive("error", { docId: "Draft1", code: "SYNC_TIMEOUT", message: "Connection timed out" });
    f.sockets[0]!.receive("replayReady", { docId: "Draft1", generation: "1", cursor: "s6t.fixture.1", peerId: "peer2" });
    expect(client.state()).toMatchObject({ ready: true, terminal: false, error: true, locallySaved: false });
    expect(client.state().message).toContain("device could not save");
  } finally {
    offline.mockRestore();
    await f.cleanup();
  }
});

test("sending over a silent socket stops waiting and retains input for retry", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    jest.useFakeTimers();
    setSystemTime(new Date("2026-11-09T12:00:00Z"));
    f.silence();
    client.edit({ ...client.content(), body: "Do not lose this input" });
    let outcome = "waiting";
    const saving = client.save().then(
      () => {
        outcome = "saved";
      },
      () => {
        outcome = "failed";
      },
    );
    jest.advanceTimersByTime(30_000);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(outcome).toBe("failed");
    await saving;
    expect(client.state().saving).toBe(false);
    expect(client.content().body).toBe("Do not lose this input");
    expect(client.state().dirty).toBe(true);
  } finally {
    jest.useRealTimers();
    await f.cleanup();
  }
});

test("a delayed provider reconnect retains SSR A and cannot publish local bytes under B", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    f.disconnect();
    client.edit({ ...client.content(), body: "A's pending private bytes" });
    f.switchAccount();
    client.provider.reconnectNow();
    await Bun.sleep(0);
    expect(f.sockets).toHaveLength(2);
    expect(f.sockets.every((socket) => new URL(socket.url).searchParams.get("expectedUserId") === "Usr001")).toBe(true);
    expect(f.sockets[1]!.sent).toEqual([]);
    expect(client.state()).toMatchObject({ connected: false, ready: false, dirty: true });
    expect(client.content().body).toBe("A's pending private bytes");
  } finally {
    await f.cleanup();
  }
});

test("snapshot and table POSTs bind their own request after a successful GET", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    client.edit({ ...client.content(), body: "Unsent A text" });
    await Bun.sleep(0);
    f.switchAccount();
    await expect(client.save()).rejects.toThrow("Account changed");
    expect((await client.postAction({ generation: "1", actionId: "A-action" }, new AbortController().signal)).status).toBe(403);
    await expect(client.refresh()).rejects.toThrow("Account changed");
    expect(f.admitted).toHaveLength(1); // the original GET only
    expect(client.state().dirty).toBe(false);
    expect(f.requests.every((request) => new URL(request.url, "http://localhost").searchParams.get("expectedUserId") === "Usr001")).toBe(
      true,
    );
    expect(f.requests.every((request) => request.cache === "no-store")).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("switching after recovery authorization cannot admit A's Rest body under B", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    f.closeDraft();
    f.switchAfterNextAuthorization();
    await expect(client.recover()).rejects.toThrow("Account changed");
    const rest = f.requests.find((request) => new URL(request.url, "http://localhost").pathname.endsWith("/rest"));
    expect(rest?.body).toMatchObject({ generation: "1" });
    expect(f.admitted.some((path) => path.endsWith("/rest"))).toBe(false);
    expect(client.state().restUnchanged).toBe(false);
    expect(client.state().recoveryDraft).toBeNull();
  } finally {
    await f.cleanup();
  }
});

test("retry after a lost recovery answer reuses the immutable content request ID", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    f.closeDraft();
    f.loseRecoveryAnswer();
    await expect(client.recover()).rejects.toThrow("Recovery answer lost");
    await client.recover();
    const attempts = f.requests.filter((request) => new URL(request.url, "http://localhost").pathname.endsWith("/rest"));
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.body).toEqual(attempts[1]!.body);
  } finally {
    await f.cleanup();
  }
});

test("IndexedDB pending keys recover an old generation even when another tab removed its localStorage marker", async () => {
  const f = fixture("2", true);
  const source = createDraftDocument({ ...base, body: "Older offline input" });
  const bytes = Y.encodeStateAsUpdate(source);
  const controller = new AbortController();
  let openedGeneration: string | undefined;
  const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (identity, authorize) => {
    openedGeneration = identity.generation;
    const authorization = await authorize(controller.signal);
    return {
      authorization,
      state: bytes,
      baseCursor: "s6t.fixture.1",
      session: {
        signal: controller.signal,
        load: async () => bytes,
        loadPending: async () => ({ state: bytes, baseCursor: "s6t.fixture.1" }),
        save: async () => bytes,
        acknowledgeSnapshot: async () => false,
        forget: async () => {},
        close: () => {
          controller.abort();
        },
      },
    };
  });
  try {
    // Persisted key survives the schedule: queued B save -> A marker cleanup -> B save commit.
    // Generation 2 arrives with SSR; the localStorage marker is deliberately absent.
    f.pendingGenerations(["10", "2", "1"]);
    const client = await f.open("2", true);
    await client.recover();
    expect(openedGeneration).toBe("1");
    expect(client.generation).toBe("1");
    expect(client.content().body).toBe("Older offline input");
    expect(client.state().terminal).toBe(true);
    expect(f.sockets).toHaveLength(0);
  } finally {
    offline.mockRestore();
    await f.cleanup();
    source.destroy();
  }
});

test("explicit memory-only mode cannot skip an IndexedDB-discovered pending generation", async () => {
  const f = fixture("2");
  try {
    f.pendingGenerations(["1"]);
    await expect(f.open("2", false)).rejects.toThrow("could not save your changes");
    expect(f.requests).toEqual([]);
  } finally {
    await f.cleanup();
  }
});

test("explicit memory-only mode also works when the browser exposes no IndexedDB API", async () => {
  const f = fixture();
  try {
    Reflect.deleteProperty(globalThis, "indexedDB");
    const client = await f.open("1", false);
    expect(client.state().remembering).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("a durable reconnect snapshot merges without losing unconfirmed body or headers", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    const durable = Y.encodeStateAsUpdate(client.doc);
    f.disconnect();
    client.edit({ ...client.content(), body: "Unsent after pruning", subject: "Unsent header" });
    const pending = client.provider.pendingState();
    expect(client.provider.hasUnsentChanges()).toBe(true);
    f.reconnectWithSnapshot(durable);
    client.provider.reconnectNow();
    await until(() => client.state().ready);
    expect(client.content()).toMatchObject({ body: "Unsent after pruning", subject: "Unsent header" });
    await until(() => !client.provider.hasUnsentChanges());
    await Bun.sleep(0);
    expect(client.state().dirty).toBe(false);
    const publications = f.sockets
      .at(-1)!
      .sent.map((raw) => JSON.parse(raw))
      .filter((packet) => packet.type === "syncPublish");
    expect(publications).toHaveLength(1);
    expect(publications[0].payload.baseCursor).toBe(pending.baseCursor);
    const resent = new Y.Doc();
    try {
      Y.applyUpdate(resent, encoding.fromBase64(publications[0].payload.payload));
      expect(readDraftDocument(resent)).toMatchObject({ body: "Unsent after pruning", subject: "Unsent header" });
    } finally {
      resent.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test("retained peer input is durable without a client snapshot request", async () => {
  const f = fixture();
  const peer = new Y.Doc();
  peer.clientID = 992;
  try {
    const client = await f.open();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(client.doc));
    const vector = Y.encodeStateVector(peer);
    peer.getText("codemirror").insert(0, "Peer ");
    f.sockets[0]!.receive("syncPush", {
      docId: "Draft1",
      generation: "1",
      updates: [{ generation: "1", payload: encoding.toBase64(Y.encodeStateAsUpdate(peer, vector)), cursor: "s6t.fixture.2" }],
    });
    await Bun.sleep(0);
    expect(client.content().body).toBe("Peer Hello");
    expect(client.state().dirty).toBe(false);
    expect(f.requests.some((r) => r.url.includes("/snapshot"))).toBe(false);
  } finally {
    peer.destroy();
    await f.cleanup();
  }
});
test("a retained peer update cannot clear local input awaiting its own acknowledgement", async () => {
  const f = fixture();
  const peer = new Y.Doc();
  peer.clientID = 993;
  try {
    const client = await f.open();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(client.doc));
    f.silence();
    client.edit({ ...client.content(), subject: "Pending local header" });
    const vector = Y.encodeStateVector(peer);
    peer.getText("codemirror").insert(0, "Peer ");
    f.sockets[0]!.receive("syncPush", {
      docId: "Draft1",
      generation: "1",
      updates: [{ generation: "1", payload: encoding.toBase64(Y.encodeStateAsUpdate(peer, vector)), cursor: "s6t.fixture.2" }],
    });
    await Bun.sleep(0);
    expect(client.content()).toMatchObject({ body: "Peer Hello", subject: "Pending local header" });
    expect(client.state().dirty).toBe(true);
    expect(client.provider.hasUnsentChanges()).toBe(true);
  } finally {
    peer.destroy();
    await f.cleanup();
  }
});

test("reopening before the lazy snapshot counts the retained log as saved instead of saving forever", async () => {
  const f = fixture();
  try {
    const first = await f.open();
    first.edit({ ...first.content(), body: "Acked before reload" });
    await until(() => !first.provider.hasUnsentChanges());
    await f.reload();
    // The SQL row still holds the old state; only the retained log has the edit.
    const client = await f.open();
    expect(client.content().body).toBe("Acked before reload");
    expect(client.state().dirty).toBe(false);
    expect(client.provider.hasUnsentChanges()).toBe(false);
    client.edit({ ...client.content(), subject: "Second acked edit" });
    await until(() => !client.provider.hasUnsentChanges());
    await Bun.sleep(0);
    expect(client.state().dirty).toBe(false);
    expect(f.requests.some((request) => request.url.includes("/snapshot"))).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("peer input replayed on reconnect is durable before replay-ready and leaves no stale saving state", async () => {
  const f = fixture();
  const peer = new Y.Doc();
  peer.clientID = 994;
  try {
    const client = await f.open();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(client.doc));
    const vector = Y.encodeStateVector(peer);
    f.disconnect();
    peer.getText("codemirror").insert(0, "Offline peer ");
    // Answer the replay by hand so the retained update is processed before replay-ready.
    f.silence();
    client.provider.reconnectNow();
    await until(() => f.sockets.length > 1 && f.sockets.at(-1)!.sent.some((raw) => JSON.parse(raw).type === "replayRequest"));
    const socket = f.sockets.at(-1)!;
    socket.receive("syncPush", {
      docId: "Draft1",
      generation: "1",
      updates: [{ payload: encoding.toBase64(Y.encodeStateAsUpdate(peer, vector)), generation: "1", cursor: "s6t.fixture.10" }],
    });
    await Bun.sleep(0);
    expect(client.state().ready).toBe(false);
    socket.receive("replayReady", { docId: "Draft1", generation: "1", cursor: "s6t.fixture.10", peerId: "peer1" });
    await until(() => client.state().ready);
    await Bun.sleep(0);
    expect(client.content().body).toBe("Offline peer Hello");
    expect(client.state().dirty).toBe(false);
    expect(f.requests.some((request) => request.url.includes("/snapshot"))).toBe(false);
  } finally {
    peer.destroy();
    await f.cleanup();
  }
});

test("an acknowledgement of older input cannot mark newer local input as saved", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    const socket = f.sockets[0]!;
    f.silence();
    client.edit({ ...client.content(), body: "First local" });
    await Bun.sleep(0);
    const first = socket.sent.map((raw) => JSON.parse(raw)).find((packet) => packet.type === "syncPublish");
    expect(first).toBeDefined();
    client.edit({ ...client.content(), body: "First local, then newer" });
    await Bun.sleep(0);
    // The broker retains and echoes only the first update.
    socket.receive("syncPush", {
      docId: "Draft1",
      generation: "1",
      updates: [{ generation: "1", payload: first.payload.payload, cursor: "s6t.fixture.2" }],
    });
    await Bun.sleep(0);
    expect(client.content().body).toBe("First local, then newer");
    expect(client.state().dirty).toBe(true);
    expect(client.provider.hasUnsentChanges()).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("a same-generation offline journal stays unsaved through peer replay until its own acknowledgement", async () => {
  const f = fixture();
  const controller = new AbortController();
  const peer = new Y.Doc();
  peer.clientID = 995;
  let journal: Uint8Array | undefined;
  const offline = spyOn(sharedText, "openAuthorizedSharedTextOffline").mockImplementation(async (_identity, authorize) => {
    const authorization = await authorize(controller.signal);
    const restored = new Y.Doc();
    try {
      // The spy is generic over the authorization; narrow it with the same schema the client uses.
      Y.applyUpdate(restored, encoding.fromBase64(draftDocumentSessionSchema.parse(authorization).fresh.state));
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(restored));
      restored.getText("codemirror").insert(0, "Journal ");
      journal = Y.encodeStateAsUpdate(restored);
    } finally {
      restored.destroy();
    }
    const bytes = journal;
    return {
      authorization,
      state: bytes,
      baseCursor: "s6t.fixture.1",
      session: {
        signal: controller.signal,
        load: async () => bytes,
        loadPending: async () => ({ state: bytes, baseCursor: "s6t.fixture.1" }),
        save: async () => bytes,
        acknowledgeSnapshot: async () => false,
        forget: async () => {},
        close: () => {
          controller.abort();
        },
      },
    };
  });
  try {
    f.silence();
    const client = await f.open("1", true);
    expect(client.content().body).toBe("Journal Hello");
    expect(client.state().dirty).toBe(true);
    await until(() => f.sockets.length > 0 && f.sockets[0]!.sent.some((raw) => JSON.parse(raw).type === "replayRequest"));
    const socket = f.sockets[0]!;
    const vector = Y.encodeStateVector(peer);
    peer.getText("codemirror").insert(peer.getText("codemirror").length, " from peer");
    socket.receive("syncPush", {
      docId: "Draft1",
      generation: "1",
      updates: [{ generation: "1", payload: encoding.toBase64(Y.encodeStateAsUpdate(peer, vector)), cursor: "s6t.fixture.2" }],
    });
    await Bun.sleep(0);
    expect(client.state().dirty).toBe(true);
    socket.receive("replayReady", { docId: "Draft1", generation: "1", cursor: "s6t.fixture.2", peerId: "peer1" });
    await until(() => client.state().ready);
    await Bun.sleep(0);
    expect(client.state().dirty).toBe(true);
    f.resume();
    await until(() => !client.provider.hasUnsentChanges());
    await Bun.sleep(0);
    expect(client.state().dirty).toBe(false);
  } finally {
    offline.mockRestore();
    peer.destroy();
    await f.cleanup();
  }
});

test("input typed while the draft opens is in the first content it reports and reaches the server with the peer's", async () => {
  const f = fixture();
  try {
    f.peer(" from Ada");
    let current = base;
    const reported: DraftEditableContent[] = [];
    const opening = f.open(
      "1",
      false,
      () => current,
      (content) => reported.push(content),
    );
    // The answer about the live document is still on its way.
    current = { ...base, subject: "Offer, week 49", body: "Dear all, Hello" };
    const client = await opening;
    const both = { subject: "Offer, week 49", body: "Dear all, Hello from Ada" };
    expect(reported[0]).toMatchObject(both);
    expect(reported.every((content) => content.body === both.body)).toBe(true);
    expect((await client.save()).durable.content).toMatchObject(both);
    expect(client.state().dirty).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("opening a draft nobody typed into changes nothing in its document", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    expect(client.state()).toMatchObject({ dirty: false, changes: 0, rejectedEdit: null });
    expect(f.sockets[0]?.sent.some((raw) => JSON.parse(raw).type === "syncPublish")).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("input typed into a draft that closed meanwhile stays on the screen and goes into its recovery copy", async () => {
  const f = fixture("1", true);
  try {
    const client = await f.open("1", false, () => ({ ...base, body: "Hello, one more thing" }));
    expect(client.state()).toMatchObject({ terminal: true });
    expect(client.content().body).toBe("Hello, one more thing");
    await until(() => f.recoverySource() !== null);
    expect(f.recoverySource()?.body).toBe("Hello, one more thing");
  } finally {
    await f.cleanup();
  }
});

test("input the document cannot take safely stays as a proposal instead of disappearing", async () => {
  const f = fixture();
  try {
    // The same address in To and Cc has no place in a shared document.
    const typed = { ...base, body: "Hello there", cc: base.to };
    const client = await f.open("1", false, () => typed);
    expect(client.state().rejectedEdit).toEqual(typed);
    expect(client.content()).toMatchObject({ body: "Hello", cc: [] });
  } finally {
    await f.cleanup();
  }
});

test("each update tells the server whether it was typed, undone, written by the page or sent again after a reconnect", async () => {
  const f = fixture();
  try {
    const client = await f.open();
    const text = client.doc.getText("codemirror");
    // The editor writes with an origin of its own.
    client.doc.transact(() => text.insert(0, "Typed. "), {});
    client.edit({ ...client.content(), body: "Template. Typed. Hello" });
    client.undoManager.undo();
    f.disconnect();
    client.doc.transact(() => text.insert(0, "Offline. "), {});
    client.provider.reconnectNow();
    await until(() => !client.provider.hasUnsentChanges());
    const sources = f.sockets.flatMap((socket) =>
      socket.sent
        .map((raw) => JSON.parse(raw) as { type: string; payload: { source?: string } })
        .filter((packet) => packet.type === "syncPublish")
        .map((packet) => packet.payload.source),
    );
    expect(sources).toEqual(["typing", "page", "undo", "replay"]);
  } finally {
    await f.cleanup();
  }
});
