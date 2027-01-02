import { encoding } from "@k2b/stdlib";
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";
import type { SharedTextUpdateSource } from "../shared-text/source";
import { createSharedTextActionHistory, type SharedTextInverseRequest } from "./shared-text-history";

/** Application-independent error; adapters retain their own wire codes and messages. */
export type SharedTextProviderError = {
  code: string;
  message: string;
  docId?: string;
  /** Closed/replaced generations require recovery in a fresh editor; resume cannot revive them. */
  reopen?: boolean;
};

export type SharedTextProviderUpdate = {
  payload: string;
  cursor?: string;
  originPeerId?: string | null;
  actionId?: string;
  retainedColumn?: boolean;
  generation?: string;
};

/** Normalized inbound packets. The application adapter validates its wire format and resource IDs. */
export type SharedTextProviderMessage<Event = never, Participant = never> =
  | { type: "error"; payload: SharedTextProviderError }
  | { type: "eventError"; payload: SharedTextProviderError; terminal: boolean }
  | { type: "eventReady"; payload: Record<string, never> }
  | { type: "event"; payload: { event: Event; cursor: string | null; historyIncomplete?: boolean } }
  | { type: "replayReady"; payload: { docId: string; generation: string | null; cursor?: string; peerId?: string } }
  | { type: "presence"; payload: { docId: string; participants: Participant[]; generation?: string } }
  | {
      type: "syncPush" | "awarenessPush";
      payload: {
        docId: string;
        generation?: string;
        historyIncomplete?: boolean;
        snapshot?: boolean;
        updates: SharedTextProviderUpdate[];
      };
    };

/** Normalized outbound packets; encode supplies the application's wire names and fields. */
export type SharedTextProviderRequest =
  | { type: "replayRequest"; payload: { docId: string; fromCursor: string | null; generation: string | null } }
  | {
      type: "syncPublish";
      payload: {
        docId: string;
        payload: string;
        generation: string;
        baseCursor: string | null;
        retry?: true;
        source?: SharedTextUpdateSource;
      };
    }
  | { type: "awarenessPublish"; payload: { docId: string; payload: string; generation: string | null } }
  | { type: "subscribe"; payload: { fromCursor: string | null } };

/** Wire conversion only: connection, ordering, history and recovery belong to the provider. */
export type SharedTextProviderTransport<Event = never, Participant = never> = {
  /** Absolute ws: or wss: URL. */
  url: string;
  encode: (request: SharedTextProviderRequest) => unknown;
  decode: (packet: unknown) => SharedTextProviderMessage<Event, Participant> | null;
  /**
   * Include application-specific terminal reasons; nonterminal drops reconnect.
   * Close code 1013 (try again later) always reconnects with backoff and never reaches this mapping. Close code 1008
   * with reason `SESSION_EXPIRED` (Cloud's socket guard) always ends the session as `SESSION_EXPIRED` and never
   * reaches it either.
   */
  closeError: (code: number, reason: string) => SharedTextProviderError | null;
};

/** Exact local state for durable offline storage, bound to one document generation. */
export type SharedTextProviderPendingState = {
  docId: string;
  generation: string | null;
  state: Uint8Array;
  text: string;
  pending: { payload: string; baseCursor: string | null }[];
  baseCursor: string | null | undefined;
};

/** A server snapshot only. Transport echoes and replay-ready never report durable coverage. */
export type SharedTextProviderSnapshot = {
  docId: string;
  generation: string;
  state: Uint8Array;
  cursor: string | null;
};

export type SharedTextProviderOptions<Event = never, Participant = never> = {
  doc: Y.Doc;
  undoManager?: Y.UndoManager;
  awareness: awarenessProtocol.Awareness;
  docId: string;
  transport: SharedTextProviderTransport<Event, Participant>;
  /** Existing snapshot and cursor must belong to this opaque generation. */
  initialGeneration?: string;
  initialCursor?: string | null;
  /** Hydrate before connecting. A different document or generation is rejected without applying bytes. */
  initialPending?: SharedTextProviderPendingState;
  /** Existing transport's base64 payload limit; pending budget remains twice this limit. */
  maxSyncPayloadLength: number;
  terminalErrorCodes: readonly string[];
  /** Names the source of a local change by its Yjs transaction origin, for the server's diagnosis. Without it, none is sent. */
  updateSource?: (origin: unknown) => SharedTextUpdateSource;
  reconnectDelayMs: (failedAttempts: number) => number;
  /** Optional only for transports with ordered generations and retained pre-restore events. */
  isEarlierGeneration?: (incoming: string, current: string) => boolean;
  /** Existing transports only: accept updates without generation metadata. New transports must retain the fence. */
  allowUnversionedUpdates?: boolean;
  /** Application wording for a generation fence; server-supplied messages pass through unchanged. */
  generationMessages?: { changed: string; restored: string };
  onConnectionChange?: (connected: boolean) => void;
  onPresenceChange?: (participants: Participant[]) => void;
  events?: {
    initialCursor?: string | null;
    onEvent: (event: Event, cursor: string | null) => void | Promise<void>;
    onCursorChange?: (cursor: string) => void;
    onError?: (error: SharedTextProviderError) => void;
  };
  onError?: (error: SharedTextProviderError) => void;
  onFatal?: (error: SharedTextProviderError) => void;
  onHistoryIncomplete?: () => void;
  /** Replay reached the live tail, before pending writes and awareness are published. */
  onReady?: () => void;
  /** Coalesced notification of transport pending/history changes, including echoes. */
  onUnsentChange?: () => void;
  onRetainedColumn?: () => void;
  /** Local input only, before publication. Persist this separately from transport acknowledgements. */
  onLocalUpdate?: (pending: SharedTextProviderPendingState) => void;
  /** Validated snapshot bytes, excluding any local input not covered by that server snapshot. */
  onSnapshot?: (snapshot: SharedTextProviderSnapshot) => void;
};

/** Consecutive storage refusals before termination; replay alone does not reset the budget. */
export const MAX_SHARED_TEXT_STORAGE_RETRIES = 5;

/** One awareness expiry window bounds connection/replay readiness and unacknowledged input. */
export const SHARED_TEXT_ACK_TIMEOUT_MS = awarenessProtocol.outdatedTimeout;

/**
 * WebSocket close code 1013 ("try again later"): a busy server or proxy shed this connection.
 * Like a plain drop, it reconnects with backoff and the replay resends every unsent edit.
 */
const TRY_AGAIN_LATER = 1013;
/**
 * Cloud's application socket guard closes a socket whose sign-in expired with policy close 1008 and this reason
 * (`guardAppAccessSocket`). It always ends the session as `SESSION_EXPIRED`, so every application can offer sign-in
 * instead of reporting lost access.
 */
const SESSION_EXPIRED_CLOSE_REASON = "SESSION_EXPIRED";
const SESSION_EXPIRED_ERROR: SharedTextProviderError = { code: SESSION_EXPIRED_CLOSE_REASON, message: "Session expired" };
const sessionExpiredClose = (code: number, reason: string): SharedTextProviderError | null =>
  code === 1008 && reason.trim() === SESSION_EXPIRED_CLOSE_REASON ? { ...SESSION_EXPIRED_ERROR } : null;
/**
 * A socket refused during its upgrade (an expired sign-in answers HTTP 401 there) reaches the browser without a
 * status: directly as a close without opening, behind Cloud's gateway as an open socket that closes before the server
 * sends anything. Cloud answers 401 on this route once the browser's sign-in has ended; reading never extends it.
 */
const SESSION_CHECK_PATH = "/api/me/browser";
/** Server error code with the same meaning as {@link TRY_AGAIN_LATER}; it never ends the session. */
const BUSY_ERROR_CODE = "BACKPRESSURE";
/**
 * Local awareness is last-state-wins, so a selection drag or a held arrow key collapses into at
 * most one cursor frame per interval, about one frame of a 10 Hz cursor animation. Each frame
 * costs the server an access check and a broker publish, so unthrottled cursor moves (60 per
 * second while dragging) queue up faster than the server works them off.
 */
const SHARED_TEXT_AWARENESS_INTERVAL_MS = 100;

/** Browser Yjs lifecycle for one document and generation, with an application-owned wire adapter. */
export function createSharedTextProvider<Event = never, Participant = never>(opts: SharedTextProviderOptions<Event, Participant>) {
  const { doc, awareness } = opts;
  if (!opts.docId) throw new TypeError("docId is required");
  if (opts.initialCursor && opts.initialGeneration === undefined) throw new TypeError("initialCursor requires initialGeneration");
  if (opts.initialGeneration !== undefined && !opts.initialGeneration) throw new TypeError("Invalid initialGeneration");
  if (doc.store.clients.size > 0 && opts.initialGeneration === undefined)
    throw new TypeError("An initial document requires initialGeneration");
  if (!Number.isSafeInteger(opts.maxSyncPayloadLength) || opts.maxSyncPayloadLength <= 0)
    throw new TypeError("maxSyncPayloadLength must be a positive safe integer");
  if (opts.initialPending) {
    if (opts.initialPending.docId !== opts.docId || opts.initialPending.generation !== opts.initialGeneration)
      throw new TypeError("Pending input belongs to another document or generation");
    // Validate everything before mutating the host document or attaching listeners.
    Y.decodeUpdate(opts.initialPending.state);
    for (const entry of opts.initialPending.pending) Y.decodeUpdate(encoding.fromBase64(entry.payload));
  }
  const activeDocId = opts.docId;
  const terminalErrorCodes = new Set(opts.terminalErrorCodes);
  let ws: WebSocket | null = null;
  let isDisposed = false;
  let isTerminated = false;
  let needsReopen = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** At most one sign-in check runs; a new check needs another unanswered connection, which follows the backoff. */
  let sessionCheck: AbortController | null = null;
  const stopSessionCheck = () => {
    sessionCheck?.abort();
    sessionCheck = null;
  };
  let connectionTimer: ReturnType<typeof setTimeout> | null = null;
  let busyTimer: ReturnType<typeof setTimeout> | null = null;
  let busyAttempts = 0;
  let busyRecovery = false;
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  let acknowledgementTimer: ReturnType<typeof setTimeout> | null = null;
  const publishedAt = new Map<string, number>();
  let awarenessDue = false;
  let failedConnects = 0;
  let storageFailures = 0;
  /** What this document holds. What still waits for own letters does not count. */
  let lastCursor = opts.initialCursor ?? null;
  let waitingCursor: string | null = null;
  const cover = (cursor: string) => {
    if (actionHistory?.isWaiting()) waitingCursor = cursor;
    else lastCursor = cursor;
  };
  const settleWaiting = () => {
    if (!actionHistory?.isWaiting() || unconfirmed.size || needsFullResync) return;
    actionHistory.settle();
    if (waitingCursor) lastCursor = waitingCursor;
    waitingCursor = null;
  };
  let lastEventCursor = opts.events?.initialCursor ?? null;
  let eventStreamEventQueue = Promise.resolve();
  let eventStreamGeneration = 0;
  let replayReady = false;
  let awarenessPeerId: string | null = null;
  let generation: string | null = opts.initialGeneration ?? null;
  let localStateSent = false;
  let needsFullResync = false;
  const unconfirmed = new Map<string, string | null>();
  let unconfirmedBytes = 0;
  const forgetPending = (payload: string) => {
    if (unconfirmed.delete(payload)) unconfirmedBytes -= payload.length;
    publishedAt.delete(payload);
  };
  let unsentBase: string | null | undefined;
  let recoveryText: string | undefined;
  if (opts.initialPending) {
    Y.applyUpdate(doc, opts.initialPending.state, "remote");
    for (const entry of opts.initialPending.pending) {
      Y.applyUpdate(doc, encoding.fromBase64(entry.payload), "remote");
      if (!unconfirmed.has(entry.payload)) unconfirmedBytes += entry.payload.length;
      unconfirmed.set(entry.payload, entry.baseCursor);
    }
    unsentBase =
      opts.initialPending.baseCursor === undefined ? (opts.initialPending.pending[0]?.baseCursor ?? null) : opts.initialPending.baseCursor;
    recoveryText = opts.initialPending.text;
    // Even echoed input retained in offline storage must be reconciled again.
    needsFullResync = true;
  }
  const pendingState = (): SharedTextProviderPendingState => ({
    docId: activeDocId,
    generation,
    state: Y.encodeStateAsUpdate(doc),
    text: recoveryText ?? doc.getText("codemirror").toString(),
    pending: [...unconfirmed].map(([payload, baseCursor]) => ({ payload, baseCursor })),
    baseCursor: unsentBase,
  });
  // Current resend groups reference original pending bytes. Rebuilding a
  // generation releases old groups; only an echo releases the covered input.
  const covering = new Map<string, string[]>();
  let notifyingPending = false;
  const pendingChanged = () => {
    if (notifyingPending || isDisposed) return;
    notifyingPending = true;
    queueMicrotask(() => {
      notifyingPending = false;
      if (!isDisposed) opts.onUnsentChange?.();
    });
  };
  const actionHistory = opts.undoManager
    ? createSharedTextActionHistory(doc, opts.undoManager, pendingChanged, opts.onRetainedColumn)
    : null;

  const send = (request: SharedTextProviderRequest): boolean => {
    if (isDisposed || isTerminated) return false;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(opts.transport.encode(request)));
      return true;
    }
    return false;
  };

  const sendSyncPublish = (
    data: Uint8Array,
    baseCursor = unsentBase === undefined ? (unconfirmed.size ? unconfirmed.values().next().value! : lastCursor) : unsentBase,
    retry = false,
    source?: SharedTextUpdateSource,
  ): boolean => {
    if (generation === null) return false;
    const payload = encoding.toBase64(data);
    if (payload.length > opts.maxSyncPayloadLength) {
      // The exact unsent state remains in recoveryInput().state; sending an
      // oversized update would only loop on the server's existing limit.
      unsentBase = baseCursor;
      needsFullResync = true;
      needsReopen = true;
      pendingChanged();
      // Stop collecting immediately; notify/reconfigure the host only after
      // the native edit which exceeded the budget has left EditorView.update.
      replayReady = false;
      queueMicrotask(() => {
        if (!isDisposed) terminate({ code: "BACKPRESSURE", message: "Websocket backpressure", docId: activeDocId });
      });
      return false;
    }
    // Budget for an original transport envelope plus its covering reconnect
    // envelope. Preserve the triggering update too, then stop through existing
    // recovery. Echo delays cannot grow an unbounded original-payload queue.
    if (!unconfirmed.has(payload) && unconfirmedBytes + payload.length > 2 * opts.maxSyncPayloadLength) {
      unconfirmed.set(payload, baseCursor);
      unconfirmedBytes += payload.length;
      unsentBase = baseCursor;
      needsFullResync = true;
      needsReopen = true;
      pendingChanged();
      // Stop collecting immediately; notify/reconfigure the host only after
      // the native edit which exceeded the budget has left EditorView.update.
      replayReady = false;
      queueMicrotask(() => {
        if (!isDisposed) terminate({ code: "BACKPRESSURE", message: "Websocket backpressure", docId: activeDocId });
      });
      return false;
    }
    if (
      !send({
        type: "syncPublish",
        payload: {
          docId: activeDocId,
          payload,
          generation,
          baseCursor,
          ...(retry ? { retry: true as const } : {}),
          ...(source ? { source } : {}),
        },
      })
    )
      return false;
    if (!unconfirmed.has(payload)) unconfirmedBytes += payload.length;
    unconfirmed.set(payload, baseCursor);
    if (!publishedAt.has(payload)) publishedAt.set(payload, Date.now());
    watchAcknowledgements();
    pendingChanged();
    return true;
  };

  const sendAwarenessPublish = (data: Uint8Array): boolean =>
    send({ type: "awarenessPublish", payload: { docId: activeDocId, payload: encoding.toBase64(data), generation } });

  /** Leading edge at once, then the latest local state once per interval while it keeps changing. */
  const publishOwnAwareness = () => {
    if (awarenessTimer) {
      awarenessDue = true;
      return;
    }
    awarenessDue = false;
    sendAwarenessPublish(awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]));
    awarenessTimer = setTimeout(() => {
      awarenessTimer = null;
      if (awarenessDue && !isDisposed && !isTerminated && replayReady) publishOwnAwareness();
    }, SHARED_TEXT_AWARENESS_INTERVAL_MS);
  };

  const sendReplayRequest = (fromCursor: string | null): boolean =>
    send({ type: "replayRequest", payload: { docId: activeDocId, fromCursor, generation } });

  const sendEventSubscribe = (): boolean => {
    if (!opts.events) return false;
    return send({ type: "subscribe", payload: { fromCursor: lastEventCursor } });
  };

  const sendLocalStateIfNeeded = () => {
    if (!replayReady || localStateSent) return;
    const source = opts.updateSource && ("replay" as const);
    if (needsFullResync) {
      // The full state keeps its original base; replay must never relabel stale
      // unconfirmed input with the server's newly delivered cursor.
      const localState = Y.encodeStateAsUpdate(doc);
      if (localState.length > 0 && !sendSyncPublish(localState, undefined, busyRecovery, source)) return;
      covering.clear();
      covering.set(encoding.toBase64(localState), [...unconfirmed.keys()]);
    } else {
      // Preserve the existing payload-sized resend batches and original bytes.
      const groups: { payloads: string[]; size: number; baseCursor: string | null }[] = [];
      for (const [payload, baseCursor] of unconfirmed) {
        if (!groups.length || groups.at(-1)!.size + payload.length > opts.maxSyncPayloadLength)
          groups.push({ payloads: [], size: 0, baseCursor });
        const group = groups.at(-1)!;
        group.payloads.push(payload);
        group.size += payload.length;
      }
      covering.clear();
      for (const group of groups) {
        const payload =
          group.payloads.length === 1 ? group.payloads[0]! : encoding.toBase64(Y.mergeUpdates(group.payloads.map(encoding.fromBase64)));
        covering.set(payload, group.payloads);
        if (
          generation === null ||
          !send({
            type: "syncPublish",
            payload: { docId: activeDocId, payload, generation, baseCursor: group.baseCursor, ...(source ? { source } : {}) },
          })
        )
          return;
        for (const original of group.payloads) {
          if (!publishedAt.has(original)) publishedAt.set(original, Date.now());
        }
        watchAcknowledgements();
      }
    }
    localStateSent = true;
    if (needsFullResync) {
      needsFullResync = false;
      pendingChanged();
    }
  };

  const clearBusy = () => {
    if (busyTimer) clearTimeout(busyTimer);
    busyTimer = null;
  };

  const clearConnectionTimer = () => {
    if (connectionTimer) clearTimeout(connectionTimer);
    connectionTimer = null;
  };

  const terminate = (error: SharedTextProviderError) => {
    if (isTerminated) return;
    clearBusy();
    clearConnectionTimer();
    stopSessionCheck();
    if (error.reopen) needsReopen = true;
    if (acknowledgementTimer) clearTimeout(acknowledgementTimer);
    acknowledgementTimer = null;
    publishedAt.clear();
    isTerminated = true;
    actionHistory?.cancelPending(new Error(error.message));
    replayReady = false;
    localStateSent = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws && ws.readyState <= WebSocket.OPEN) {
      try {
        ws.close();
      } catch {
        // Ignore close failures. Terminal flow is already enforced via isTerminated.
      }
    }
    opts.onFatal?.(error);
  };

  const retryTimedOutConnection = (socket: WebSocket) => {
    if (isDisposed || isTerminated || ws !== socket) return;
    // A half-open socket need not deliver a close event. Fence its queued
    // callbacks ourselves; the document and original pending bases survive.
    ws = null;
    clearBusy();
    clearConnectionTimer();
    if (acknowledgementTimer) clearTimeout(acknowledgementTimer);
    acknowledgementTimer = null;
    replayReady = false;
    localStateSent = false;
    publishedAt.clear();
    opts.onError?.({
      code: "SYNC_TIMEOUT",
      message: "Synchronization timed out. Your changes remain here; retry or copy your text.",
      docId: activeDocId,
    });
    opts.onConnectionChange?.(false);
    try {
      socket.close();
    } catch {
      /* Reconnect still owns the pending input. */
    }
    if (!isDisposed && !isTerminated) reconnectTimer = setTimeout(connect, opts.reconnectDelayMs(failedConnects++));
  };

  const watchAcknowledgements = () => {
    if (acknowledgementTimer) clearTimeout(acknowledgementTimer);
    acknowledgementTimer = null;
    if (!publishedAt.size || isDisposed || isTerminated) return;
    // Map order is publication order; new typing never postpones the oldest input.
    const oldest = publishedAt.values().next().value;
    if (oldest === undefined) return;
    acknowledgementTimer = setTimeout(
      () => {
        acknowledgementTimer = null;
        if (ws) retryTimedOutConnection(ws);
      },
      Math.max(0, oldest + SHARED_TEXT_ACK_TIMEOUT_MS - Date.now()),
    );
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (isDisposed) return;
    if (origin === "remote" || actionHistory?.isRemoteOrigin(origin)) return;
    recoveryText = doc.getText("codemirror").toString();
    if (opts.onLocalUpdate) {
      const baseCursor = unsentBase === undefined ? (unconfirmed.size ? unconfirmed.values().next().value! : lastCursor) : unsentBase;
      opts.onLocalUpdate({ ...pendingState(), baseCursor });
    }
    if (isTerminated || !replayReady || busyTimer) {
      if (unsentBase === undefined) unsentBase = unconfirmed.size ? unconfirmed.values().next().value : lastCursor;
      needsFullResync = true;
      pendingChanged();
      return;
    }
    if (!sendSyncPublish(update, undefined, undefined, opts.updateSource?.(origin))) {
      if (unsentBase === undefined) unsentBase = unconfirmed.size ? unconfirmed.values().next().value : lastCursor;
      needsFullResync = true;
      pendingChanged();
    }
  };

  const onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (isDisposed || isTerminated) return;
    if (origin === "remote") return;
    if (!replayReady) return;
    if (!added.includes(doc.clientID) && !updated.includes(doc.clientID) && !removed.includes(doc.clientID)) return;
    publishOwnAwareness();
  };

  const parseJsonMessage = (raw: string): SharedTextProviderMessage<Event, Participant> | null => {
    try {
      return opts.transport.decode(JSON.parse(raw));
    } catch {
      return null;
    }
  };

  const handleProviderErrorMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => {
    if (msg.type !== "error") return false;
    const error = msg.payload;
    opts.onError?.(error);
    if (error.reopen === true) {
      needsReopen = true;
      terminate(error);
      return true;
    }
    if (error.code === "STORAGE_EXHAUSTED") {
      storageFailures += 1;
      if (storageFailures >= MAX_SHARED_TEXT_STORAGE_RETRIES) terminate(error);
      return true;
    }
    if (error.code === "BUSY") {
      needsFullResync = true;
      busyRecovery = true;
      // Keep the socket and journal. Coalesce rejections into one jittered retry
      // and pause new publications while the document owner is contended.
      if (!busyTimer) {
        if (acknowledgementTimer) clearTimeout(acknowledgementTimer);
        acknowledgementTimer = null;
        publishedAt.clear();
        busyTimer = setTimeout(
          () => {
            busyTimer = null;
            if (isDisposed || isTerminated || !replayReady) return;
            localStateSent = false;
            sendLocalStateIfNeeded();
          },
          opts.reconnectDelayMs(busyAttempts++) * (0.5 + Math.random()),
        );
      }
      return true;
    }
    if (error.code === BUSY_ERROR_CODE || error.code === "DOCUMENT_FROZEN") {
      // Unacknowledged input stays pending; the next replay resends it after the backoff.
      ws?.close();
      return true;
    }
    if (error.code === "RESYNC_REQUIRED") {
      lastCursor = null;
      replayReady = false;
    }
    if (error.code === "DOCUMENT_CLOSED" || terminalErrorCodes.has(error.code)) {
      terminate(error);
    }
    return true;
  };

  const handleEventErrorMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => {
    if (msg.type !== "eventError") return false;
    const error = msg.payload;
    if (error.code === "RESYNC_REQUIRED") lastEventCursor = null;
    opts.events?.onError?.(error);
    if (msg.terminal) terminate(error);
    else ws?.close();
    return true;
  };

  const handleEventReadyMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => msg.type === "eventReady";

  const handleEventMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => {
    if (msg.type !== "event") return false;
    if (!opts.events) return true;
    const { event, cursor } = msg.payload;
    if (msg.payload.historyIncomplete) opts.onHistoryIncomplete?.();
    const connection = eventStreamGeneration;
    eventStreamEventQueue = eventStreamEventQueue
      .then(async () => {
        if (connection !== eventStreamGeneration || isDisposed || isTerminated) return;
        if (!opts.events?.onEvent) throw new Error("Workspace event handler missing");
        await opts.events.onEvent(event, cursor);
        if (connection === eventStreamGeneration && cursor) {
          lastEventCursor = cursor;
          opts.events.onCursorChange?.(cursor);
        }
      })
      .catch(() => {
        if (connection !== eventStreamGeneration || isDisposed || isTerminated) return;
        ws?.close();
      });
    return true;
  };

  const handleReplayReadyMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => {
    if (msg.type !== "replayReady") return false;
    const payload = msg.payload;
    // A socket can still deliver queued messages after a terminal error; the editor must stay stopped.
    if (payload.docId !== activeDocId || isTerminated) return true;
    if (typeof payload.generation !== "string" || !payload.generation || (generation !== null && generation !== payload.generation)) {
      needsReopen = true;
      terminate({
        code: "RESYNC_REQUIRED",
        message: opts.generationMessages?.changed ?? "The document changed. Copy unsent text before reopening it",
        docId: activeDocId,
      });
      return true;
    }
    generation = payload.generation;
    clearConnectionTimer();
    awarenessPeerId = typeof payload.peerId === "string" ? payload.peerId : null;
    replayReady = true;
    if (typeof payload.cursor === "string") cover(payload.cursor);
    // Reading works again, but with edits still unsent only their echo proves that storage accepts writes,
    // so backoff and storage budget keep counting until then.
    if (!needsFullResync && unconfirmed.size === 0) {
      failedConnects = 0;
      storageFailures = 0;
    }
    opts.onReady?.();
    sendLocalStateIfNeeded();
    // A new connection always receives the current cursor at once; a pending throttled frame is covered by it.
    awarenessDue = false;
    sendAwarenessPublish(awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]));
    return true;
  };

  const handlePresenceMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => {
    if (msg.type !== "presence") return false;
    if (isTerminated || msg.payload.docId !== activeDocId) return true;
    if (msg.payload.generation !== undefined && msg.payload.generation !== generation) return true;
    opts.onPresenceChange?.(msg.payload.participants);
    return true;
  };

  const handlePushMessage = (msg: SharedTextProviderMessage<Event, Participant>): boolean => {
    if (msg.type !== "syncPush" && msg.type !== "awarenessPush") return false;

    const payload = msg.payload;

    if (isTerminated || payload.docId !== activeDocId || !Array.isArray(payload.updates)) return true;
    if (typeof payload.generation === "string") {
      if ((!opts.allowUnversionedUpdates && !payload.generation) || (generation !== null && generation !== payload.generation)) {
        needsReopen = true;
        terminate({
          code: "RESYNC_REQUIRED",
          message: opts.generationMessages?.restored ?? "The document was restored. Copy unsent text before reopening it",
          docId: activeDocId,
        });
        return true;
      }
      if (payload.snapshot === true || generation === null) generation = payload.generation;
    }
    if (msg.type === "syncPush" && payload.historyIncomplete === true) opts.onHistoryIncomplete?.();
    const snapshotUpdates: Uint8Array[] = [];
    let snapshotCursor: string | null = null;
    for (const update of payload.updates) {
      if (typeof update.payload !== "string") continue;
      try {
        if (
          (!opts.allowUnversionedUpdates && !(update.generation ?? payload.generation)) ||
          (generation !== null && typeof update.generation === "string" && update.generation !== generation)
        ) {
          if (generation !== null && update.generation !== undefined && opts.isEarlierGeneration?.(update.generation, generation)) {
            // A server action from before a restore must never touch its replacement.
            if (msg.type === "syncPush" && typeof update.cursor === "string") cover(update.cursor);
            continue;
          }
          needsReopen = true;
          terminate({
            code: "RESYNC_REQUIRED",
            message: opts.generationMessages?.restored ?? "The document was restored. Copy unsent text before reopening it",
            docId: activeDocId,
          });
          return true;
        }
        if (msg.type === "syncPush") {
          if (payload.snapshot === true && actionHistory?.hasPending())
            throw new Error("The table action could not be confirmed before reloading its history");
          const bytes = encoding.fromBase64(update.payload);
          // New adapters may put the lineage on each ordered update. Bind only
          // after validating the first payload, before a later ready can label it.
          if (generation === null && update.generation) {
            Y.decodeUpdate(bytes);
            generation = update.generation;
          }
          if (actionHistory)
            actionHistory.receive(
              {
                update: bytes,
                actionId: typeof update.actionId === "string" ? update.actionId : undefined,
                cursor: typeof update.cursor === "string" ? update.cursor : undefined,
                retained: update.retainedColumn === true,
              },
              payload.snapshot !== true && (unconfirmed.size > 0 || needsFullResync),
            );
          else {
            Y.decodeUpdate(bytes);
            Y.applyUpdate(doc, bytes, "remote");
          }
          if (payload.snapshot === true && opts.onSnapshot) {
            snapshotUpdates.push(bytes);
            if (typeof update.cursor === "string") snapshotCursor = update.cursor;
          }
          const covered = covering.get(update.payload);
          const echoed = unconfirmed.has(update.payload) || covered !== undefined;
          if (covered) {
            for (const payload of covered) forgetPending(payload);
            covering.delete(update.payload);
          } else forgetPending(update.payload);
          watchAcknowledgements();
          if (echoed) {
            busyAttempts = 0;
            if (!unconfirmed.size && !needsFullResync) busyRecovery = false;
            if (!unconfirmed.size) covering.clear();
            failedConnects = 0;
            storageFailures = 0;
            if (!unconfirmed.size && !needsFullResync) {
              unsentBase = undefined;
              recoveryText = undefined;
            }
            pendingChanged();
          }
          if (typeof update.cursor === "string") cover(update.cursor);
          settleWaiting();
        } else {
          if (awarenessPeerId !== null && update.originPeerId === awarenessPeerId) continue;
          awarenessProtocol.applyAwarenessUpdate(awareness, encoding.fromBase64(update.payload), "remote");
        }
      } catch {
        if (msg.type === "syncPush") {
          const error = {
            code: "INVALID_PAYLOAD",
            message: "Shared editing stopped because an update could not be applied",
            docId: activeDocId,
          };
          opts.onError?.(error);
          terminate(error);
          return true;
        }
        // Awareness does not advance document history.
      }
    }

    if (msg.type === "syncPush" && payload.snapshot === true && snapshotUpdates.length && generation !== null) {
      opts.onSnapshot?.({ docId: activeDocId, generation, state: Y.mergeUpdates(snapshotUpdates), cursor: snapshotCursor });
    }

    return true;
  };

  const handleJsonMessage = (raw: string) => {
    const msg = parseJsonMessage(raw);
    if (!msg) return;

    if (handleProviderErrorMessage(msg)) return;
    if (handleEventErrorMessage(msg)) return;
    if (handleEventReadyMessage(msg)) return;
    if (handleEventMessage(msg)) return;
    if (handleReplayReadyMessage(msg)) return;
    if (handlePresenceMessage(msg)) return;
    handlePushMessage(msg);
  };

  /**
   * Asks Cloud over HTTP whether the sign-in ended after a connection the server never answered. Only a 401 ends the
   * session as `SESSION_EXPIRED`; any other answer, a network failure or another origin leaves the reconnect as it is.
   */
  const checkSessionAfterUnansweredConnection = () => {
    if (sessionCheck || isDisposed || isTerminated || typeof fetch !== "function" || typeof location === "undefined") return;
    const url = new URL(SESSION_CHECK_PATH, new URL(opts.transport.url, location.href));
    if (url.protocol === "wss:") url.protocol = "https:";
    else if (url.protocol === "ws:") url.protocol = "http:";
    if (url.origin !== location.origin) return;
    const controller = new AbortController();
    sessionCheck = controller;
    void fetch(url, { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then((response) => {
        void response.body?.cancel().catch(() => undefined);
        if (response.status !== 401 || controller.signal.aborted || isDisposed || isTerminated) return;
        const error = { ...SESSION_EXPIRED_ERROR };
        opts.onError?.(error);
        terminate(error);
      })
      .catch(() => undefined)
      .finally(() => {
        if (sessionCheck === controller) sessionCheck = null;
      });
  };

  const connect = () => {
    if (isDisposed || isTerminated) return;

    eventStreamGeneration += 1;
    eventStreamEventQueue = Promise.resolve();
    // The replay begins at the last change that this document holds, so what waited comes again.
    actionHistory?.forgetWaiting();
    waitingCursor = null;
    const socket = new WebSocket(opts.transport.url);
    ws = socket;
    // OPEN alone does not establish a usable editor. A stalled handshake or
    // replay must retry even when no update has been published yet.
    clearConnectionTimer();
    connectionTimer = setTimeout(() => retryTimedOutConnection(socket), SHARED_TEXT_ACK_TIMEOUT_MS);

    let answered = false;
    socket.onopen = () => {
      if (ws !== socket) return;
      opts.onConnectionChange?.(true);
      replayReady = false;
      localStateSent = false;
      sendEventSubscribe();
      sendReplayRequest(lastCursor);
    };

    socket.onmessage = (event) => {
      if (ws !== socket) return;
      if (!answered) {
        // The server accepted this connection, so the sign-in held.
        answered = true;
        stopSessionCheck();
      }
      if (typeof event.data === "string") handleJsonMessage(event.data);
    };

    socket.onclose = (event) => {
      if (ws !== socket) return;
      clearBusy();
      clearConnectionTimer();
      if (acknowledgementTimer) clearTimeout(acknowledgementTimer);
      acknowledgementTimer = null;
      publishedAt.clear();
      opts.onConnectionChange?.(false);
      replayReady = false;
      localStateSent = false;

      const closeError =
        event.code === TRY_AGAIN_LATER
          ? null
          : (sessionExpiredClose(event.code, event.reason ?? "") ?? opts.transport.closeError(event.code, event.reason ?? ""));
      if (closeError) {
        opts.onError?.(closeError);
        terminate(closeError);
        return;
      }

      // `STREAM_FAILED` and plain drops keep `lastCursor`: the next replay
      // resumes after it instead of resending the stored snapshot. Only
      // `RESYNC_REQUIRED` cleared the cursor above.
      if (!isDisposed && !isTerminated) {
        reconnectTimer = setTimeout(connect, opts.reconnectDelayMs(failedConnects));
        failedConnects += 1;
        if (!answered && event.code !== TRY_AGAIN_LATER) checkSessionAfterUnansweredConnection();
      }
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      socket.close();
    };
  };

  doc.on("update", onDocUpdate);
  awareness.on("update", onAwarenessUpdate);
  const isLive = (): boolean =>
    !isDisposed && !isTerminated && replayReady && generation !== null && !needsFullResync && actionHistory !== undefined;

  return {
    connect,
    /** Retry a dropped connection immediately, without reviving terminal sessions. */
    reconnectNow: (): void => {
      if (isDisposed || isTerminated || (ws && ws.readyState <= WebSocket.OPEN)) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      failedConnects = 0;
      connect();
    },
    undo: () => {
      if (actionHistory?.nextStructural("undo") && (isDisposed || isTerminated || !replayReady || needsFullResync || unconfirmed.size))
        return Promise.reject(new Error("The editor must finish synchronizing before changing the table structure"));
      return actionHistory?.undo() ?? Promise.resolve(null);
    },
    redo: () => {
      if (actionHistory?.nextStructural("redo") && (isDisposed || isTerminated || !replayReady || needsFullResync || unconfirmed.size))
        return Promise.reject(new Error("The editor must finish synchronizing before changing the table structure"));
      return actionHistory?.redo() ?? Promise.resolve(null);
    },
    isUndoing: () => actionHistory?.isUndoing() ?? false,
    /** True only while the answer to an own table action changes the text; an undo of one counts for `isUndoing`. */
    isAnswering: () => actionHistory?.isAnswering() ?? false,
    groupUndo: () => actionHistory?.groupUndo() ?? (() => {}),
    canUndo: () => actionHistory?.canUndo() ?? false,
    canRedo: () => actionHistory?.canRedo() ?? false,
    setInverseHandler: (handler: (request: SharedTextInverseRequest) => Promise<void>) => actionHistory?.setInverseHandler(handler),
    /** Exporting state does not acknowledge durable storage, even when hasUnsentChanges() is false. */
    pendingState,
    recoveryInput: () => ({
      state: Y.encodeStateAsUpdate(doc),
      text: recoveryText ?? doc.getText("codemirror").toString(),
      pending: [...unconfirmed].map(([payload, baseCursor]) => ({ payload, baseCursor })),
      baseCursor: unsentBase,
    }),
    /** Whether server actions are possible at all, also while earlier input is still on its way. */
    isLive,
    /** Server actions wait for replay coverage and all local updates to be echoed. */
    canStructure: (): boolean => isLive() && unconfirmed.size === 0 && !actionHistory?.hasPending(),
    generation: (): string | null => generation,
    beginAction: (actionId: string) => {
      if (isDisposed || isTerminated || !replayReady || generation === null || needsFullResync || unconfirmed.size || !actionHistory)
        throw new Error("The editor must finish synchronizing before changing the table structure");
      return actionHistory.begin(actionId);
    },
    /** Local edits the server has not echoed yet. */
    hasUnsentChanges: (): boolean => needsFullResync || unconfirmed.size > 0,
    /** Reconnect after a terminal error, used after the person signs in again. */
    resume: (): "resumed" | "reopen" | "unavailable" => {
      if (needsReopen) return "reopen";
      if (!isTerminated || isDisposed) return "unavailable";
      isTerminated = false;
      failedConnects = 0;
      connect();
      return "resumed";
    },
    dispose: () => {
      clearBusy();
      clearConnectionTimer();
      stopSessionCheck();
      isDisposed = true;
      actionHistory?.dispose();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (awarenessTimer) clearTimeout(awarenessTimer);
      if (acknowledgementTimer) clearTimeout(acknowledgementTimer);
      awarenessProtocol.removeAwarenessStates(awareness, [doc.clientID], "disconnect");
      doc.off("update", onDocUpdate);
      awareness.off("update", onAwarenessUpdate);
      if (ws) {
        ws.close();
        ws = null;
      }
    },
  };
}

/** Provider handle: transport controls, own history, generation and exact pending recovery state. */
export type SharedTextProvider = ReturnType<typeof createSharedTextProvider>;
