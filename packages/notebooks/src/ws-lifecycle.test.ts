import { expect, mock, test } from "bun:test";
import { RetentionGapError } from "@k2b/sync";
import type { Context } from "hono";
import { WSContext, type WSEvents } from "hono/ws";
import { createWsInvalidations } from "../test/ws-invalidations";

// Keep the transport/module fixture inside its own process so package-wide
// test runs never replace the real application modules used by other suites.
if (process.env.NOTEBOOKS_WS_LIFECYCLE_CHILD !== "1") {
  test("WebSocket shutdown preserves accepted writes and retries failed final snapshots", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, NOTEBOOKS_WS_LIFECYCLE_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
  }, 60_000);
} else {
  const published = Promise.withResolvers<{ cursor: string }>();
  const publishEntered = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>();
  const queueEntered = Promise.withResolvers<void>();
  const replayReady = Promise.withResolvers<void>();
  const liveSubscribed = Promise.withResolvers<void>();
  const snapshots: unknown[] = [];
  const subscribedAfter: string[] = [];
  const adoptions: unknown[] = [];
  const replayGap = { head: null as string | null, gapBelow: null as string | null, failure: null as Error | null };
  const invalidations = createWsInvalidations();
  let events: WSEvents | undefined;
  let storedCursor = "s6t.fixture.9";
  let missingFirstNote = false;
  let holdFirstLeave = false;
  const readerLeaveEntered = Promise.withResolvers<void>();
  const readerLeaveReleased = Promise.withResolvers<void>();
  const leftNotes: string[] = [];
  const waitUntilAborted = async function* (config: { signal?: AbortSignal }) {
    if (!config.signal?.aborted)
      await new Promise<void>((resolve) => config.signal?.addEventListener("abort", () => resolve(), { once: true }));
  };
  const note = { id: "test-note", notebookId: "test-notebook", lockedAt: null };
  mock.module("@k2b/cloud/events", () => ({ subscribeIdentityAccessChanged: () => () => {} }));
  mock.module("./permissions", () => ({ sessionPermissions: () => ({}) }));
  mock.module("@k2b/cloud/server", () => ({
    getLocale: () => "en",
    guardAppAccessSocket: async (_c: Context, _appId: string, events: WSEvents) => events,
    auth: {
      requireRole: () => async (_c: Context, next: () => Promise<void>) => next(),
      session: {
        resolveToken: async () => "session",
        authenticate: async () => ({ user: { id: "user", displayName: "User", avatarHash: null } }),
      },
    },
  }));
  mock.module("@k2b/cloud/services", () => ({
    logger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
  }));
  // Keep adapter exports used by transitive platform imports; replace only the socket transport.
  const bunAdapter = { ...(await import("hono/bun")) };
  mock.module("hono/bun", () => ({
    ...bunAdapter,
    upgradeWebSocket: (factory: (context: Context) => Promise<WSEvents>) => async (context: Context) => {
      events = await factory(context);
      return new Response("fixture");
    },
  }));
  mock.module("./service", () => ({
    notebooksService: {
      note: {
        acceptYjsUpdate: async (input: { validate: () => Promise<boolean> }) => {
          if (!(await input.validate())) return { status: "recoveryRequired" };
          publishEntered.resolve();
          const result = await published.promise;
          return { status: "accepted", cursor: result.cursor };
        },
        getByShortId: async ({ shortId }: { shortId: string }) => ({ ...note, id: shortId === "ghijkl" ? "second-note" : note.id }),
        get: async ({ id }: { id: string }) => (id === note.id && missingFirstNote ? null : { ...note, id }),
        getRoomAccessState: async ({ noteId }: { noteId: string }) =>
          noteId === note.id && missingFirstNote ? null : { ...note, id: noteId, restoreRevision: "0" },
        getYjsStateWithCursor: async () => ({ restoreRevision: "0" }),
        deliverAtRestoreRevision: async (input: { deliver: () => undefined }) => {
          input.deliver();
          return "delivered";
        },
        getAnchoredYjsState: async () => ({
          yjsState: new Uint8Array([0, 0]),
          streamCursor: storedCursor,
          restoreRevision: "0",
          contentMd: null,
        }),
        adoptSnapshotAtHead: async (input: { noteId: string; cause: RetentionGapError }) => {
          adoptions.push({ noteId: input.noteId, requested: input.cause.requested });
          storedCursor = "s6t.fixture.20";
          return { cursor: "s6t.fixture.20" };
        },
      },
      notebook: {
        getByShortId: async () => ({ id: note.notebookId }),
        get: async () => ({ id: note.notebookId }),
        permission: { get: async () => "write" },
      },
      workspaceEvents: { live: invalidations.live, latestCursor: async () => "s6t.events.0" },
      presence: {
        snapshot: async () => ({ participants: [], cursor: "0" }),
        watch: waitUntilAborted,
        join: async () => {},
        leave: async ({ noteId }: { noteId: string }) => {
          if (holdFirstLeave && noteId === note.id) {
            holdFirstLeave = false;
            readerLeaveEntered.resolve();
            await readerLeaveReleased.promise;
          }
          leftNotes.push(noteId);
        },
      },
    },
  }));
  mock.module("./service/presence", () => ({ PRESENCE_HEARTBEAT_INTERVAL_MS: 10_000 }));
  mock.module("./service/yjs-sync", () => {
    const topic = () => ({
      latestCursor: async () => replayGap.head,
      cursorAt: (sequence: number) => `s6t.fixture.${sequence}`,
      cursorSequence: (cursor: string) => Number(cursor.split(".").at(-1)),
      replay: async function* (config: { after: string }) {
        if (replayGap.failure) throw replayGap.failure;
        if (config.after === replayGap.gapBelow) throw new RetentionGapError(config.after, "s6t.fixture.15", "s6t.fixture.14");
      },
      hub: () => ({
        subscribe: (config: { after: string; signal?: AbortSignal }) => {
          subscribedAfter.push(config.after);
          liveSubscribed.resolve();
          return waitUntilAborted(config);
        },
      }),
      publish: async () => {
        publishEntered.resolve();
        return published.promise;
      },
    });
    return {
      notebooksTextLog: {
        topic,
        withStore: () => ({
          accept: async (
            docId: string,
            input: Omit<Parameters<typeof import("./service")["notebooksService"]["note"]["acceptYjsUpdate"]>[0], "noteId">,
          ) => {
            const { notebooksService } = await import("./service");
            return notebooksService.note.acceptYjsUpdate({ ...input, noteId: docId });
          },
        }),
      },
      NODE_ID: "fixture-node",
      toBase64: () => "",
      isValidYjsUpdate: () => true,
      isStorageExhausted: (error: unknown) => /insufficient (storage )?resources/i.test(String(error)),
      maxStreamCursor: (_previous: string | null, next: string) => next,
      createYjsTopic: topic,
      createYjsAwarenessTopic: () => ({ live: waitUntilAborted }),
    };
  });
  mock.module("./service/yjs-snapshot-worker", () => ({
    yjsSnapshotWorker: {
      queueSnapshotSave: async (input: unknown) => {
        snapshots.push(input);
        queueEntered.resolve();
        await queued.promise;
        if (snapshots.length === 1) throw new Error("Snapshot enqueue unavailable");
      },
    },
  }));

  const { default: app, drainNotebookConnections } = await import("./ws");

  const openSocket = async () => {
    await app.request("/");
    const handlers = events!;
    const sent: Array<{ type: string; payload: { code?: string; reopen?: boolean } }> = [];
    const closed = Promise.withResolvers<number>();
    const raw = {
      send: (data: string) => sent.push(JSON.parse(data)),
      close: (code: number) => {
        closed.resolve(code);
        void handlers.onClose?.(new CloseEvent("close"), socket);
      },
    };
    const socket = new WSContext({ raw, readyState: 1, send: () => {}, close: () => {} });
    handlers.onOpen?.(new Event("open"), socket);
    const request = (fromCursor?: string) =>
      handlers.onMessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            type: "notes.yjs.replay.request",
            payload: { noteId: "abcdef", fromCursor, restoreRevision: fromCursor ? "0" : null },
          }),
        }),
        socket,
      );
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 5_000;
      while (!predicate() && Date.now() < deadline) await Bun.sleep(5);
      expect(predicate()).toBe(true);
    };
    return { sent, closed, request, waitFor, close: () => handlers.onClose?.(new CloseEvent("close"), socket) };
  };

  test("an uncovered stored snapshot is adopted before resync and the next join succeeds", async () => {
    replayGap.head = "s6t.fixture.19";
    replayGap.gapBelow = "s6t.fixture.9";
    subscribedAfter.length = 0;
    const socket = await openSocket();
    socket.request();
    expect(await socket.closed.promise).toBe(1012);
    expect(adoptions).toEqual([{ noteId: "test-note", requested: "s6t.fixture.9" }]);
    expect(subscribedAfter).toEqual([]);
    expect(socket.sent.filter((message) => message.type === "notes.yjs.error").map((message) => message.payload.code)).toEqual([
      "RESYNC_REQUIRED",
    ]);
    expect(socket.sent.find((message) => message.type === "notes.yjs.error")?.payload.reopen).toBeUndefined();
    const reconnect = await openSocket();
    try {
      reconnect.request();
      await reconnect.waitFor(() => reconnect.sent.some((message) => message.type === "notes.yjs.replay.ready"));
      expect(reconnect.sent.filter((message) => message.type === "notes.yjs.error")).toEqual([]);
      expect(subscribedAfter).toEqual(["s6t.fixture.20"]);
    } finally {
      storedCursor = "s6t.fixture.9";
      reconnect.close();
    }
  }, 10_000);

  test("a client cursor below retention with no covering snapshot requires resync", async () => {
    replayGap.head = "s6t.fixture.19";
    replayGap.gapBelow = "s6t.fixture.3";
    adoptions.length = 0;
    const socket = await openSocket();
    socket.request("s6t.fixture.3");
    expect(await socket.closed.promise).toBe(1012);
    expect(socket.sent.filter((message) => message.type === "notes.yjs.error").map((message) => message.payload.code)).toEqual([
      "RESYNC_REQUIRED",
    ]);
    expect(socket.sent.find((message) => message.type === "notes.yjs.error")?.payload.reopen).toBeUndefined();
    expect(adoptions).toEqual([{ noteId: "test-note", requested: "s6t.fixture.3" }]);
    storedCursor = "s6t.fixture.9";
  }, 10_000);

  test("a client cursor below retention rebases from a covering snapshot on the same socket", async () => {
    replayGap.head = "s6t.fixture.19";
    replayGap.gapBelow = "s6t.fixture.3";
    storedCursor = "s6t.fixture.14";
    subscribedAfter.length = 0;
    const socket = await openSocket();
    try {
      socket.request("s6t.fixture.3");
      await socket.waitFor(() => socket.sent.some((message) => message.type === "notes.yjs.replay.ready"));
      expect(socket.sent.filter((message) => message.type === "notes.yjs.error")).toEqual([]);
      expect(socket.sent).toContainEqual(
        expect.objectContaining({
          type: "notes.yjs.sync.push",
          payload: expect.objectContaining({ snapshot: true, updates: [expect.objectContaining({ cursor: storedCursor })] }),
        }),
      );
      expect(subscribedAfter).toEqual(["s6t.fixture.19"]);
    } finally {
      storedCursor = "s6t.fixture.9";
      socket.close();
    }
  });

  test("a transient stream failure closes without demanding a resync so the client keeps its cursor", async () => {
    replayGap.head = "s6t.fixture.19";
    replayGap.gapBelow = null;
    replayGap.failure = new Error("broker unavailable");
    adoptions.length = 0;
    const socket = await openSocket();
    socket.request("s6t.fixture.12");
    expect(await socket.closed.promise).toBe(1012);
    expect(socket.sent.filter((message) => message.type === "notes.yjs.error").map((message) => message.payload.code)).toEqual([
      "STREAM_FAILED",
    ]);
    expect(adoptions).toEqual([]);
  }, 10_000);

  test("an exhausted JetStream account closes with an actionable STORAGE_EXHAUSTED error, not a resync", async () => {
    replayGap.head = "s6t.fixture.19";
    replayGap.gapBelow = null;
    replayGap.failure = new Error("insufficient storage resources available");
    adoptions.length = 0;
    const socket = await openSocket();
    socket.request("s6t.fixture.12");
    expect(await socket.closed.promise).toBe(1012);
    expect(socket.sent.filter((message) => message.type === "notes.yjs.error").map((message) => message.payload.code)).toEqual([
      "STORAGE_EXHAUSTED",
    ]);
    expect(adoptions).toEqual([]);
  }, 10_000);

  test("reader expiry racing a new watch cannot overwrite that note or leak its lease", async () => {
    await app.request("/");
    const handlers = events!;
    const sent: Array<{ type: string; payload: { noteId?: string } }> = [];
    const socket = new WSContext({
      raw: { send: (data: string) => sent.push(JSON.parse(data)), close() {} },
      readyState: 1,
      send() {},
      close() {},
    });
    handlers.onOpen?.(new Event("open"), socket);
    const send = (type: string, payload: object) =>
      handlers.onMessage?.(new MessageEvent("message", { data: JSON.stringify({ type, payload }) }), socket);
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    const peer = "11111111-1111-4111-8111-111111111111";
    try {
      await send("notes.workspace.subscribe", { notebookId: "book01" });
      await flush();
      await send("notes.workspace.presence.watch", { noteId: "abcdef", presencePeerId: peer });
      await flush();
      expect(sent.some((m) => m.type === "notes.presence.snapshot" && m.payload.noteId === "abcdef")).toBe(true);
      missingFirstNote = true;
      holdFirstLeave = true;
      invalidations.emit();
      const expiring = readerLeaveEntered.promise;
      await readerLeaveEntered.promise;
      await send("notes.workspace.presence.watch", { noteId: "ghijkl", presencePeerId: peer });
      // All unblocked mock I/O completes before releasing the old note's removal.
      await flush();
      readerLeaveReleased.resolve();
      await expiring;
      await flush();
      expect(sent.some((m) => m.type === "notes.presence.snapshot" && m.payload.noteId === "ghijkl")).toBe(true);
      await handlers.onClose?.(new CloseEvent("close"), socket);
      expect(leftNotes).toContain("second-note");
    } finally {
      readerLeaveReleased.resolve();
      missingFirstNote = false;
      holdFirstLeave = false;
      await handlers.onClose?.(new CloseEvent("close"), socket);
    }
  });

  test("shutdown waits for accepted edits and unload snapshots even after remote close begins", async () => {
    replayGap.head = null;
    replayGap.gapBelow = null;
    replayGap.failure = null;
    subscribedAfter.length = 0;
    await app.request("/");
    const handlers = events!;
    let closes = 0;
    const raw = {
      send: (data: string) => {
        if (JSON.parse(data).type === "notes.yjs.replay.ready") replayReady.resolve();
      },
      close: () => {
        closes++;
        void handlers.onClose?.(new CloseEvent("close"), socket);
      },
    };
    const socket = new WSContext({ raw, readyState: 1, send: () => {}, close: () => {} });
    handlers.onOpen?.(new Event("open"), socket);
    handlers.onMessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "notes.yjs.replay.request", payload: { noteId: "abcdef", restoreRevision: null } }),
      }),
      socket,
    );
    await replayReady.promise;
    await liveSubscribed.promise;
    expect(subscribedAfter).toEqual(["s6t.fixture.9"]);
    handlers.onMessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "notes.yjs.sync.publish", payload: { noteId: "abcdef", payload: "AAA=", restoreRevision: "0" } }),
      }),
      socket,
    );
    await publishEntered.promise;
    const remoteClose = Promise.resolve(handlers.onClose?.(new CloseEvent("close"), socket)).catch((error: unknown) => error);
    let drained = false;
    const drain = drainNotebookConnections().then(() => {
      drained = true;
    });
    await Bun.sleep(10);
    expect(drained).toBe(false);
    published.resolve({ cursor: "s6t.fixture.10" });
    await queueEntered.promise;
    expect(snapshots).toEqual([{ noteId: "test-note", targetCursor: "s6t.fixture.10", reason: "unload" }]);
    expect(drained).toBe(false);
    queued.resolve();
    expect(await remoteClose).toBeInstanceOf(Error);
    expect(drained).toBe(false);
    await drain;
    expect(snapshots).toHaveLength(2);
    expect(closes).toBe(1);
  }, 60_000);
}
