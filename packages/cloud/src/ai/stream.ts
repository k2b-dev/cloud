import { PayloadTooLargeError } from "@k2b/sync";
import { lazySync } from "../_internal/process-sync";
import { viewForm } from "../blocks/view-form";
import { watchAppAccess, watchCredentialExpiry } from "../server/middleware/app-access";
import { logger } from "../services/logging";
import { latestTopicCursor } from "../services/topic-cursor";
import { projectAiChoices, viewChoice } from "./choices";
import type { AiConversationWatch } from "./conversation-watchers";
import { AI_LIVE_SNAPSHOT_INTERVAL_MS } from "./live-interval";
import type { AiOriginViewer } from "./message-origin";
import { latestAiNextMessage } from "./next-message-store";
import { type AiPageReader, aiEventForPage } from "./page-view-level";
import {
  type AiStreamEvent,
  type AiTurnBlock,
  type AiTurnSnapshot,
  type AiWireEvent,
  isNewerWireEvent,
  reconcileResolvedTurnActions,
  steerAppliedBlockId,
  steerMessageBlockId,
} from "./protocol";
import {
  messagesNeedChoiceContext,
  projectPublicAiStoredMessages,
  publicAiStoredMessages,
  publicAiTurnBlock,
  publicAiWireEvent,
  withCurrentAppNames,
} from "./public-projection";
import { publicAiToolBlock, publicAiToolEvent } from "./public-tool-input";
import { capabilityResultView } from "./result-view";
import { aiConversations } from "./store";
import { isLocalStep, isLocalStepOfOthers } from "./turn-writer";
import type { AiConversation, AiConversationDraft } from "./types";

const log = logger("ai:stream");

/**
 * Bytes an SSE reader may leave unread before its stream ends, the live
 * socket's send-buffer limit. The check runs before each event, so the queue
 * can exceed it by the event that crosses it, and a state snapshot or a
 * finished turn with its messages can be larger than one live event. The
 * reconnect starts from a fresh state snapshot, so ending the stream loses
 * nothing durable.
 */
const AI_STREAM_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/**
 * Interval at which a turn worker saves its live state (ai.turns.live_blocks).
 * The saved state lags the live stream by at most one interval.
 */
export { AI_LIVE_SNAPSHOT_INTERVAL_MS } from "./live-interval";

/**
 * Reads of the saved live state a stream makes while it waits for an event it
 * could not pass on live, one interval apart. The worker saves within one
 * interval; the rest covers a slow database before the stream continues with
 * the state it has.
 */
const AI_STREAM_CATCH_UP_READS = 5;

/**
 * Raw topic events: the wire protocol, plus the marker a publisher sends in
 * place of an event that exceeds the topic's payload limit. Streams never pass
 * the marker on; they send the turn's saved state instead, which holds the
 * event in full.
 */
export type AiLiveTopicEvent =
  | AiWireEvent
  | (Pick<AiWireEvent, "v" | "conversationId" | "turnId" | "attempt" | "seq"> & { type: "oversized"; replaces: AiWireEvent["type"] });

/**
 * Live fanout for wire events. Events carry their full payload so the SSE hot
 * path never touches Postgres; durable state lives in ai.messages plus the
 * throttled ai.turns.live_blocks snapshot.
 */
export const aiStreamTopic = lazySync((sync) =>
  sync.topic<AiLiveTopicEvent | { type: "suggestion_saved"; conversationId: string; turnId: string; userId: string }>({
    id: "cloud-ai-stream",
    owner: "cloud",
    retention: { maxAgeMs: 15 * 60 * 1000, maxBytes: 256 * 1024 * 1024 },
    maxPayloadBytes: 257 * 1024,
  }),
);

export type AiTurnControlEvent = { type: "abort" | "interrupt"; conversationId: string; turnId: string };

export const aiTurnControlsTopic = lazySync((sync) =>
  sync.topic<AiTurnControlEvent>({
    id: "cloud-ai-turn-controls",
    owner: "cloud",
    // Abort signals are rare and tiny (5 KiB cap): 4 MiB keeps ~800 of them
    // across the 15-minute window.
    retention: { maxAgeMs: 15 * 60 * 1000, maxBytes: 4 * 1024 * 1024 },
    maxPayloadBytes: 5 * 1024,
  }),
);

/** One SQL-free control subscription per active worker, closed when the attempt ends. */
export const subscribeAiTurnInterrupts = async (input: {
  conversationId: string;
  turnId: string;
  onInterrupt: () => void;
}): Promise<() => Promise<void>> => {
  const controls = aiTurnControlsTopic();
  const after = (await controls.latestCursor({ tenantId: input.conversationId })) ?? controls.cursorAt(0);
  const controller = new AbortController();
  const task = (async () => {
    try {
      for await (const event of controls.hub({ tenantId: input.conversationId }).subscribe({ after, signal: controller.signal })) {
        if (event.data.turnId === input.turnId && event.data.type === "interrupt") input.onInterrupt();
      }
    } catch {
      // The existing lease heartbeat reconciles the durable cancellation flag.
    }
  })();
  return async () => {
    controller.abort();
    await task;
  };
};

const publishLiveTopicEvent = async (event: AiLiveTopicEvent): Promise<void> => {
  await aiStreamTopic().publish({
    tenantId: event.conversationId,
    orderingKey: event.turnId,
    data: event,
    // A turn ends once. A stop or the sweep numbers the end from the saved state, which can lag the live events, so
    // its position may repeat one of theirs and must not count as a duplicate of it.
    idempotencyKey: event.type === "turn_finished" ? `wire:${event.turnId}:finished` : `wire:${event.turnId}:${event.attempt}:${event.seq}`,
  });
};

/**
 * Publish a wire event. An event over the topic's payload limit, such as a
 * tool block with a large result, goes out as an `oversized` marker with the
 * same position; streams then send the saved state, which holds it in full.
 */
export const publishAiWireEvent = async (event: AiWireEvent): Promise<void> => {
  try {
    await publishLiveTopicEvent(publicAiToolEvent(publicAiWireEvent(event)));
  } catch (error) {
    if (!(error instanceof PayloadTooLargeError)) throw error;
    const { v, conversationId, turnId, attempt, seq } = event;
    await publishLiveTopicEvent({ v, conversationId, turnId, attempt, seq, type: "oversized", replaces: event.type });
  }
};

// Only a notification. Personal text never enters the shared topic.
export const publishAiSuggestionSaved = async (target: { conversationId: string; turnId: string; userId: string }) => {
  const { conversationId, turnId, userId } = target;
  await aiStreamTopic().publish({
    tenantId: conversationId,
    orderingKey: turnId,
    data: { type: "suggestion_saved", conversationId, turnId, userId },
    idempotencyKey: `wire:${turnId}:suggestion`,
  });
};

export const publishAiTurnAbort = async (input: { conversationId: string; turnId: string }): Promise<void> => {
  await aiTurnControlsTopic().publish({
    tenantId: input.conversationId,
    orderingKey: input.turnId,
    data: { type: "abort", conversationId: input.conversationId, turnId: input.turnId },
    idempotencyKey: `turn-abort:${input.turnId}`,
  });
};

export const publishAiTurnInterrupt = async (input: { conversationId: string; turnId: string; requestId: string }): Promise<void> => {
  await aiTurnControlsTopic().publish({
    tenantId: input.conversationId,
    orderingKey: input.turnId,
    data: { type: "interrupt", conversationId: input.conversationId, turnId: input.turnId },
    // One signal per Send now request; a retry after "not sent" targets the same turn again.
    idempotencyKey: `turn-interrupt:${input.turnId}:${input.requestId}`,
  });
};

const encoder = new TextEncoder();
const DEFAULT_HEARTBEAT_MS = 5_000;

export const sseHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

export const encodeSseEvent = (event: AiStreamEvent): Uint8Array =>
  encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

export const encodeSseHeartbeat = (): Uint8Array => encoder.encode(": heartbeat\n\n");

const turnSnapshotFromActive = (active: NonNullable<Awaited<ReturnType<typeof aiConversations.getActiveTurn>>>): AiTurnSnapshot => ({
  turnId: active.turn.shortId,
  attempt: active.turn.attempt,
  status: active.turn.status,
  seq: active.liveSeq,
  blocks: active.liveBlocks
    .map(publicAiToolBlock)
    .map(publicAiTurnBlock)
    .map((block) =>
      block.kind === "tool" && block.status === "completed" && !block.isError
        ? { ...block, view: capabilityResultView(block.result, block.name) ?? undefined }
        : block,
    ),
  modelId: active.turn.modelId,
  createdAt: active.turn.createdAt,
  actionWaitMs: active.actionWaitMs,
  waitingSince: active.waitingSince,
});

const waitsForLocalClient = (block: AiTurnBlock): block is Extract<AiTurnBlock, { kind: "tool" }> =>
  block.kind === "tool" && block.status === "awaiting_client" && isLocalStep(block.name);

/** The blocks as this reader gets them: a step on the computer of somebody else never waits for the client of the reader. */
const blocksForReader = async (blocks: AiTurnBlock[], turn: { conversationId: string; turnId: string }, reader: AiOriginViewer) => {
  if (!blocks.some(waitsForLocalClient)) return blocks;
  const config = await aiConversations.getTurnRunConfig(turn);
  return blocks.map((block) =>
    waitsForLocalClient(block) && isLocalStepOfOthers(block.name, reader.userId, config?.actor)
      ? { ...block, status: "running" as const }
      : block,
  );
};

/** Initial history window; older messages load on demand while scrolling up. */
export const AI_STREAM_INITIAL_MESSAGE_LIMIT = 100;

type AiStreamSnapshot = {
  state: Extract<AiStreamEvent, { type: "state" }>;
  /** Internal id of the active turn in `state`. */
  activeTurnId: string | null;
};

/** Origins follow the viewer; Code approvals retain their review locale. Both public filters apply on every read path. */
export const loadAiStreamState = async (
  conversation: AiConversation,
  viewerUserId: string | null | undefined,
  originViewer: AiOriginViewer & { locale: string },
): Promise<Extract<AiStreamEvent, { type: "state" }>> => (await loadStreamSnapshot(conversation, viewerUserId, originViewer)).state;

const loadStreamSnapshot = async (
  conversation: AiConversation,
  viewerUserId: string | null | undefined,
  originViewer: AiOriginViewer & { locale: string },
): Promise<AiStreamSnapshot> => {
  const [page, active] = await Promise.all([
    aiConversations.listMessagesPage({ conversationId: conversation.id, limit: AI_STREAM_INITIAL_MESSAGE_LIMIT }),
    aiConversations.getActiveTurn({ conversationId: conversation.id }),
  ]);
  const snapshot = active ? turnSnapshotFromActive(active) : null;
  // The choice history is read at most once, and only when the page or the running turn shows a choice.
  const choiceContext = messagesNeedChoiceContext(page.messages, snapshot?.blocks)
    ? await aiConversations.listChoiceMessages({ conversationId: conversation.id, fromSeq: page.messages[0]?.seq })
    : [];
  if (snapshot && choiceContext.length) {
    const choices = projectAiChoices(choiceContext);
    const byCall = new Map(
      choices.flatMap((stored) =>
        stored.loopId === active!.turn.id && stored.message.role === "tool_result" && (stored.meta?.resultChoice || stored.meta?.resultForm)
          ? [[stored.message.callId, { choice: stored.meta.resultChoice, form: stored.meta.resultForm }] as const]
          : [],
      ),
    );
    snapshot.blocks = snapshot.blocks.map((block) =>
      block.kind === "tool" && byCall.has(block.callId) ? { ...block, ...byCall.get(block.callId) } : block,
    );
  }
  if (snapshot) {
    const [steers, resolvedActions] = await Promise.all([
      aiConversations.listTurnSteers({ conversationId: conversation.id, turnId: active!.turn.id }),
      aiConversations.listResolvedPendingActions({ conversationId: conversation.id, turnId: active!.turn.id }),
    ]);
    snapshot.blocks = reconcileResolvedTurnActions(snapshot.blocks, resolvedActions);
    const known = new Set(snapshot.blocks.map((block) => block.id));
    for (const steer of steers) {
      if (steer.status === "discarded" || known.has(steerMessageBlockId(steer.id))) continue;
      snapshot.blocks.push({
        id: steerMessageBlockId(steer.id),
        kind: "steer_message",
        steerId: steer.id,
        text: steer.text,
        status: steer.status === "pending" ? "pending" : "consumed",
      });
      if (steer.status === "consumed" && !known.has(steerAppliedBlockId(steer.id))) {
        snapshot.blocks.push({ id: steerAppliedBlockId(steer.id), kind: "steer_applied", steerId: steer.id });
      }
    }
    snapshot.blocks = await blocksForReader(snapshot.blocks, { conversationId: conversation.id, turnId: active!.turn.id }, originViewer);
  }
  return {
    state: {
      type: "state",
      conversation: { ...conversation, id: conversation.shortId },
      messages: await publicAiStoredMessages(page.messages, conversation, viewerUserId, originViewer, choiceContext),
      hasMoreMessages: page.hasMore,
      activeTurn: snapshot,
    },
    activeTurnId: snapshot ? active!.turn.id : null,
  };
};

type SnapshotTailItem<TSnapshot, TEvent> = { kind: "snapshot"; value: TSnapshot } | { kind: "event"; value: TEvent };

async function* streamSnapshotThenTail<TCursor, TSnapshot, TEvent>(input: {
  captureCursor: () => Promise<TCursor>;
  loadSnapshot: () => Promise<TSnapshot>;
  tail: (cursor: TCursor) => AsyncIterable<TEvent>;
}): AsyncGenerator<SnapshotTailItem<TSnapshot, TEvent>> {
  const cursor = await input.captureCursor();
  yield { kind: "snapshot", value: await input.loadSnapshot() };
  for await (const event of input.tail(cursor)) yield { kind: "event", value: event };
}

/** Position of the turn a stream follows: internal id, public id, and the newest event it passed on. */
type StreamPosition = { turnId: string; publicTurnId: string; attempt: number; seq: number; finished: boolean };

const positionOf = (snapshot: AiStreamSnapshot): StreamPosition | null => {
  const active = snapshot.state.activeTurn;
  if (!active || !snapshot.activeTurnId) return null;
  return { turnId: snapshot.activeTurnId, publicTurnId: active.turnId, attempt: active.attempt, seq: active.seq, finished: false };
};

/**
 * Whether the stream has to send the saved state before `event`: the event
 * was too large for the live topic, events of the turn went missing, or the
 * turn's start or the previous turn's end did not arrive. Each attempt numbers
 * its events without holes, starts with `turn_started`, and a turn ends with
 * `turn_finished` before the next one starts.
 */
const needsSavedState = (event: AiLiveTopicEvent, current: StreamPosition | null, reloadedTurns: ReadonlySet<string>): boolean => {
  if (current?.turnId === event.turnId) {
    if (current.finished || event.type === "turn_finished" || !isNewerWireEvent(event, current)) return false;
    if (event.type === "oversized") return true;
    if (event.type === "turn_started") return false;
    return event.attempt > current.attempt || event.seq > current.seq + 1;
  }
  if (event.type === "turn_started") return Boolean(current && !current.finished);
  return !reloadedTurns.has(event.turnId);
};

/** Whether a saved state at `saved` already holds `event`: its turn ended, another turn runs, or the state reached it. */
const holdsEvent = (saved: { turnId: string; attempt: number; seq: number } | null, event: AiLiveTopicEvent): boolean =>
  !saved || saved.turnId !== event.turnId || !isNewerWireEvent(event, saved);

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * The saved state once it holds `event`, or the newest one after a bounded wait. The stream may have opened long
 * ago, so the conversation is read again: its draft and run status have moved on since. Null once the conversation
 * is archived or deleted.
 */
const loadStreamSnapshotWith = async (
  conversation: AiConversation,
  event: AiLiveTopicEvent,
  signal: AbortSignal,
  viewerUserId: string | null | undefined,
  originViewer: AiOriginViewer & { locale: string },
): Promise<AiStreamSnapshot | null> => {
  for (let read = 1; read < AI_STREAM_CATCH_UP_READS && !signal.aborted; read++) {
    const active = await aiConversations.getActiveTurn({ conversationId: conversation.id });
    if (holdsEvent(active && { turnId: active.turn.id, attempt: active.turn.attempt, seq: active.liveSeq }, event)) break;
    await pause(AI_LIVE_SNAPSHOT_INTERVAL_MS, signal);
  }
  const current = await aiConversations.getConversationUnchecked({ conversationId: conversation.id });
  if (!current) return null;
  const snapshot = await loadStreamSnapshot(current, viewerUserId, originViewer);
  if (!signal.aborted && !holdsEvent(positionOf(snapshot), event)) {
    // Readers miss this turn's events up to the event until it ends.
    log.warn("AI conversation stream continues without an event the saved state does not hold", {
      conversationId: conversation.id,
      turnId: event.turnId,
      attempt: event.attempt,
      seq: event.seq,
    });
  }
  return snapshot;
};

/**
 * Transport-neutral conversation stream: one `state` snapshot, then the live
 * tail. SSE and WebSocket adapters must both consume this feed.
 *
 * The topic cursor is grabbed before the snapshot is loaded, so every event
 * that races the snapshot is replayed from the tail and deduplicated via
 * (attempt, seq). The saved snapshot can lag the live stream by one save
 * interval, and a live event can be too large for the topic or get lost. The
 * feed therefore checks that each turn's events follow without holes. When
 * one is missing, it sends a fresh `state` once the saved state holds the
 * event, and continues after it, so readers never see a hole. A memoized
 * per-conversation hub preserves this snapshot race guarantee. While a
 * conversation has subscribers it costs one full-topic follower per process
 * (Sync filters tenants locally); the hub retires when the last subscriber
 * leaves. live() has no subscription-ready barrier.
 */
export async function* streamAiConversationEvents(input: {
  conversation: AiConversation;
  viewerUserId?: string | null;
  originViewer: AiOriginViewer & { locale: string };
  signal: AbortSignal;
}): AsyncGenerator<AiStreamEvent> {
  let current: StreamPosition | null = null;
  // Turns the stream reloaded the state for, once each; later events of one the state does not show are stale.
  const reloadedTurns = new Set<string>();
  for await (const item of streamSnapshotThenTail({
    captureCursor: () => latestTopicCursor({ topic: aiStreamTopic(), resourceId: "cloud-ai-stream", tenantId: input.conversation.id }),
    loadSnapshot: () => loadStreamSnapshot(input.conversation, input.viewerUserId, input.originViewer),
    tail: (after) => aiStreamTopic().hub({ tenantId: input.conversation.id }).subscribe({ after, signal: input.signal }),
  })) {
    if (item.kind === "snapshot") {
      yield item.value.state;
      current = positionOf(item.value);
      continue;
    }

    const event = item.value.data;
    if (event.type === "suggestion_saved") {
      if (event.userId !== input.viewerUserId || (current && current.turnId !== event.turnId)) continue;
      const latest = await latestAiNextMessage(input.conversation.id, input.viewerUserId);
      if (latest && !latest.suggestion.dismissedAt) yield { type: "next_message", ...latest };
      continue;
    }
    const choiceChanged =
      event.type === "message_saved" &&
      (event.message.meta?.choice ||
        event.message.meta?.form ||
        (event.message.message.role === "tool_result" &&
          (() => {
            const view = capabilityResultView(event.message.message.result);
            return view && (viewChoice(view) || viewForm(view.blocks));
          })()));
    if (choiceChanged || needsSavedState(event, current, reloadedTurns)) {
      reloadedTurns.add(event.turnId);
      const snapshot = await loadStreamSnapshotWith(input.conversation, event, input.signal, input.viewerUserId, input.originViewer);
      // A conversation that was archived or deleted ends the stream; the reader's reconnect gets the route's answer.
      if (input.signal.aborted || !snapshot) return;
      yield snapshot.state;
      current = positionOf(snapshot);
    }

    if (current?.turnId === event.turnId) {
      if (current.finished) continue;
      // A turn ends once; the sweep and a stop number its end from the saved state, which can lag the live events.
      if (event.type !== "turn_finished" && !isNewerWireEvent(event, current)) continue;
    } else if (reloadedTurns.has(event.turnId)) {
      // The stream reloaded the state for this turn, and the newest state does not show it: the turn has ended, and that
      // state holds its outcome, so nothing of it is replayed. Its end still goes out while no other turn runs, so a
      // reader that waits for it sees the turn end.
      if (event.type !== "turn_finished" || current) continue;
    } else if (event.type !== "turn_started") {
      continue;
    }
    const publicTurnId =
      current?.turnId === event.turnId
        ? current.publicTurnId
        : (await aiConversations.getTurn({ conversationId: input.conversation.id, turnId: event.turnId }))?.shortId;
    if (!publicTurnId) continue;
    // A turn end numbered behind the passed events leaves the position where it was.
    const position = current?.turnId === event.turnId && !isNewerWireEvent(event, current) ? current : event;
    current = {
      turnId: event.turnId,
      publicTurnId,
      attempt: position.attempt,
      seq: position.seq,
      finished: event.type === "turn_finished",
    };
    // The saved state sent above holds what the marker replaced. Should the wait have run out, the stream still
    // continues after this position instead of waiting for the same event again.
    if (event.type === "oversized") continue;
    if (event.type === "turn_finished") {
      const messages = await aiConversations
        .listTurnMessages({ conversationId: event.conversationId, loopId: event.turnId })
        .catch(() => []);
      yield {
        ...event,
        conversationId: input.conversation.shortId,
        turnId: publicTurnId,
        messages: await publicAiStoredMessages(messages, input.conversation, input.viewerUserId, input.originViewer),
      };
      continue;
    }

    if (event.type === "message_saved") {
      const [message] =
        choiceChanged || event.message.meta?.writerOrigin || event.message.meta?.agentMessage || event.message.message.role === "user"
          ? await publicAiStoredMessages([event.message], input.conversation, input.viewerUserId, input.originViewer)
          : projectPublicAiStoredMessages(
              await withCurrentAppNames([event.message], input.originViewer.locale),
              input.conversation.shortId,
              new Map([[event.turnId, publicTurnId]]),
            );
      if (message) yield { ...event, conversationId: input.conversation.shortId, turnId: publicTurnId, message };
      continue;
    }
    const shown = publicAiToolEvent({ ...publicAiWireEvent(event), conversationId: input.conversation.shortId, turnId: publicTurnId });
    const turn = { conversationId: input.conversation.id, turnId: event.turnId };
    if (shown.type === "block_set") {
      const [block = shown.block] = await blocksForReader([shown.block], turn, input.originViewer);
      yield { ...shown, block };
    } else if (shown.type === "turn_started" && shown.blocks) {
      yield { ...shown, blocks: await blocksForReader(shown.blocks, turn, input.originViewer) };
    } else yield shown;
  }
}

export const __aiStreamTest = { needsSavedState, streamSnapshotThenTail };

/** Conversation-scoped SSE adapter for the shared event feed. */
export const createAiConversationStreamResponse = (input: {
  conversation: AiConversation;
  viewerUserId?: string | null;
  originViewer: AiOriginViewer & { locale: string };
  /** The `draft` that a page from before an update reads at the chat, for each state that goes out. */
  formerDraft?: () => Promise<AiConversationDraft>;
  signal?: AbortSignal;
  heartbeatMs?: number;
  /** Checked at admission and on access events, never by the heartbeat. */
  revalidate?: () => Promise<boolean>;
  /** Existing identity and conversation access followers; failures end the stream. */
  subscribeAccess?: (changed: () => void, failed: () => void) => () => void;
  /** Earliest known account or credential expiry, enforced without SQL. */
  expiresAt?: number;
  /** The page that reads, when it can be older than Core. */
  page?: AiPageReader;
  /** A signed-in tab's watch: refreshed with each heartbeat and released when the stream ends. */
  watch?: AiConversationWatch;
}): Response => {
  const heartbeatMs = input.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const liveAbort = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  /** Something was written for the reader, whether they have taken it yet or not. */
  let queued = false;
  let stopAccess = () => {};
  let stopExpiry = () => {};

  const abortLive = () => liveAbort.abort();
  if (input.signal?.aborted) abortLive();
  else input.signal?.addEventListener("abort", abortLive, { once: true });

  const stream = new ReadableStream<Uint8Array>(
    {
      async start(controller) {
        const enqueue = (chunk: Uint8Array): boolean => {
          if (closed) return false;
          // desiredSize is the budget left after what the reader has not taken
          // yet. A reader that falls this far behind gets a fresh snapshot on
          // reconnect instead of an ever-growing queue on the server.
          if ((controller.desiredSize ?? 0) <= 0) {
            log.warn("AI conversation stream closed: the reader fell behind", {
              conversationId: input.conversation.id,
              maxBufferedBytes: AI_STREAM_MAX_BUFFERED_BYTES,
            });
            close();
            return false;
          }
          try {
            controller.enqueue(chunk);
            queued = true;
            return true;
          } catch {
            close();
            return false;
          }
        };
        const close = (lost = false) => {
          if (closed) return;
          closed = true;
          if (heartbeat) clearInterval(heartbeat);
          heartbeat = undefined;
          stopAccess();
          stopExpiry();
          void input.watch?.release();
          input.signal?.removeEventListener("abort", abortLive);
          abortLive();
          try {
            // A stream that closes still hands out what its reader has not taken yet, a stream that fails throws it away. While
            // nothing was written there is nothing to throw away, and a failure would look like a Core that does not answer.
            if (lost && queued) controller.error(new Error("This reader may no longer follow the conversation"));
            else controller.close();
          } catch {
            // The client may already have cancelled the stream.
          }
        };
        /** The reader may no longer read, or nobody can tell: nothing that was written for them goes out anymore. */
        const loseAccess = () => close(true);

        let pendingAccess: Promise<boolean> = Promise.resolve(true);
        if (input.revalidate) {
          const revalidate = input.revalidate;
          stopAccess = watchAppAccess({
            intervalMs: false,
            check: () => {
              pendingAccess = revalidate();
              return pendingAccess;
            },
            subscribe: (changed) => input.subscribeAccess?.(changed, loseAccess) ?? (() => {}),
            denied: loseAccess,
          });
        }
        if (input.expiresAt !== undefined) stopExpiry = watchCredentialExpiry(input.expiresAt, loseAccess);
        if (closed) {
          stopAccess();
          stopExpiry();
          return;
        }

        if (heartbeatMs > 0) {
          // runtime-timer: lease heartbeat of work already in flight; quiesce drains that work, so the lease must keep running.
          heartbeat = setInterval(() => {
            if (!enqueue(encodeSseHeartbeat())) return;
            input.watch?.refresh();
          }, heartbeatMs);
        }

        try {
          // Admission and each delivery wait for any access check that raced them.
          const accessCurrent = async () => {
            let checked: Promise<boolean>;
            do {
              checked = pendingAccess;
              if (!(await checked)) return false;
            } while (checked !== pendingAccess);
            return !closed;
          };
          if (!(await accessCurrent())) return;
          for await (const event of streamAiConversationEvents({
            conversation: input.conversation,
            viewerUserId: input.viewerUserId,
            originViewer: input.originViewer,
            signal: liveAbort.signal,
          })) {
            const sent =
              event.type === "state" && input.formerDraft
                ? { ...event, conversation: Object.assign({}, event.conversation, { draft: await input.formerDraft() }) }
                : event;
            if (!(await accessCurrent()) || !enqueue(encodeSseEvent(input.page ? aiEventForPage(sent, input.page) : sent))) return;
          }
        } catch (error) {
          if (!liveAbort.signal.aborted) {
            log.warn("AI conversation stream failed", {
              conversationId: input.conversation.id,
              error,
            });
          }
        } finally {
          close();
        }
      },
      cancel() {
        closed = true;
        stopAccess();
        stopExpiry();
        input.signal?.removeEventListener("abort", abortLive);
        if (heartbeat) clearInterval(heartbeat);
        void input.watch?.release();
        abortLive();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: AI_STREAM_MAX_BUFFERED_BYTES }),
  );

  return new Response(stream, { headers: sseHeaders });
};
