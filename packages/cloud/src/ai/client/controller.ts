import { type Accessor, batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { z } from "zod";
import type { FormValues } from "../../blocks/forms";
import { beginAppAction, fetchAppAction } from "../../browser/app-actions";
import type { ApprovalDraftResult } from "../../contracts/approvals";
import { CapabilityActionReceiptSchema, type CloudResourceRef } from "../../contracts/capabilities";
import { type ViewFormReply, ViewFormReplySchema } from "../../contracts/view-forms";
import type { AiModelRequest } from "../../shared/ai-models";
import { type AiActionCheck, preferredActionCheck } from "../action-review";
import { aiAttachmentMarker } from "../attachments";
import { aiChatMessages } from "../chat/messages";
import { reconcileProjectedAiChoices } from "../choice-state";
import { aiDraftPartTurnText, aiUploadPath } from "../draft-content";
import {
  AI_SEPARATE_DRAFT_HEADERS,
  AI_TURN_LEASE_MS,
  type AiStreamEvent,
  type AiTurnBlock,
  type AiTurnSnapshot,
  steerMessageBlockId,
} from "../protocol";
import type { AiMessageQuote, AiQuoteDraft } from "../quote-markers";
import { type AiResourceMarker, aiResourceMarker } from "../resource-markers";
import type {
  AiClientToolId,
  AiConversation,
  AiConversationDraft,
  AiConversationTimelineEntry,
  AiDraftContentPart,
  AiDraftUpload,
  AiMessageFeedback,
  AiStoredMessage,
  AiTurn,
  AiTurnSteer,
  AiUserContentPart,
} from "../types";
import { aiUploadId } from "../upload-id";
import {
  type AiChatProjection,
  activeTurnFromSnapshot,
  emptyProjection,
  mergeActiveTurn,
  messagesWithPendingSend,
  reconcileActiveTurnActions,
  reduceProjection,
  visibleMessages,
} from "./projection";
import {
  type AiConversationStreamTransport,
  AiStreamError,
  type AiStreamErrorCode,
  type AiStreamHandle,
  aiSseConversationStreamTransport,
  pageViewLevelHeader,
  terminalAiStreamErrorCode,
} from "./transport";

type ComposerDraftInput = {
  currentView?: import("../current-view").AiCurrentView;
  draftContent?: AiDraftContentPart[];
  /** Bind local content to the server draft it was actually based on. */
  conversationId?: string;
  /** Without it, the text counts as based on the newest version that this page knew when it made the call. */
  expectedDraftRevision?: number;
  /**
   * This message is not the text in the input, such as "Continue" after a failed turn. It brings its content along, and
   * the draft stays as it is.
   */
  besideDraft?: true;
  /** The key of the message, for a caller that keeps it for another attempt and names the same key each time. */
  sendKey?: string;
  message?: string;
  content?: AiUserContentPart[];
  files?: File[];
  resources?: AiResourceMarker[];
  quotes?: AiQuoteDraft[];
  storedFiles?: Array<{ path: string; mediaType: string; size: number; version: number }>;
  uploads?: AiDraftUpload[];
};

export type AiChatRunStatus = "idle" | "streaming" | "waiting_for_action" | "stopping" | "failed";
export type AiStreamStatus = "idle" | "connecting" | "open" | "reconnecting";

/**
 * - `conflict`: another version is stored than the one the text is based on.
 * - `not_allowed`: the person may no longer write in this chat, or it is gone.
 * - `files_missing`: the text names files that are gone. `error()` says which.
 * - `failed`: anything else, which a later attempt can overcome.
 */
export type AiDraftSaveFailure = "conflict" | "not_allowed" | "files_missing" | "failed";

export type AiFrontendToolHandler = (request: {
  conversationId: string;
  name: string;
  callId: string;
  args: unknown;
  turnId: string;
}) => unknown | Promise<unknown>;

type AiConversationDetail = {
  conversation: AiConversation;
  messages: AiStoredMessage[];
  hasMoreMessages?: boolean;
  activeTurn: AiTurnSnapshot | null;
  timeline?: AiConversationTimelineEntry[];
};

type AiMessagesPage = { messages: AiStoredMessage[]; hasMore: boolean };
type SubmitTurnResult = { turn: AiTurn; message: AiStoredMessage };
/** A repeated key gets what its first attempt became: it can wait in the queue, be answered, or have lost its message. */
type SendMessageResult = SubmitTurnResult | { turn: AiTurn; message: null } | { queued: true };
type AiStreamSession = { conversationId: string; generation: number };

const detailToProjection = (detail: AiConversationDetail): AiChatProjection => ({
  conversation: detail.conversation,
  messages: detail.messages,
  activeTurn: activeTurnFromSnapshot(detail.activeTurn),
});

const projectionForConversationOpen = (cached: AiChatProjection | undefined, conversation: AiConversation | null): AiChatProjection =>
  cached ?? emptyProjection(conversation);

const claimFrontendCall = (handled: Set<string>, inFlight: Set<string>, key: string): boolean => {
  if (handled.has(key) || inFlight.has(key)) return false;
  inFlight.add(key);
  return true;
};

const settleFrontendCall = (handled: Set<string>, inFlight: Set<string>, key: string, submitted: boolean): void => {
  inFlight.delete(key);
  if (submitted) handled.add(key);
};

const isCurrentStreamSession = (current: AiStreamSession | null, candidate: AiStreamSession): boolean =>
  current?.conversationId === candidate.conversationId && current.generation === candidate.generation;

const DEFAULT_RUN_ERROR = "Assistant response failed.";

/** The failure of the chat's latest turn, and that turn when known. */
type AiRunError = { message: string; turnId: string | null };

const conversationRunError = (conversation: AiConversation | null | undefined): AiRunError | null =>
  conversation?.runStatus === "failed"
    ? { message: conversation.runError?.trim() || DEFAULT_RUN_ERROR, turnId: conversation.runTurnId ?? null }
    : null;

/**
 * Whether the failed turn shows its failure itself: its last message carries the reason, and the timeline words it in
 * a notice at the turn's end. The run error then stays out of `error()`, so it does not appear twice. A turn without a
 * recorded reason, such as a failed compaction or a turn from an earlier release, still reports it there.
 */
const turnShowsError = (messages: readonly AiStoredMessage[], turnId: string | null): boolean =>
  turnId !== null && messages.some((message) => message.loopId === turnId && message.meta?.turnError);

const runErrorFromEvent = (event: AiStreamEvent, activeTurnId: string | null | undefined): AiRunError | null | undefined => {
  if (event.type === "state") return conversationRunError(event.conversation);
  if (event.type !== "turn_finished" || event.turnId !== activeTurnId) return undefined;
  return event.status === "failed" ? { message: event.error?.trim() || DEFAULT_RUN_ERROR, turnId: event.turnId } : null;
};

export type CreateAiChatControllerOptions = {
  /** Global AI API base path, normally "/api/ai". */
  baseUrl: string;
  params?: Record<string, string> | Accessor<Record<string, string>>;
  initialConversationId?: string | null;
  initialDetail?: AiConversationDetail | null;
  initialTimeline?: AiConversationTimelineEntry[];
  /** The person's text in the input of the first chat, so that the field is not empty for a moment. Absent: not read yet. */
  initialDraft?: AiConversationDraft | null;
  initialError?: string | null;
  /** Persist owner read state for conversation-list unread indicators. */
  trackViewedState?: boolean;
  frontendTools?: Record<string, AiFrontendToolHandler>;
  /** Explicitly advertise only client tools with a connected handler. */
  clientToolIds?: AiClientToolId[];
  /** Overrides the default SSE transport of the conversation stream. */
  streamTransport?: AiConversationStreamTransport;
  /** Uploads one file to `address` instead of `fetch`, for a page that shows the progress in percent. */
  uploadFile?: (address: string, file: File, onProgress?: (percent: number) => void) => Promise<AiDraftUpload>;
};

const isAccessor = <T>(value: T | Accessor<T>): value is Accessor<T> => typeof value === "function";

class AiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const readError = async (response: Response, fallback: string): Promise<string> => {
  const body = await response.json().catch(() => null);
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : fallback;
};

const reconcileSteerBlocks = (blocks: AiTurnBlock[], localId: string, steer: AiTurnSteer): AiTurnBlock[] => {
  const stableId = steerMessageBlockId(steer.id);
  const stableExists = blocks.some((block) => block.id === stableId);
  const next = blocks.filter((block) => block.id !== localId);
  if (!stableExists) {
    next.push({ id: stableId, kind: "steer_message", steerId: steer.id, text: steer.text, status: "pending" });
  }
  return next;
};

const failSteerBlock = (blocks: AiTurnBlock[], blockId: string): AiTurnBlock[] =>
  blocks.map((block) => (block.id === blockId && block.kind === "steer_message" ? { ...block, status: "failed" } : block));

const completeFrontendToolBlock = (blocks: AiTurnBlock[], callId: string, result: unknown): AiTurnBlock[] =>
  blocks.map((block) =>
    block.kind === "tool" && block.callId === callId && block.status === "awaiting_client"
      ? { ...block, status: "completed", result }
      : block,
  );

const isActiveConversationLoading = (activeConversationId: string | null, loadingConversationId: string | null): boolean =>
  activeConversationId !== null && loadingConversationId === activeConversationId;

/**
 * The chat's texts in the request's locale: the server renders it into `<html lang>`, which is also what `useLocale()` of
 * `@k2b/ui` resolves in an island. The controller stays headless and does not load the component library.
 */
const chatTexts = () => aiChatMessages(typeof document === "undefined" ? "en" : document.documentElement.lang || "en");

/** Why the stream ended. */
const streamErrorText = (code: AiStreamErrorCode): string => {
  const t = chatTexts();
  return code === "login_required" ? t.streamLoginRequired : t.streamAccessDenied;
};

/** A chat that cannot continue says why in the page's language; any other error shows its own message. */
const errorText = (error: unknown, fallback: string): string =>
  error instanceof AiStreamError ? streamErrorText(error.code) : error instanceof Error ? error.message : fallback;

export const createAiChatController = (options: CreateAiChatControllerOptions) => {
  const [activeConversationId, setActiveConversationIdSignal] = createSignal<string | null>(options.initialConversationId ?? null);
  const [globalError, setGlobalError] = createSignal<string | null>(options.initialError ?? null);
  const [runError, setRunError] = createSignal<AiRunError | null>(conversationRunError(options.initialDetail?.conversation));
  const [runStatusRaw, setRunStatusRaw] = createSignal<AiChatRunStatus | null>(null);
  const [streamStatus, setStreamStatus] = createSignal<AiStreamStatus>("idle");
  /** The chats that ended for this person, until the server lets them read one again. */
  const [endedConversations, setEndedConversations] = createSignal<
    Readonly<Record<string, { id: string; reason: string; signedOut: boolean }>>
  >({});
  const initialProjection = options.initialDetail ? detailToProjection(options.initialDetail) : emptyProjection();
  const [state, setState] = createStore<AiChatProjection>(initialProjection);
  const completedDuringSend = new Map<string, string>();
  let disposed = false;
  const submissionBodies = new Map<string, string>();
  const [creationErrorStatus, setCreationErrorStatus] = createSignal<number | null>(null);
  /** The key of a message whose answer was lost, for each chat. */
  const [uncertainSubmissions, setUncertainSubmissions] = createSignal<Record<string, string>>({});
  const clearUncertainSubmission = (conversationId: string) =>
    setUncertainSubmissions((current) => {
      const next = { ...current };
      delete next[conversationId];
      return next;
    });
  /** The newest draft of each chat that this page has seen. Only the person's own sessions can read one. */
  const [drafts, setDrafts] = createSignal<Record<string, AiConversationDraft>>(
    options.initialConversationId && options.initialDraft ? { [options.initialConversationId]: options.initialDraft } : {},
  );
  const knowDraft = (conversationId: string, draft: AiConversationDraft): AiConversationDraft => {
    const known = drafts()[conversationId];
    if (known && known.revision >= draft.revision) return known;
    setDrafts((current) => ({ ...current, [conversationId]: draft }));
    return draft;
  };
  /** The newest version that this page wrote itself. A newer one comes from another device. */
  const ownRevisions = new Map<string, number>();
  /** The page sent this version away: what the server stores now is empty. */
  const knowSent = (conversationId: string, revision: number) => {
    ownRevisions.set(conversationId, revision + 1);
    knowDraft(conversationId, { content: [], revision: revision + 1, updatedAt: new Date().toISOString() });
  };
  const [pendingSends, setPendingSends] = createSignal<Record<string, AiStoredMessage | undefined>>({});
  const clearPendingSend = (conversationId: string) =>
    setPendingSends((current) => {
      const next = { ...current };
      delete next[conversationId];
      return next;
    });

  // Cache of projections for conversations opened this session (fast switching).
  const cache = new Map<string, AiChatProjection>();
  const uploadedFiles = new Map<string, WeakMap<File, Promise<AiDraftUpload>>>();
  if (options.initialConversationId && options.initialDetail) cache.set(options.initialConversationId, initialProjection);
  // Infinite scroll state per conversation (history is windowed, oldest first).
  const [hasMoreByConversation, setHasMoreByConversation] = createSignal<Record<string, boolean>>({});
  const [loadingOlderConversationId, setLoadingOlderConversationId] = createSignal<string | null>(null);
  const [loadingConversationId, setLoadingConversationId] = createSignal<string | null>(null);
  const [timelineByConversation, setTimelineByConversation] = createSignal<Record<string, AiConversationTimelineEntry[]>>(
    options.initialConversationId && options.initialTimeline ? { [options.initialConversationId]: options.initialTimeline } : {},
  );
  const [loadingTimelineConversationId, setLoadingTimelineConversationId] = createSignal<string | null>(null);
  const setHasMore = (conversationId: string, hasMore: boolean) =>
    setHasMoreByConversation((current) => ({ ...current, [conversationId]: hasMore }));
  const handledFrontendCalls = new Set<string>();
  const inFlightFrontendCalls = new Set<string>();
  const formSubmissions = new Set<string>();
  const abortRequests = new Map<string, Promise<boolean>>();
  let stream: AiStreamHandle | null = null;
  let streamSession: AiStreamSession | null = null;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The chat error left by a stream that ended for good, until a stream opens again. */
  let streamError: string | null = null;
  let streamGeneration = 0;
  let conversationOpenGeneration = 0;
  /** Counts each time the open chat ended for its reader. What was asked for before never comes onto the page. */
  let endings = 0;
  let historyTargetSeq: number | null = null;
  let historyLoadPromise: Promise<boolean> | null = null;
  let draftSaveQueue: Promise<unknown> = Promise.resolve();
  let conversationCreationPromise: Promise<AiConversation | null> | null = null;
  /** Why the last draft save of a conversation failed; no entry after a successful save. */
  const draftSaveFailures = new Map<string, AiDraftSaveFailure>();

  const isActiveConversation = (conversationId: string) => activeConversationId() === conversationId;
  const hasEnded = (conversationId: string) => conversationId in endedConversations();
  const ended = () => endedConversations()[activeConversationId() ?? ""] ?? null;
  /** An answer that was under way when the chat ended comes too late to be shown. */
  const isShownConversation = (conversationId: string) => isActiveConversation(conversationId) && !hasEnded(conversationId);
  const timeline = () => {
    const conversationId = activeConversationId();
    return conversationId ? (timelineByConversation()[conversationId] ?? []) : [];
  };
  const setTimeline = (conversationId: string, entries: AiConversationTimelineEntry[]) =>
    setTimelineByConversation((current) => ({ ...current, [conversationId]: entries }));
  const setConversationError = (conversationId: string, message: string) => {
    if (isShownConversation(conversationId)) setGlobalError(message);
  };
  /** True for a chat that the page does not show, because another one is open or its reader lost it. No copy of it stays here. */
  const invalidateInactiveCache = (conversationId: string): boolean => {
    if (isShownConversation(conversationId)) return false;
    cache.delete(conversationId);
    return true;
  };

  const currentParams = () => (options.params ? (isAccessor(options.params) ? options.params() : options.params) : {});
  const url = (path: string, extra?: Record<string, string>) => {
    const params = new URLSearchParams({ ...currentParams(), ...extra }).toString();
    return `${options.baseUrl}${path}${params ? `?${params}` : ""}`;
  };

  const request = async <T>(path: string, init: RequestInit, fallback: string): Promise<T> => {
    const response = await fetchAppAction(url(path), {
      ...init,
      headers: { "Content-Type": "application/json", ...AI_SEPARATE_DRAFT_HEADERS, ...pageViewLevelHeader, ...init.headers },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new AiRequestError(
        typeof body?.message === "string" ? body.message : fallback,
        response.status,
        typeof body?.code === "string" ? body.code : undefined,
      );
    }
    return (await response.json()) as T;
  };

  const setActiveError = (message: string | null) => {
    if (activeConversationId()) setGlobalError(message);
    else setGlobalError(message);
  };
  /** Starts the person's next action in the active chat clean, including a stream that ended with an error. */
  const clearErrors = () => {
    setGlobalError(null);
    setRunError(null);
    const conversationId = activeConversationId();
    if (conversationId) openStream(conversationId);
  };
  const error = () => {
    const run = runError();
    return globalError() ?? (run && !turnShowsError(state.messages, run.turnId) ? run.message : null);
  };

  const activeTurn = () => state.activeTurn;
  const messages = createMemo(() => messagesWithPendingSend(visibleMessages(state), pendingSends()[activeConversationId() ?? ""]));
  const runStatus = (): AiChatRunStatus => {
    const override = runStatusRaw();
    if (override) return override;
    const turn = state.activeTurn;
    if (!turn) return "idle";
    return turn.status === "waiting_for_action" ? "waiting_for_action" : "streaming";
  };
  const running = () => {
    const status = runStatus();
    return status === "streaming" || status === "waiting_for_action" || status === "stopping";
  };

  // The SSE subscription is a GET that stays open while idle too. Only an active answer holds update reloads.
  createEffect(() => {
    if (running()) onCleanup(beginAppAction());
  });

  // ---- streaming --------------------------------------------------------

  const reduceEvent = (conversationId: string, event: AiStreamEvent) => {
    const next = reduceProjection({ conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn }, event);
    setState(reconcile(next, { key: "id", merge: true }));
    cache.set(conversationId, next);
    if (event.type === "turn_finished" && pendingSends()[conversationId]?.loopId === event.turnId) clearPendingSend(conversationId);
  };

  /**
   * Compaction rewrites history (archives messages, inserts the summary) — the
   * additive event fold cannot express that, so the turn ends with one atomic
   * detail refetch. The finished compaction block stays visible until the fresh
   * state replaces it in a single step.
   */
  const foldCompaction = async (session: AiStreamSession, event: AiStreamEvent) => {
    const detail = await loadDetail(session.conversationId, () => isCurrentStreamSession(streamSession, session));
    if (!isCurrentStreamSession(streamSession, session)) return;
    if (detail) {
      setProjection(detailToProjection(detail), session.conversationId);
      setHasMore(session.conversationId, detail.hasMoreMessages ?? false);
      if (detail.timeline) setTimeline(session.conversationId, detail.timeline);
      if (event.type === "turn_finished" && pendingSends()[session.conversationId]?.loopId === event.turnId)
        clearPendingSend(session.conversationId);
    } else reduceEvent(session.conversationId, event);
    setRunStatusRaw(null);
    void markConversationViewed(session.conversationId);
  };

  const clearSilenceTimer = () => {
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = undefined;
  };

  /**
   * A running turn whose open stream delivers nothing for one worker lease either works silently or lost an update,
   * such as its end. The stream then starts again from the turn's saved state. The wait starts with the stream's
   * first event, so a slow first state is never cut off. A turn that waits for an action in this browser is not
   * silent, and a stream that reconnects brings a fresh state anyway.
   */
  const watchSilence = (session: AiStreamSession) => {
    clearSilenceTimer();
    silenceTimer = setTimeout(() => {
      silenceTimer = undefined;
      if (!isCurrentStreamSession(streamSession, session)) return;
      const status = streamStatus();
      if (state.activeTurn?.status !== "running" || status === "connecting" || status === "reconnecting") return watchSilence(session);
      closeStream();
      openStream(session.conversationId);
    }, AI_TURN_LEASE_MS);
  };

  const applyEvent = (session: AiStreamSession, event: AiStreamEvent) => {
    if (!isCurrentStreamSession(streamSession, session)) return;
    watchSilence(session);
    const conversationId = session.conversationId;
    if (event.type === "turn_finished" && pendingSends()[conversationId]) {
      completedDuringSend.set(conversationId, event.turnId);
    }

    if (event.type === "next_message") {
      reduceEvent(conversationId, event);
      return;
    }
    if (event.type === "state") setHasMore(conversationId, event.hasMoreMessages ?? false);
    const nextRunError = runErrorFromEvent(event, state.activeTurn?.turnId);
    if (nextRunError !== undefined) setRunError(nextRunError);

    if (
      event.type === "turn_finished" &&
      state.activeTurn?.turnId === event.turnId &&
      state.activeTurn.blocks.some((block) => block.kind === "compaction")
    ) {
      void foldCompaction(session, event);
      return;
    }

    reduceEvent(conversationId, event);
    if (event.type === "state" && loadingConversationId() === conversationId) setLoadingConversationId(null);
    if (runStatusRaw() && (runStatusRaw() !== "stopping" || !state.activeTurn)) setRunStatusRaw(null);

    if (event.type === "turn_finished") {
      setRunStatusRaw(null);
      void markConversationViewed(conversationId);
      void refreshTimeline(conversationId);
    }
    runFrontendTools();
  };

  const closeStream = () => {
    clearSilenceTimer();
    stream?.close();
    stream = null;
    streamSession = null;
    setStreamStatus("idle");
  };

  const openStream = (conversationId: string) => {
    if (streamSession?.conversationId === conversationId && stream) return;
    closeStream();
    const session = { conversationId, generation: ++streamGeneration };
    streamSession = session;
    stream = (options.streamTransport ?? aiSseConversationStreamTransport).subscribe({
      conversationId,
      url: url(`/conversations/${conversationId}/stream`),
      onStatus: (status) => {
        if (!isCurrentStreamSession(streamSession, session)) return;
        setStreamStatus(status);
        if (status === "open" && hasEnded(conversationId)) setEndedConversations(({ [conversationId]: _, ...others }) => others);
        if (status !== "open" || streamError === null) return;
        if (globalError() === streamError) setGlobalError(null);
        streamError = null;
      },
      onEvent: (event) => applyEvent(session, event),
      // The transport has stopped. Drop its handle so the next visit, refresh,
      // or action in this chat can subscribe again.
      onError: (error) => {
        if (!isCurrentStreamSession(streamSession, session)) return;
        endStream(conversationId, error);
      },
    });
  };

  /** Stops the chat's stream for good and shows why. */
  const endStream = (conversationId: string, error: Error) => {
    closeStream();
    streamError = errorText(error, error.message);
    // Whoever may no longer read the chat keeps nothing of it on the screen.
    if (error instanceof AiStreamError) {
      endings += 1;
      clearPendingSend(conversationId);
      setLoadingConversationId(null);
      setTimeline(conversationId, []);
      setHasMore(conversationId, false);
      setRunStatusRaw(null);
      setRunError(null);
      setState(reconcile(emptyProjection(), { key: "id", merge: true }));
      cache.delete(conversationId);
      const ended = { id: conversationId, reason: streamError, signedOut: error.code === "login_required" };
      setEndedConversations((others) => ({ ...others, [conversationId]: ended }));
    }
    if (isActiveConversation(conversationId)) setGlobalError(streamError);
  };

  // ---- frontend tools ---------------------------------------------------

  const runFrontendTools = () => {
    const conversationId = activeConversationId();
    const turn = state.activeTurn;
    if (!conversationId || !turn || turn.status !== "waiting_for_action") return;
    for (const block of turn.blocks) {
      if (block.kind !== "tool" || block.status !== "awaiting_client") continue;
      const mode = block.frontendMode ?? "client";
      // client_interaction tools resolve through their rendered UI; client_view
      // (card) is resolved inline by the executor and never has a pending action —
      // submitting for either would race a request that isn't ours to answer.
      if (mode !== "client") continue;
      const key = `${turn.turnId}:${block.callId}`;
      if (!claimFrontendCall(handledFrontendCalls, inFlightFrontendCalls, key)) continue;
      void executeFrontendTool(conversationId, turn.turnId, block.callId, block.name, block.args).then((submitted) => {
        settleFrontendCall(handledFrontendCalls, inFlightFrontendCalls, key, submitted);
      });
    }
  };

  const executeFrontendTool = async (
    conversationId: string,
    turnId: string,
    callId: string,
    name: string,
    args: unknown,
  ): Promise<boolean> => {
    const handler = options.frontendTools?.[name];
    // Never fake-answer a client tool: without a registered handler the
    // request must stay pending for whatever UI renders it.
    if (!handler) {
      console.warn(`No frontend handler registered for AI tool "${name}" — leaving the action request pending.`);
      return false;
    }
    let result: unknown;
    try {
      result = await handler({ name, callId, args, turnId, conversationId });
    } catch (toolError) {
      result = { error: toolError instanceof Error ? toolError.message : "Frontend tool failed" };
    }
    const submitted = await submitTurnActionForConversation(conversationId, turnId, callId, { type: "tool_result", result });
    if (submitted) showActionResolved(conversationId, turnId, { type: "tool_result", callId, result });
    return submitted;
  };

  // ---- conversation loading --------------------------------------------

  const markConversationViewed = async (conversationId: string): Promise<void> => {
    if (!options.trackViewedState) return;
    if (state.conversation?.id === conversationId) setState("conversation", "unreadCompletion", false);
    try {
      await request(`/conversations/${conversationId}/viewed`, { method: "POST" }, "Failed to mark conversation as viewed");
    } catch {}
  };

  /** Loads a chat. A status after which no retry can load it throws an `AiStreamError`, like the stream's. */
  const fetchDetail = async (conversationId: string, fallback: string): Promise<AiConversationDetail> => {
    const response = await fetch(url(`/conversations/${conversationId}`), {
      headers: { ...AI_SEPARATE_DRAFT_HEADERS, ...pageViewLevelHeader },
    });
    if (response.ok) return (await response.json()) as AiConversationDetail;
    const message = await readError(response, fallback);
    const ended = terminalAiStreamErrorCode(response.status);
    throw ended ? new AiStreamError(ended, message) : new Error(message);
  };

  const loadDetail = async (conversationId: string, shouldReportError: () => boolean): Promise<AiConversationDetail | null> => {
    try {
      return await fetchDetail(conversationId, "Failed to open conversation");
    } catch (loadError) {
      if (shouldReportError()) setConversationError(conversationId, errorText(loadError, "Failed to open conversation"));
      return null;
    }
  };

  /** Reads the person's text in the input of this chat. Null when it cannot be read; `draft()` then keeps what it knew. */
  const loadDraft = async (conversationId: string): Promise<AiConversationDraft | null> => {
    try {
      const draft = await request<AiConversationDraft>(
        `/conversations/${conversationId}/draft`,
        {},
        "Failed to load the text of this chat",
      );
      return knowDraft(conversationId, draft);
    } catch {
      return null;
    }
  };

  const refreshTimeline = async (conversationId = activeConversationId()): Promise<void> => {
    if (!conversationId) return;
    setLoadingTimelineConversationId(conversationId);
    try {
      const entries = await request<AiConversationTimelineEntry[]>(
        `/conversations/${conversationId}/timeline`,
        { method: "GET" },
        "Failed to load conversation timeline",
      );
      if (isShownConversation(conversationId)) setTimeline(conversationId, entries);
    } catch {
      // The navigator is optional; transcript navigation remains fully usable.
    } finally {
      if (loadingTimelineConversationId() === conversationId) setLoadingTimelineConversationId(null);
    }
  };

  const setProjection = (projection: AiChatProjection, conversationId: string) => {
    const next = {
      ...projection,
      activeTurn:
        state.conversation?.id === conversationId ? mergeActiveTurn(state.activeTurn, projection.activeTurn) : projection.activeTurn,
    };
    cache.set(conversationId, next);
    setState(reconcile(next, { key: "id", merge: true }));
    if (!next.activeTurn && runStatusRaw() === "stopping") setRunStatusRaw(null);
  };

  const openConversation = async (conversationId: string) => {
    if (activeConversationId() === conversationId && state.conversation?.id === conversationId) {
      openStream(conversationId);
      void markConversationViewed(conversationId);
      return "current" as const;
    }
    const generation = ++conversationOpenGeneration;
    const endingsBefore = endings;
    void markConversationViewed(conversationId);
    setGlobalError(null);
    setRunStatusRaw(null);

    const cached = cache.get(conversationId);
    const conversation = cached?.conversation ?? null;
    setRunError(conversationRunError(cached?.conversation ?? conversation));
    setActiveConversationIdSignal(conversationId);
    setState(reconcile(projectionForConversationOpen(cached, conversation), { key: "id", merge: true }));
    setLoadingConversationId(cached ? null : conversationId);

    openStream(conversationId);
    const [detail] = await Promise.all([
      loadDetail(conversationId, () => activeConversationId() === conversationId && generation === conversationOpenGeneration),
      loadDraft(conversationId),
    ]);
    if (detail && activeConversationId() === conversationId && generation === conversationOpenGeneration && endings === endingsBefore) {
      const viewedDetail = { ...detail, conversation: { ...detail.conversation, unreadCompletion: false } };
      setRunError(conversationRunError(viewedDetail.conversation));
      // A cached view may hold history the fresh window doesn't — preserve it
      // (same rule as the SSE state snapshot) so the scrollback never shrinks.
      const windowOldest = detail.messages[0]?.seq;
      const preservedOlder = cached && windowOldest !== undefined ? cached.messages.filter((message) => message.seq < windowOldest) : [];
      setProjection(
        { ...detailToProjection(viewedDetail), messages: reconcileProjectedAiChoices([...preservedOlder, ...detail.messages]) },
        conversationId,
      );
      if (preservedOlder.length === 0) setHasMore(conversationId, detail.hasMoreMessages ?? false);
      if (detail.timeline) setTimeline(conversationId, detail.timeline);
      runFrontendTools();
      if (loadingConversationId() === conversationId) setLoadingConversationId(null);
      return "opened" as const;
    }
    if (generation === conversationOpenGeneration && loadingConversationId() === conversationId) setLoadingConversationId(null);
    return generation === conversationOpenGeneration ? ("failed" as const) : ("stale" as const);
  };

  let conversationRefreshGeneration = 0;
  /**
   * Loads the active chat again. Resolves `false` when it no longer exists or
   * is no longer readable: the chat then ends like its stream, with the reason
   * as its error, because no retry can load it. A response that a newer
   * refresh, a newer opening or the end of a chat overtook changes nothing.
   */
  const refreshActiveConversation = async (): Promise<boolean> => {
    const conversationId = activeConversationId();
    if (!conversationId) return true;
    const refreshGeneration = ++conversationRefreshGeneration;
    const openGeneration = conversationOpenGeneration;
    const endingsBefore = endings;
    const overtaken = () =>
      !isActiveConversation(conversationId) ||
      refreshGeneration !== conversationRefreshGeneration ||
      openGeneration !== conversationOpenGeneration;
    let detail: AiConversationDetail;
    try {
      detail = await fetchDetail(conversationId, "Failed to refresh conversation");
    } catch (refreshError) {
      if (!(refreshError instanceof AiStreamError)) throw refreshError;
      if (overtaken()) return true;
      endStream(conversationId, refreshError);
      return false;
    }
    if (endings !== endingsBefore) return false;
    if (overtaken()) return true;
    const windowOldest = detail.messages[0]?.seq;
    const preservedOlder = windowOldest === undefined ? [] : state.messages.filter((message) => message.seq < windowOldest);
    setProjection(
      { ...detailToProjection(detail), messages: reconcileProjectedAiChoices([...preservedOlder, ...detail.messages]) },
      conversationId,
    );
    if (preservedOlder.length === 0) setHasMore(conversationId, detail.hasMoreMessages ?? false);
    if (detail.timeline) setTimeline(conversationId, detail.timeline);
    setRunError(conversationRunError(detail.conversation));
    openStream(conversationId);
    return true;
  };

  const requestMessagesPage = async (conversationId: string, before: number, limit: number): Promise<AiMessagesPage> => {
    const response = await fetch(url(`/conversations/${conversationId}/messages`, { before: String(before), limit: String(limit) }), {
      headers: pageViewLevelHeader,
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to load older messages"));
    return (await response.json()) as AiMessagesPage;
  };

  const mergeOlderMessages = (conversationId: string, page: AiMessagesPage): boolean => {
    if (!isShownConversation(conversationId)) return false;
    const known = new Set(state.messages.map((message) => message.id));
    const fresh = page.messages.filter((message) => !known.has(message.id));
    if (fresh.length > 0) setState("messages", (prev) => [...fresh, ...prev]);
    setHasMore(conversationId, page.hasMore);
    cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
    return fresh.length > 0;
  };

  const fetchOlderMessagesPage = async (conversationId: string, limit: number): Promise<boolean> => {
    if (!(hasMoreByConversation()[conversationId] ?? false)) return false;
    const oldest = state.messages[0]?.seq;
    if (oldest === undefined) return false;
    return mergeOlderMessages(conversationId, await requestMessagesPage(conversationId, oldest, limit));
  };

  /** Load one older page above the current window (infinite scroll). Returns whether anything was prepended. */
  const loadOlderMessages = async (): Promise<boolean> => {
    const conversationId = activeConversationId();
    if (!conversationId || loadingOlderConversationId() === conversationId || historyLoadPromise) return false;
    setGlobalError(null);
    setLoadingOlderConversationId(conversationId);
    try {
      return await fetchOlderMessagesPage(conversationId, 50);
    } catch (loadError) {
      const error = loadError instanceof Error ? loadError : new Error("Failed to load older messages");
      setConversationError(conversationId, error.message);
      throw error;
    } finally {
      if (loadingOlderConversationId() === conversationId) setLoadingOlderConversationId(null);
    }
  };

  /** Ensure history stays contiguous while revealing a timeline target. */
  const loadHistoryThroughSeq = (targetSeq: number): Promise<boolean> => {
    const conversationId = activeConversationId();
    if (!conversationId) return Promise.resolve(false);
    historyTargetSeq = historyTargetSeq === null ? targetSeq : Math.min(historyTargetSeq, targetSeq);
    if (state.messages.some((message) => message.seq <= targetSeq)) return Promise.resolve(true);
    if (historyLoadPromise) return historyLoadPromise.then((reached) => reached || loadHistoryThroughSeq(targetSeq));

    historyLoadPromise = (async () => {
      setGlobalError(null);
      setLoadingOlderConversationId(conversationId);
      try {
        let before = state.messages[0]?.seq;
        let hasMore = hasMoreByConversation()[conversationId] ?? false;
        let accumulated: AiStoredMessage[] = [];
        while (isActiveConversation(conversationId) && before !== undefined) {
          const target = historyTargetSeq;
          if (target === null || before <= target) break;
          if (!hasMore) return false;
          const page = await requestMessagesPage(conversationId, before, 200);
          if (page.messages.length === 0) return false;
          accumulated = [...page.messages, ...accumulated];
          before = page.messages[0]?.seq;
          hasMore = page.hasMore;
        }
        if (!isActiveConversation(conversationId)) return false;
        if (accumulated.length > 0) mergeOlderMessages(conversationId, { messages: accumulated, hasMore });
        const target = historyTargetSeq;
        return target !== null && state.messages.some((message) => message.seq <= target);
      } catch (loadError) {
        const error = loadError instanceof Error ? loadError : new Error("Failed to load conversation history");
        setConversationError(conversationId, error.message);
        return false;
      } finally {
        historyTargetSeq = null;
        historyLoadPromise = null;
        if (loadingOlderConversationId() === conversationId) setLoadingOlderConversationId(null);
      }
    })();
    return historyLoadPromise;
  };

  const setActiveConversationId = (conversationId: string | null) => {
    if (conversationId) void openConversation(conversationId);
    else {
      conversationOpenGeneration += 1;
      setActiveConversationIdSignal(null);
      clearErrors();
      historyTargetSeq = null;
      setLoadingConversationId(null);
      closeStream();
      setState(reconcile(emptyProjection(), { key: "id", merge: true }));
    }
  };

  const createConversation = async (
    input: {
      requestId?: string;
      /** A place chat: created right before its first message, never with a title, a draft or launch settings. */
      place?: CloudResourceRef;
      title?: string;
      draft?: { content: AiDraftContentPart[] };
      preloadTools?: Array<{ name: string } | { appId: string; kind: "query" | "action"; id: string }>;
    } = {},
    options: {
      activate?: boolean;
      /** The same request went out before, so the chat may already exist with a text that another page saved in it. */
      repeated?: boolean;
      /** Runs in the same update that makes the new chat active, so views keyed by it never see it without their local state. */
      beforeOpen?: (conversation: AiConversation) => void;
    } = {},
  ) => {
    const generation = options.activate === false ? conversationOpenGeneration : ++conversationOpenGeneration;
    if (options.activate !== false) clearErrors();
    setCreationErrorStatus(null);
    try {
      const conversation = await request<AiConversation>(
        `/conversations`,
        { method: "POST", body: JSON.stringify(input) },
        "Failed to create conversation",
      );
      if (options.repeated || input.place || input.draft?.content.length) await loadDraft(conversation.id);
      else knowDraft(conversation.id, { content: [], revision: 0, updatedAt: null });
      const projection = emptyProjection(conversation);
      cache.set(conversation.id, projection);
      setHasMore(conversation.id, false);
      if (generation !== conversationOpenGeneration || options.activate === false) return conversation;
      batch(() => {
        // The chat before it may have been refused again meanwhile. Its reason does not belong to this one.
        setGlobalError(null);
        options.beforeOpen?.(conversation);
        setState(reconcile(projection, { key: "id", merge: true }));
        setActiveConversationIdSignal(conversation.id);
        setLoadingConversationId(null);
      });
      openStream(conversation.id);
      void markConversationViewed(conversation.id);
      return conversation;
    } catch (createError) {
      if (generation === conversationOpenGeneration) {
        setCreationErrorStatus(createError instanceof AiRequestError ? createError.status : null);
        setGlobalError(createError instanceof Error ? createError.message : "Failed to create conversation");
      }
      return null;
    }
  };

  const ensureConversation = async (): Promise<string | null> => {
    const active = activeConversationId();
    if (active) return active;

    if (!conversationCreationPromise) {
      const creation = createConversation();
      conversationCreationPromise = creation;
      void creation.then(() => {
        if (conversationCreationPromise === creation) conversationCreationPromise = null;
      });
    }
    return (await conversationCreationPromise)?.id ?? null;
  };

  // ---- commands ---------------------------------------------------------

  /**
   * Uploads one attachment as a file of the draft, once for each chat: whoever asks while it runs, or later, gets the same
   * upload. A failed one starts again with the next call.
   */
  const uploadFile = async (conversationId: string, file: File, onProgress?: (percent: number) => void): Promise<AiDraftUpload> => {
    let prepared = uploadedFiles.get(conversationId);
    if (!prepared) {
      prepared = new WeakMap();
      uploadedFiles.set(conversationId, prepared);
    }
    const existing = prepared.get(file);
    if (existing) return existing;
    const upload = (async () => {
      const address = url(`/conversations/${conversationId}/draft/files/${aiUploadId(file)}`);
      if (options.uploadFile) return options.uploadFile(address, file, onProgress);
      const form = new FormData();
      form.append("file", file);
      const response = await fetchAppAction(address, { method: "PUT", body: form });
      if (!response.ok) throw new Error(await readError(response, `Failed to upload ${file.name}`));
      return ((await response.json()) as { file: AiDraftUpload }).file;
    })();
    prepared.set(file, upload);
    try {
      return await upload;
    } catch (error) {
      if (prepared.get(file) === upload) prepared.delete(file);
      throw error;
    }
  };

  /** The composer's text, items and files as the parts of a message. Null when a file could not be uploaded. */
  const composerContent = async (input: ComposerDraftInput, conversationId: string): Promise<AiDraftContentPart[] | null> => {
    let uploaded: AiDraftUpload[] = [];
    try {
      uploaded = input.files?.length ? await Promise.all(input.files.map((file) => uploadFile(conversationId, file))) : [];
    } catch (uploadError) {
      setConversationError(conversationId, (uploadError instanceof Error && uploadError.message) || "Attachment upload failed");
      return null;
    }
    const textParts: AiDraftContentPart[] = [];
    const message = input.message?.trim();
    if (message && !input.content?.some((part) => typeof part !== "string" && part.type === "text")) {
      textParts.push({ type: "text", text: message });
    }
    for (const part of input.content ?? []) {
      if (typeof part === "string") {
        if (part.trim()) textParts.push({ type: "text", text: part });
      } else if (part.type === "text" && part.text.trim()) {
        textParts.push({ type: "text", text: part.text });
      }
    }
    return [
      ...(input.draftContent ?? textParts),
      ...(input.resources ?? []).map((resource) => ({ type: "resource" as const, ...resource })),
      ...(input.quotes ?? []).map((quote) => ({ type: "quote" as const, ...quote })),
      ...(input.storedFiles ?? []).map((file) => ({ type: "file" as const, ...file })),
      ...[...(input.uploads ?? []), ...uploaded].map((file) => ({ type: "upload" as const, ...file })),
    ];
  };

  /** The version that the page knows when it hands a text over. The text can wait long for its turn. */
  const knownRevision = (input: ComposerDraftInput): number | undefined => {
    const conversationId = input.conversationId ?? activeConversationId();
    return conversationId ? drafts()[conversationId]?.revision : undefined;
  };
  /** The version a text goes out with. While it waited, only what this page wrote itself moved it on. */
  const baseRevision = async (conversationId: string, known: number | undefined): Promise<number | undefined> => {
    const own = ownRevisions.get(conversationId);
    if (known !== undefined || own !== undefined) return Math.max(known ?? 0, own ?? 0);
    const stored = drafts()[conversationId] ?? (await loadDraft(conversationId));
    // Nobody here saw a text that is stored already. The version before it lets the server refuse every other text.
    return stored?.content.length ? stored.revision - 1 : stored?.revision;
  };

  const persistComposerDraft = async (
    input: ComposerDraftInput,
    conversationId: string | null,
    known: number | undefined,
  ): Promise<{ conversationId: string; content: AiDraftContentPart[]; revision: number } | null> => {
    if (!conversationId || uncertainSubmissions()[conversationId] !== undefined) return null;
    const named = input.expectedDraftRevision !== undefined;
    let base = input.expectedDraftRevision ?? (await baseRevision(conversationId, known));
    // A file can take long, and the page can end meanwhile. So the words do not wait for it.
    if (base !== undefined && input.files?.length) {
      const words = await composerContent({ ...input, files: undefined }, conversationId);
      if (words && draftWords(words) && draftWords(words) !== draftWords(drafts()[conversationId]?.content ?? [])) {
        const saved = await storeDraftContent(conversationId, words, base, named);
        if (!saved) return null;
        base = saved.revision;
      }
    }
    const content = await composerContent(input, conversationId);
    if (!content || base === undefined) {
      draftSaveFailures.set(conversationId, "failed");
      if (content) setConversationError(conversationId, "Failed to save conversation draft");
      return null;
    }
    return storeDraftContent(conversationId, content, base, named);
  };

  const draftWords = (content: readonly AiDraftContentPart[]) =>
    content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const storeDraftContent = async (conversationId: string, content: AiDraftContentPart[], base: number, named: boolean) => {
    try {
      const draft = await request<AiConversationDraft>(
        `/conversations/${conversationId}/draft`,
        { method: "PUT", body: JSON.stringify({ expectedRevision: base, content }) },
        "Failed to save conversation draft",
      );
      ownRevisions.set(conversationId, draft.revision);
      knowDraft(conversationId, draft);
      draftSaveFailures.delete(conversationId);
      return { conversationId, content, revision: draft.revision };
    } catch (draftError) {
      // A caller that named the revision shows a conflict itself; then it is no chat error. The other text must be on the
      // page before the caller can show both.
      const conflict = draftError instanceof AiRequestError && draftError.status === 409;
      if (conflict) await loadDraft(conversationId);
      const denied = draftError instanceof AiRequestError && (draftError.status === 403 || draftError.status === 404);
      const missing = draftError instanceof AiRequestError && draftError.code === "draft_file_missing";
      // An upload that this page remembers may be one of them; the next attempt uploads its file again.
      if (missing) uploadedFiles.delete(conversationId);
      draftSaveFailures.set(conversationId, conflict ? "conflict" : denied ? "not_allowed" : missing ? "files_missing" : "failed");
      if (!conflict || !named)
        setConversationError(conversationId, draftError instanceof Error ? draftError.message : "Failed to save conversation draft");
      return null;
    }
  };

  /** What a send is made of: the text in the input, saved first and named by its version, or content that it brings along. */
  const prepareSend = async (input: ComposerDraftInput, conversationId: string, known: number | undefined) => {
    const key = input.sendKey ?? crypto.randomUUID();
    if (!input.besideDraft) {
      const saved = await persistComposerDraft(input, conversationId, known);
      return saved && { key, content: saved.content, revision: saved.revision, body: { key, draftRevision: saved.revision } };
    }
    const content = await composerContent(input, conversationId);
    return content && { key, content, revision: undefined, body: { key, content } };
  };

  /** The text that was to be sent is no longer the stored one. The page reads that one before it shows both. */
  const meetOtherDraft = async (conversationId: string) => {
    draftSaveFailures.set(conversationId, "conflict");
    await loadDraft(conversationId);
  };

  const queueDraftOperation = <T>(operation: () => Promise<T>): Promise<T> => {
    const queued = draftSaveQueue.then(operation);
    draftSaveQueue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  };

  const saveDraft = (input: ComposerDraftInput) => {
    const known = knownRevision(input);
    const targetConversation = input.conversationId ? Promise.resolve(input.conversationId) : ensureConversation();
    return queueDraftOperation(async () => persistComposerDraft(input, await targetConversation, known));
  };

  const queuedAttempts = new Map<string, { key: string; files?: File[] }>();
  /** The version of the draft that an unconfirmed send took along; undefined when it brought its content. */
  const submittedRevisions = new Map<string, number | undefined>();
  const queueMessage = (input: ComposerDraftInput & { model?: AiModelRequest }): Promise<boolean> => {
    if (!input.conversationId || !isComposerDraftSendable(input)) return Promise.resolve(false);
    const conversationId = input.conversationId;
    const key = JSON.stringify({
      message: input.message,
      content: input.content,
      draftContent: input.draftContent,
      currentView: input.currentView,
      resources: input.resources,
      storedFiles: input.storedFiles,
      uploads: input.uploads,
      model: input.model,
    });
    const previous = queuedAttempts.get(conversationId);
    if (uncertainSubmissions()[conversationId] !== undefined) {
      const same =
        previous?.key === key &&
        (previous.files ?? []).length === (input.files ?? []).length &&
        (previous.files ?? []).every((file, index) => file === input.files?.[index]);
      return same ? retrySubmission(conversationId).then((result) => result === "accepted") : Promise.resolve(false);
    }
    const known = knownRevision(input);
    return queueDraftOperation(async () => {
      if (uncertainSubmissions()[conversationId] !== undefined) return false;
      let submitted: Awaited<ReturnType<typeof prepareSend>> = null;
      try {
        submitted = await prepareSend(input, conversationId, known);
        if (!submitted) return false;
        const body = JSON.stringify({
          ...submitted.body,
          currentView: input.currentView,
          queue: true,
          model: input.model,
          clientToolIds: options.clientToolIds?.filter((id) => options.frontendTools?.[id]),
        });
        queuedAttempts.set(conversationId, { key, files: input.files });
        submissionBodies.set(conversationId, body);
        submittedRevisions.set(conversationId, submitted.revision);
        await request(`/conversations/${conversationId}/turns`, { method: "POST", body }, "Failed to queue message");
        if (submitted.revision !== undefined) knowSent(conversationId, submitted.revision);
        invalidateInactiveCache(conversationId);
        queuedAttempts.delete(conversationId);
        submissionBodies.delete(conversationId);
        if (isActiveConversation(conversationId)) setGlobalError(null);
        return true;
      } catch (error) {
        if (submitted && !(error instanceof AiRequestError && error.status >= 400 && error.status < 500)) {
          const { key: sendKey } = submitted;
          setUncertainSubmissions((current) => ({ ...current, [conversationId]: sendKey }));
        } else {
          if (error instanceof AiRequestError && error.code === "draft_conflict") await meetOtherDraft(conversationId);
          queuedAttempts.delete(conversationId);
          submissionBodies.delete(conversationId);
        }
        setConversationError(conversationId, error instanceof Error ? error.message : "Failed to queue message");
        return false;
      }
    });
  };

  const send = (input: ComposerDraftInput & { model?: AiModelRequest }): Promise<boolean> => {
    if (!isComposerDraftSendable(input)) return Promise.resolve(false);
    const targetConversation = input.conversationId ? Promise.resolve(input.conversationId) : ensureConversation();
    const known = knownRevision(input);
    let queueFallback: Parameters<typeof queueMessage>[0] | undefined;
    return queueDraftOperation(async () => {
      const conversationId = await targetConversation;
      if (!conversationId || uncertainSubmissions()[conversationId] !== undefined || (isActiveConversation(conversationId) && running()))
        return false;
      if (isActiveConversation(conversationId)) clearErrors();
      const baseProjection = isActiveConversation(conversationId)
        ? { conversation: state.conversation, messages: [...state.messages], activeTurn: state.activeTurn }
        : (cache.get(conversationId) ?? emptyProjection());
      const optimisticContent: AiUserContentPart[] = [
        ...(input.content ?? []),
        ...(!input.content?.length && input.message ? [{ type: "text" as const, text: input.message }] : []),
        ...(input.resources ?? []).map((ref) => ({ type: "text" as const, text: aiResourceMarker(ref) })),
        ...(input.storedFiles ?? []).map((file) => ({ type: "text" as const, text: aiAttachmentMarker(file) })),
        ...(input.uploads ?? []).map((file) => ({ type: "text" as const, text: uploadMarker(file) })),
        ...(input.files ?? []).map((file) => ({
          type: "text" as const,
          text: aiAttachmentMarker({ path: `/${file.name}`, mediaType: file.type, size: file.size }),
        })),
      ];

      // Optimistic: show the user message immediately.
      const optimistic: AiStoredMessage = {
        id: `pending-${Date.now()}`,
        shortId: `pending-${Date.now()}`,
        conversationId,
        seq: (baseProjection.messages.at(-1)?.seq ?? 0) + 1,
        kind: "message",
        message: { role: "user", content: optimisticContent },
        loopId: null,
        modelId: null,
        providerModel: null,
        usage: null,
        stopReason: null,
        loopAggregate: null,
        loopDoneReason: null,
        compactedAt: null,
        // Until the server checks them, the message shows its quotes as the composer held them.
        meta: {
          ...(input.sendKey ? { sendKey: input.sendKey } : {}),
          ...(input.quotes?.length ? { quotes: pendingQuotes(input.quotes) } : {}),
        },
        createdAt: new Date().toISOString(),
      };
      setPendingSends((current) => ({ ...current, [conversationId]: optimistic }));
      if (isActiveConversation(conversationId)) {
        setRunStatusRaw("streaming");
      }

      let submitted: Awaited<ReturnType<typeof prepareSend>> = null;
      try {
        submitted = await prepareSend(input, conversationId, known);
        if (!submitted) {
          clearPendingSend(conversationId);
          if (isActiveConversation(conversationId)) setRunStatusRaw("failed");
          return false;
        }
        const { key, content, revision } = submitted;
        setPendingSends((current) => ({
          ...current,
          [conversationId]: {
            ...optimistic,
            meta: {
              sendKey: key,
              ...(optimistic.meta?.quotes ? { quotes: optimistic.meta.quotes } : {}),
            },
            message: {
              role: "user",
              content: content.flatMap((part) =>
                part.type === "quote"
                  ? []
                  : [
                      {
                        type: "text" as const,
                        text:
                          part.type === "text"
                            ? part.text
                            : part.type === "file"
                              ? aiAttachmentMarker(part)
                              : part.type === "upload"
                                ? uploadMarker(part)
                                : aiDraftPartTurnText(part),
                      },
                    ],
              ),
            },
          },
        }));
        const submissionBody = JSON.stringify({
          ...submitted.body,
          currentView: input.currentView,
          clientToolIds: options.clientToolIds?.filter((id) => options.frontendTools?.[id]),
          model: input.model,
        });
        submissionBodies.set(conversationId, submissionBody);
        submittedRevisions.set(conversationId, revision);
        const result = await request<SendMessageResult>(
          `/conversations/${conversationId}/turns`,
          {
            method: "POST",
            body: submissionBody,
          },
          "AI request failed",
        );
        submissionBodies.delete(conversationId);
        if (revision !== undefined) knowSent(conversationId, revision);
        if ("queued" in result || !result.message || result.turn.completedAt) {
          // An earlier attempt arrived, so the chat itself shows where the message is.
          clearPendingSend(conversationId);
          if (invalidateInactiveCache(conversationId)) return true;
          setRunStatusRaw(null);
          await refreshActiveConversation();
          return true;
        }
        const { message } = result;
        const alreadyFinished = completedDuringSend.get(conversationId) === result.turn.id;
        completedDuringSend.delete(conversationId);
        if (alreadyFinished || hasEnded(conversationId)) clearPendingSend(conversationId);
        else setPendingSends((current) => ({ ...current, [conversationId]: message }));
        if (invalidateInactiveCache(conversationId)) return true;
        // Replace the optimistic message with the persisted one.
        setState("messages", (prev) => [...prev.filter((other) => other.id !== message.id), message]);
        setState(
          "activeTurn",
          (current) =>
            current ??
            (alreadyFinished
              ? null
              : {
                  turnId: result.turn.id,
                  attempt: 0,
                  seq: 0,
                  status: "running",
                  blocks: [],
                  modelId: result.turn.modelId,
                }),
        );
        cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
        void refreshTimeline(conversationId);
        if (input.files?.length) {
          const prepared = uploadedFiles.get(conversationId);
          for (const file of input.files) prepared?.delete(file);
        }
        return true;
      } catch (sendError) {
        completedDuringSend.delete(conversationId);
        if (sendError instanceof AiRequestError && sendError.status === 409 && sendError.code === "queue_waiting") {
          // This submission was refused. Queue the exact saved content, including uploaded files, after releasing
          // the draft-operation queue; awaiting queueMessage here would wait on this operation itself.
          submissionBodies.delete(conversationId);
          clearPendingSend(conversationId);
          if (isActiveConversation(conversationId)) setRunStatusRaw(null);
          queueFallback = {
            conversationId,
            currentView: input.currentView,
            draftContent: submitted?.content,
            expectedDraftRevision: submitted?.revision,
            ...(input.besideDraft ? { besideDraft: input.besideDraft } : {}),
            sendKey: input.sendKey,
            model: input.model,
          };
          return false;
        }
        // A 4xx on this first submission rejects it. Transport/5xx failures may have committed.
        if (submitted && !(sendError instanceof AiRequestError && sendError.status >= 400 && sendError.status < 500)) {
          const { key } = submitted;
          setUncertainSubmissions((current) => ({ ...current, [conversationId]: key }));
        } else {
          clearPendingSend(conversationId);
          if (sendError instanceof AiRequestError && sendError.code === "draft_conflict") await meetOtherDraft(conversationId);
        }
        if (invalidateInactiveCache(conversationId)) return false;
        setState("messages", (prev) => prev.filter((message) => message.id !== optimistic.id));
        cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
        setRunStatusRaw("failed");
        setConversationError(conversationId, sendError instanceof Error ? sendError.message : "AI request failed");
        return false;
      }
    }).then((sent) => (queueFallback ? queueMessage(queueFallback) : sent));
  };

  const forgetSubmission = (conversationId: string) => {
    submissionBodies.delete(conversationId);
    submittedRevisions.delete(conversationId);
    queuedAttempts.delete(conversationId);
    clearUncertainSubmission(conversationId);
    clearPendingSend(conversationId);
  };
  // Keep the local draft locked until its post-submission revision is available.
  // A positive lookup alone must not hydrate the composer from a stale cached draft.
  const finishAcceptedSubmission = async (conversationId: string): Promise<"accepted" | "unknown"> => {
    if (uncertainSubmissions()[conversationId] === undefined || disposed) return "unknown";
    const revision = submittedRevisions.get(conversationId);
    if (revision !== undefined) {
      const draft = await loadDraft(conversationId);
      if (!draft || draft.revision <= revision) return "unknown";
    }
    if (isActiveConversation(conversationId)) {
      if (!(await refreshActiveConversation())) return "unknown";
    } else cache.delete(conversationId);
    if (disposed) return "unknown";
    if (revision !== undefined) ownRevisions.set(conversationId, revision + 1);
    forgetSubmission(conversationId);
    if (isActiveConversation(conversationId)) setGlobalError(null);
    return "accepted";
  };

  /** Whether the server has the message with this key. False can also mean that nobody could ask. */
  const hasArrived = (conversationId: string, key: string): Promise<boolean> =>
    request<{ sent: unknown }>(
      `/conversations/${conversationId}/sends/${key}`,
      { signal: AbortSignal.timeout(10_000) },
      "Failed to check message status",
    ).then(
      ({ sent }) => Boolean(sent),
      () => false,
    );

  /** Read only: a missing message in a history window never proves non-acceptance. */
  const reconcileSubmission = async (conversationId: string): Promise<"accepted" | "unknown" | "none"> => {
    const key = uncertainSubmissions()[conversationId];
    if (key === undefined) return "none";
    try {
      const { sent } = await request<{ sent: unknown }>(
        `/conversations/${conversationId}/sends/${key}`,
        {},
        "Failed to check message status",
      );
      if (!sent || disposed || uncertainSubmissions()[conversationId] !== key) return "unknown";
      return await finishAcceptedSubmission(conversationId);
    } catch (error) {
      setConversationError(conversationId, error instanceof Error ? error.message : "Failed to check message status");
      return "unknown";
    }
  };

  /** Explicit retry of the same frozen submission. Never saves or chooses another revision. */
  const retrySubmission = (conversationId: string) =>
    queueDraftOperation(async (): Promise<"accepted" | "refused" | "unknown" | "none"> => {
      const resolved = await reconcileSubmission(conversationId);
      if (resolved !== "unknown" || disposed) return resolved;
      const body = submissionBodies.get(conversationId);
      if (!body) return "unknown";
      try {
        await request<SubmitTurnResult>(`/conversations/${conversationId}/turns`, { method: "POST", body }, "AI request failed");
        if (disposed) return "unknown";
        return await finishAcceptedSubmission(conversationId);
      } catch (error) {
        // The server does not know the key and has a newer text, so the first attempt can no longer arrive either.
        if (error instanceof AiRequestError && error.code === "draft_conflict") {
          forgetSubmission(conversationId);
          await meetOtherDraft(conversationId);
          return "refused";
        }
        // No other refusal turns the lost answer into a known one.
        return reconcileSubmission(conversationId);
      }
    });

  const submitSteer = async (input: { text: string; clientRequestId: string; blockId: string }) => {
    const conversationId = activeConversationId();
    const turn = state.activeTurn;
    if (!conversationId || !turn || runStatus() === "stopping") return false;

    try {
      const result = await request<AiTurnSteer>(
        `/conversations/${conversationId}/turns/${turn.turnId}/steer`,
        { method: "POST", body: JSON.stringify({ message: input.text, clientRequestId: input.clientRequestId }) },
        "Failed to steer the current response",
      );
      if (invalidateInactiveCache(conversationId)) return true;
      setState("activeTurn", (current) => {
        if (!current || current.turnId !== turn.turnId) return current;
        return { ...current, blocks: reconcileSteerBlocks(current.blocks, input.blockId, result) };
      });
      cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
      void refreshTimeline(conversationId);
      return true;
    } catch (steerError) {
      if (invalidateInactiveCache(conversationId)) return true;
      setState("activeTurn", (current) =>
        current
          ? {
              ...current,
              blocks: failSteerBlock(current.blocks, input.blockId),
            }
          : current,
      );
      setConversationError(conversationId, steerError instanceof Error ? steerError.message : "Failed to steer the current response");
      return true;
    }
  };

  const steer = async (message: string) => {
    const text = message.trim();
    const turn = state.activeTurn;
    if (!text || !turn || runStatus() === "stopping") return false;
    clearErrors();
    const clientRequestId =
      typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    const blockId = `steer-request-${clientRequestId}`;
    setState("activeTurn", (current) =>
      current
        ? {
            ...current,
            blocks: [
              ...current.blocks,
              { id: blockId, kind: "steer_message" as const, steerId: clientRequestId, text, status: "pending" as const },
            ],
          }
        : current,
    );
    const conversationId = activeConversationId();
    if (conversationId)
      cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
    return submitSteer({ text, clientRequestId, blockId });
  };

  const retrySteer = async (block: Extract<AiTurnSnapshot["blocks"][number], { kind: "steer_message" }>) => {
    if (block.status !== "failed") return false;
    clearErrors();
    setState("activeTurn", (current) =>
      current
        ? {
            ...current,
            blocks: current.blocks.map((candidate) =>
              candidate.id === block.id && candidate.kind === "steer_message" ? { ...candidate, status: "pending" as const } : candidate,
            ),
          }
        : current,
    );
    const conversationId = activeConversationId();
    if (conversationId)
      cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
    return submitSteer({ text: block.text, clientRequestId: block.steerId, blockId: block.id });
  };

  /** Download URL for a conversation VFS file (present blocks, attachment chips). */
  const fileContentUrl = (path: string): string | null => {
    const conversationId = activeConversationId();
    if (!conversationId) return null;
    return url(`/conversations/${conversationId}/files/content`, { path });
  };

  /** Where the person sees a file of their draft before the message is sent. */
  const draftFileUrl = (conversationId: string, id: string): string => url(`/conversations/${conversationId}/draft/files/${id}/content`);

  const abort = (): Promise<boolean> => {
    const turn = state.activeTurn;
    const conversationId = activeConversationId();
    if (!turn || !conversationId) return Promise.resolve(false);
    const key = `${conversationId}:${turn.turnId}`;
    const inFlight = abortRequests.get(key);
    if (inFlight) return inFlight;

    clearErrors();
    setRunStatusRaw("stopping");
    const requestPromise = request(
      `/conversations/${conversationId}/turns/${turn.turnId}/abort`,
      { method: "POST" },
      "Failed to stop AI turn",
    )
      .then(() => true)
      .catch((abortError) => {
        if (isActiveConversation(conversationId) && state.activeTurn?.turnId === turn.turnId) {
          // The server did not accept the abort, so the existing turn is still
          // authoritative and Stop must remain available for another attempt.
          setRunStatusRaw(null);
          setConversationError(conversationId, abortError instanceof Error ? abortError.message : "Failed to stop AI turn");
        }
        return false;
      })
      .finally(() => {
        abortRequests.delete(key);
      });
    abortRequests.set(key, requestPromise);
    return requestPromise;
  };

  const compactConversation = async (input: { model?: AiModelRequest } = {}) => {
    const conversationId = activeConversationId();
    if (!conversationId) {
      setGlobalError("Open a chat before compacting context.");
      return false;
    }
    if (running()) {
      setGlobalError("Stop the current response before compacting context.");
      return false;
    }
    clearErrors();
    setRunStatusRaw("streaming");
    try {
      await request(`/conversations/${conversationId}/compact`, { method: "POST", body: JSON.stringify(input) }, "AI compaction failed");
      return true;
    } catch (compactError) {
      if (!isShownConversation(conversationId)) return false;
      setRunStatusRaw("failed");
      setConversationError(conversationId, compactError instanceof Error ? compactError.message : "AI compaction failed");
      return false;
    }
  };

  /** The newest message on this page; a note that another chat is done is none. */
  const newestMessageId = () => state.messages.findLast((message) => !message.meta?.chatDone)?.id;

  const retryUserMessage = async (
    messageId: string,
    input: {
      content?: AiUserContentPart[];
      mode?: "retry" | "details" | "concise";
      model?: AiModelRequest;
      newestMessageId?: string;
    } = {},
  ) => {
    const conversationId = activeConversationId();
    if (!conversationId) return false;
    const status = runStatus();
    if (status === "streaming" || status === "stopping") {
      setConversationError(conversationId, chatTexts().retryWhileAnswering);
      return false;
    }
    // Answering again deletes what came after the message, so the server hears what the person knew as the newest one.
    const newestKnown = input.newestMessageId ?? newestMessageId();
    setRunStatusRaw("streaming");
    clearErrors();
    try {
      const result = await request<SubmitTurnResult>(
        `/conversations/${conversationId}/messages/${messageId}/retry`,
        {
          method: "POST",
          body: JSON.stringify({
            mode: input.mode ?? "retry",
            newestMessageId: newestKnown,
            content: input.content,
            model: input.model,
          }),
        },
        chatTexts().continueAnswerFailed,
      );
      if (invalidateInactiveCache(conversationId)) return true;
      // As on the server: everything from the retried message on goes, except notes that another chat is done.
      setState("messages", (prev) => {
        const from = prev.find((message) => message.id === messageId)?.seq ?? result.message.seq;
        return [...prev.filter((message) => message.seq < from || message.meta?.chatDone), result.message];
      });
      cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
      void refreshTimeline(conversationId);
      return true;
    } catch (retryError) {
      if (invalidateInactiveCache(conversationId)) return false;
      setRunStatusRaw("failed");
      // Only a refusal carries words for the person; a fault of the server or of the network has those of developers.
      const refusal = retryError instanceof AiRequestError && retryError.status < 500 ? retryError : null;
      const reason = refusal?.status === 401 ? chatTexts().streamLoginRequired : refusal?.message;
      setConversationError(conversationId, reason ?? chatTexts().continueAnswerFailed);
      // The newer messages take the button away, and with it the reason that stands there: the chat's line says it then.
      // The edit dialog stays open with its reason.
      if (reason && refusal?.code === "chat_changed")
        void refreshActiveConversation().then(
          () => {
            if (!input.newestMessageId) setConversationError(conversationId, reason);
          },
          () => undefined,
        );
      return false;
    }
  };

  const forkMessage = async (messageId: string, input: { title?: string } = {}) => {
    const conversationId = activeConversationId();
    if (!conversationId) return null;
    const generation = ++conversationOpenGeneration;
    clearErrors();
    try {
      const detail = await request<AiConversationDetail>(
        `/conversations/${conversationId}/messages/${messageId}/fork`,
        { method: "POST", body: JSON.stringify(input) },
        "Failed to fork conversation",
      );
      // The copy took the person's own draft along.
      await loadDraft(detail.conversation.id);
      const projection = detailToProjection(detail);
      cache.set(detail.conversation.id, projection);
      setHasMore(detail.conversation.id, detail.hasMoreMessages ?? false);
      if (detail.timeline) setTimeline(detail.conversation.id, detail.timeline);
      if (!isActiveConversation(conversationId) || generation !== conversationOpenGeneration) return detail.conversation;
      setState(reconcile(projection, { key: "id", merge: true }));
      setRunError(conversationRunError(detail.conversation));
      setActiveConversationIdSignal(detail.conversation.id);
      setLoadingConversationId(null);
      openStream(detail.conversation.id);
      return detail.conversation;
    } catch (forkError) {
      setConversationError(conversationId, forkError instanceof Error ? forkError.message : "Failed to fork conversation");
      return null;
    }
  };

  const updateMessageFeedback = (conversationId: string, messageId: string, feedback: AiMessageFeedback | null) => {
    if (!isShownConversation(conversationId)) {
      const projection = cache.get(conversationId);
      if (projection)
        cache.set(conversationId, {
          ...projection,
          messages: projection.messages.map((message) =>
            message.id === messageId || message.shortId === messageId ? { ...message, feedback } : message,
          ),
        });
      return;
    }
    const index = state.messages.findIndex((message) => message.id === messageId || message.shortId === messageId);
    if (index < 0) return;
    setState("messages", index, "feedback", feedback);
    cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
  };

  const setMessageFeedback = async (messageId: string, feedback: Omit<AiMessageFeedback, "updatedAt">) => {
    const conversationId = activeConversationId();
    if (!conversationId) return false;
    clearErrors();
    try {
      const result = await request<{ feedback: AiMessageFeedback }>(
        `/conversations/${conversationId}/messages/${messageId}/feedback`,
        { method: "PUT", body: JSON.stringify(feedback) },
        "Could not save message feedback",
      );
      updateMessageFeedback(conversationId, messageId, result.feedback);
      return true;
    } catch (feedbackError) {
      setConversationError(conversationId, feedbackError instanceof Error ? feedbackError.message : "Could not save message feedback");
      return false;
    }
  };

  const clearMessageFeedback = async (messageId: string) => {
    const conversationId = activeConversationId();
    if (!conversationId) return false;
    clearErrors();
    try {
      await request(
        `/conversations/${conversationId}/messages/${messageId}/feedback`,
        { method: "DELETE" },
        "Could not remove message feedback",
      );
      updateMessageFeedback(conversationId, messageId, null);
      return true;
    } catch (feedbackError) {
      setConversationError(conversationId, feedbackError instanceof Error ? feedbackError.message : "Could not remove message feedback");
      return false;
    }
  };

  const submitTurnActionForConversation = async (
    conversationId: string,
    turnId: string,
    callId: string,
    action:
      | { type: "approval_response"; approved: boolean; remember?: "chat" | "always"; digest?: string }
      | { type: "tool_result"; result: unknown },
  ) => {
    if (isActiveConversation(conversationId) && runStatus() === "stopping") return false;
    try {
      await request(
        `/conversations/${conversationId}/turns/${turnId}/actions/${callId}`,
        { method: "POST", body: JSON.stringify(action) },
        "Failed to continue AI turn",
      );
      return true;
    } catch (actionError) {
      setConversationError(conversationId, actionError instanceof Error ? actionError.message : "Failed to continue AI turn");
      return false;
    }
  };

  /**
   * Shows an action the server accepted as resolved, so the turn runs on before the stream confirms it. A turn that
   * runs is watched for silence again, which heals a confirmation that never arrives.
   */
  const showActionResolved = (
    conversationId: string,
    turnId: string,
    action: { type: "approval_response"; callId: string; approved: boolean } | { type: "tool_result"; callId: string; result: unknown },
  ) => {
    if (!isShownConversation(conversationId) || state.activeTurn?.turnId !== turnId) return;
    const waitingStatus = action.type === "approval_response" ? "awaiting_approval" : "awaiting_client";
    setState("activeTurn", (current) => {
      if (!current || current.turnId !== turnId) return current;
      const pending = current.blocks.some(
        (block) => block.kind === "tool" && block.callId === action.callId && block.status === waitingStatus,
      );
      if (!pending) return current;
      return reconcileActiveTurnActions(current, [{ callId: action.callId, resolvedEvent: action }]);
    });
    cache.set(conversationId, { conversation: state.conversation, messages: state.messages, activeTurn: state.activeTurn });
  };

  const submitTurnAction = (
    turnId: string,
    callId: string,
    action:
      | { type: "approval_response"; approved: boolean; remember?: "chat" | "always"; digest?: string }
      | { type: "tool_result"; result: unknown },
  ) => {
    const conversationId = activeConversationId();
    if (!conversationId) return Promise.resolve(false);
    clearErrors();
    return submitTurnActionForConversation(conversationId, turnId, callId, action);
  };

  const respondToApproval = async (
    request: { turnId: string; callId: string },
    input: { approved: boolean; remember?: "chat" | "always"; digest?: string },
  ) => {
    const conversationId = activeConversationId();
    if (!conversationId) return false;
    const submitted = await submitTurnAction(request.turnId, request.callId, {
      type: "approval_response",
      approved: input.approved,
      remember: input.remember,
      digest: input.digest,
    });
    if (submitted)
      showActionResolved(conversationId, request.turnId, { type: "approval_response", callId: request.callId, approved: input.approved });
    return submitted;
  };

  const submitChoice = async (requestInput: { turnId: string; toolCallId: string }, blockId: string, ids: string[]): Promise<boolean> => {
    const conversationId = activeConversationId();
    if (!conversationId || state.activeTurn || Boolean(pendingSends()[conversationId])) return false;
    clearErrors();
    try {
      await request<SubmitTurnResult>(
        `/conversations/${encodeURIComponent(conversationId)}/choices`,
        {
          method: "POST",
          body: JSON.stringify({ ...requestInput, blockId, ids }),
        },
        "Failed to submit choice",
      );
      if (isActiveConversation(conversationId)) await refreshActiveConversation();
      else cache.delete(conversationId);
      return true;
    } catch (choiceError) {
      if (isActiveConversation(conversationId))
        setActiveError(choiceError instanceof Error ? choiceError.message : "Failed to submit choice");
      return false;
    }
  };

  const submitForm = async (
    requestInput: { turnId: string; toolCallId: string },
    blockId: string,
    values: FormValues,
  ): Promise<ViewFormReply> => {
    const conversationId = activeConversationId();
    if (!conversationId || state.activeTurn || pendingSends()[conversationId] || formSubmissions.has(conversationId))
      return { status: "failed" };
    formSubmissions.add(conversationId);
    clearErrors();
    let reply: ViewFormReply;
    try {
      const response = await fetchAppAction(url(`/conversations/${encodeURIComponent(conversationId)}/forms`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...requestInput, blockId, values }),
      });
      const parsed = ViewFormReplySchema.safeParse(await response.json().catch(() => null));
      reply = parsed.success ? parsed.data : { status: response.ok ? "unknown" : "failed" };
    } catch {
      // The server might already have admitted the turn. Reload before offering another submit; the store deduplicates it.
      reply = { status: "unknown" };
    }
    if (reply.status === "done" || reply.status === "expired" || reply.status === "unknown") {
      if (isActiveConversation(conversationId)) await refreshActiveConversation().catch(() => undefined);
      else cache.delete(conversationId);
    }
    formSubmissions.delete(conversationId);
    return reply;
  };

  const editDraft = async (
    requestInput: { turnId: string; callId: string; requestId: string },
    values: Record<string, string>,
    digest: string,
  ): Promise<ApprovalDraftResult> => {
    const conversationId = activeConversationId();
    if (!conversationId) throw new Error("No active conversation.");
    // Only sending an edited draft needs this code, so it loads when a person sends one; a failed load fails the send,
    // which the card shows with its own way to try again.
    const draft = await import("../../approvals/draft");
    const result = await draft.editApprovalDraft(requestInput.requestId, values, digest);
    const projection = isShownConversation(conversationId) ? state : cache.get(conversationId);
    if (projection && "sentence" in result.review) {
      const review = result.review;
      const parent = requestInput.callId.replace(/-approval-[0-9]+$/, "");
      const messages = projection.messages.map((message) =>
        message.loopId === requestInput.turnId && message.meta?.toolReviews?.[parent]
          ? { ...message, meta: { ...message.meta, toolReviews: { ...message.meta.toolReviews, [parent]: review } } }
          : message,
      );
      const activeTurn =
        projection.activeTurn?.turnId === requestInput.turnId
          ? {
              ...projection.activeTurn,
              blocks: projection.activeTurn.blocks.map((block) =>
                block.kind === "tool" && block.callId === requestInput.callId
                  ? { ...block, review, approval: block.approval ? { ...block.approval, review, digest: result.digest } : undefined }
                  : block,
              ),
            }
          : projection.activeTurn;
      const next = { ...projection, messages, activeTurn };
      cache.set(conversationId, next);
      if (isActiveConversation(conversationId)) setState(reconcile(next));
    }
    return result;
  };

  const checkAction = async (requestInput: { turnId: string; callId: string }): Promise<AiActionCheck> => {
    const conversationId = activeConversationId();
    if (!conversationId) throw new Error("No active conversation.");
    const check = z
      .object({
        state: z.enum(["checking", "done", "not_done", "pending", "failed"]),
        receipt: CapabilityActionReceiptSchema.optional(),
        at: z.iso.datetime().optional(),
      })
      .strict()
      .parse(
        await request<unknown>(
          `/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(requestInput.turnId)}/calls/${encodeURIComponent(requestInput.callId)}/check`,
          { method: "POST" },
          "Failed to check the Action outcome",
        ),
      );
    const projection = isShownConversation(conversationId) ? state : cache.get(conversationId);
    let effective = check;
    if (projection) {
      const storedMessage = projection.messages.find(
        (message) =>
          message.loopId === requestInput.turnId &&
          message.message.role === "assistant" &&
          message.message.content.some((block) => block.type === "tool_call" && block.id === requestInput.callId),
      );
      const liveBlock =
        projection.activeTurn?.turnId === requestInput.turnId
          ? projection.activeTurn.blocks.find((block) => block.kind === "tool" && block.callId === requestInput.callId)
          : undefined;
      effective = preferredActionCheck(storedMessage?.meta?.toolChecks?.[requestInput.callId], effective);
      effective = preferredActionCheck(liveBlock?.kind === "tool" ? liveBlock.check : undefined, effective);
      const messages = projection.messages.map((message) =>
        message.loopId === requestInput.turnId &&
        message.message.role === "assistant" &&
        message.message.content.some((block) => block.type === "tool_call" && block.id === requestInput.callId)
          ? { ...message, meta: { ...message.meta, toolChecks: { ...message.meta?.toolChecks, [requestInput.callId]: effective } } }
          : message,
      );
      const activeTurn =
        projection.activeTurn?.turnId === requestInput.turnId
          ? {
              ...projection.activeTurn,
              blocks: projection.activeTurn.blocks.map((block) =>
                block.kind === "tool" && block.callId === requestInput.callId ? { ...block, check: effective } : block,
              ),
            }
          : projection.activeTurn;
      const next = { ...projection, messages, activeTurn };
      cache.set(conversationId, next);
      if (isActiveConversation(conversationId)) setState(reconcile(next));
    }
    return effective;
  };

  const submitFrontendToolResult = async (request: { turnId: string; callId: string }, result: unknown) => {
    const conversationId = activeConversationId();
    if (!conversationId) return false;
    clearErrors();
    const submitted = await submitTurnActionForConversation(conversationId, request.turnId, request.callId, {
      type: "tool_result",
      result,
    });
    if (submitted) showActionResolved(conversationId, request.turnId, { type: "tool_result", callId: request.callId, result });
    return submitted;
  };

  if (options.initialConversationId) {
    if (options.initialDetail) setHasMore(options.initialConversationId, options.initialDetail.hasMoreMessages ?? false);
    openStream(options.initialConversationId);
    void markConversationViewed(options.initialConversationId);
    runFrontendTools();
  }

  onCleanup(() => {
    disposed = true;
    closeStream();
  });

  const hasMoreHistory = () => {
    const conversationId = activeConversationId();
    return conversationId ? (hasMoreByConversation()[conversationId] ?? false) : false;
  };

  return {
    activeConversationId,
    conversation: () => state.conversation,
    setActiveConversationId,
    messages,
    /** Includes persisted model rounds still represented by live blocks in the timeline. */
    usageMessages: () => state.messages,
    activeTurn,
    hasMoreHistory,
    loadingOlder: () => isActiveConversationLoading(activeConversationId(), loadingOlderConversationId()),
    loadingConversation: () => isActiveConversationLoading(activeConversationId(), loadingConversationId()),
    loadOlderMessages,
    loadHistoryThroughSeq,
    timeline,
    timelineLoading: () => isActiveConversationLoading(activeConversationId(), loadingTimelineConversationId()),
    refreshTimeline,
    runStatus,
    running,
    streamStatus,
    /** The open chat ended for this person: they may no longer read it, it is gone, or they are signed out. Nothing of it is left here. */
    ended,
    /** The same for any chat of this page, such as one whose recording or file is still here. */
    hasEnded,
    error,
    setError: setActiveError,
    openConversation,
    refreshActiveConversation,
    createConversation,
    /** HTTP status for the reported creation failure; null also covers an unknown network outcome. */
    creationErrorStatus,
    uncertainSubmissions,
    hasArrived,
    reconcileSubmission,
    retrySubmission,
    /** The person's text in the input of the open chat, as far as this page has seen it; null until it was read. */
    draft: (): AiConversationDraft | null => {
      const conversationId = activeConversationId();
      return conversationId ? (drafts()[conversationId] ?? null) : null;
    },
    /** The same for any chat of this page. */
    draftOf: (conversationId: string): AiConversationDraft | null => drafts()[conversationId] ?? null,
    /** The newest version of it that this page saved or sent itself; what the person writes here continues from it. */
    ownDraftRevision: (conversationId: string): number => ownRevisions.get(conversationId) ?? 0,
    /** Reads it again, for example after a live update. */
    loadDraft,
    /** What the server answered elsewhere, such as after a message was taken back from the queue. */
    knowDraft,
    saveDraft,
    /** Why the last draft save of this conversation, alone or within `send` or `queueMessage`, failed; null after a success. Only a conflict sets no chat error. */
    draftSaveFailure: (conversationId: string) => draftSaveFailures.get(conversationId) ?? null,
    queueMessage,
    send,
    steer,
    retrySteer,
    abort,
    compactConversation,
    newestMessageId,
    retryUserMessage,
    forkMessage,
    setMessageFeedback,
    clearMessageFeedback,
    submitTurnAction,
    respondToApproval,
    editDraft,
    submitChoice,
    submitForm,
    checkAction,
    submitFrontendToolResult,
    fileContentUrl,
    draftFileUrl,
    uploadFile,
  };
};

export type AiChatController = ReturnType<typeof createAiChatController>;

/** The composer's quotes as a sent message shows them until the server's checked quotes replace them. */
const pendingQuotes = (quotes: readonly AiQuoteDraft[]): AiMessageQuote[] =>
  quotes.map((quote) => ({ messageId: quote.messageId, from: quote.from ?? "assistant", text: quote.text }));

/** A file of the draft in the message that the page shows until the server's one says the final path. */
const uploadMarker = (file: AiDraftUpload): string => aiAttachmentMarker({ ...file, path: aiUploadPath(file) });

const isComposerDraftSendable = (input: ComposerDraftInput): boolean =>
  Boolean(
    input.draftContent?.length ||
      input.message?.trim() ||
      input.content?.length ||
      input.files?.length ||
      input.resources?.length ||
      input.storedFiles?.length ||
      input.uploads?.length,
  );

export const __aiControllerTest = {
  claimFrontendCall,
  completeFrontendToolBlock,
  conversationRunError,
  failSteerBlock,
  turnShowsError,
  projectionForConversationOpen,
  reconcileSteerBlocks,
  runErrorFromEvent,
  isCurrentStreamSession,
  isActiveConversationLoading,
  settleFrontendCall,
  isComposerDraftSendable,
};
