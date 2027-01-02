export { appendAiBackgroundMessage, appendAiBackgroundMessages } from "./background-message";

import { isDeepStrictEqual } from "node:util";
import type { InboundEvent, Input, Message } from "@k2b/nessi";
import type { QueueMessage } from "@k2b/sync";
import { z } from "zod";
import { lazySync } from "../_internal/process-sync";
import type { AccessSubject, RequestActor } from "../server";
import { type ApprovalDecisionChannel, approvals } from "../services/approvals";
import { logger } from "../services/logging";
import { startRuntimeInterval, superviseRuntimeTask } from "../services/runtime-lifecycle";
import { backgroundWork } from "../services/runtime-quiesce";
import { coreSettings } from "../services/settings/api";
import type { AiModelRequest } from "../shared/ai-models";
import {
  AI_WEBSITE_APPROVAL_TOOL,
  type AiToolApprovalChangeContext,
  type AiToolApprovalContext,
  aiTurnAllowsRememberedApprovals,
  rememberAiToolApproval,
} from "./approvals";
import { aiChatAccessSubject, selectAssistantAiModel } from "./assistant-models";
import { changeChatToUse } from "./chat-asker";
import { sweepAiChatDone } from "./chat-done";
import { waitingAiApprovals } from "./conversation-watchers";
import { startAiDictationRuntime } from "./dictation-runtime";
import { AiTurnExecutor, type ExecutorConfig } from "./executor";
import { canonicalizeAiConversationAttachments, snapshotAiConversationFiles } from "./file-context";
import { AiClientToolResultSchema } from "./http";
import type { AiLocalClient, AiLocalContext } from "./local-tool-contracts";
import { pruneDraftFiles } from "./message-draft-files";
import type { QueuedChatSubmission, ValidateQueuedChatStart } from "./message-queue";
import {
  assertQueuedMessageQuota,
  drainQueuedMessages,
  queuedMessageReceipt,
  reconcileQueuedInterruptions,
  requestQueuedMessageSendNow,
} from "./message-queue";
import type { AiMessageSend } from "./message-sends";
import { aiModelAccess } from "./model-access";
import { AI_QUEUE_SWEEP_INTERVAL_MS } from "./queue-waits";

export type { QueuedChatSubmission, ValidateQueuedChatStart } from "./message-queue";
export {
  AiMessageQueueConflict,
  AiQueuedChatStartError,
  AUTOMATION_QUEUE_LIMIT,
  AUTOMATION_QUEUE_SOURCE_LIMIT,
  enqueueAutomationChatMessage,
  enqueueChatMessage,
} from "./message-queue";
export { AI_QUEUE_RETRYABLE_ERRORS, isAiQueueRetryableError, queuedMessageHoldsChat } from "./queue-waits";
export { withAiSourceContext } from "./source-context";

import { aiUserPrefs } from "./prefs";
import { AI_TURN_LEASE_MS } from "./protocol";
import { aiQuotas } from "./quotas";
import type { AiMessageQuote } from "./quote-markers";
import { parseAiResourceMarker } from "./resource-markers";
import { assertInteractiveChatTurn, isRetiredRoutineConfig } from "./retired-routines";
import { isAiVisionModelConfigured, readAiSettingsState } from "./settings";
import { aiConversations } from "./store";
import { publishAiTurnInterrupt, publishAiWireEvent } from "./stream";
import { aiToolAudit } from "./tool-audit";
import { finishAiTurnAbort } from "./turn-abort";
import { AI_TURN_WRITE_FORBIDDEN, mayWriteIntoAiTurn } from "./turn-writer";
import type {
  AiChatAsker,
  AiChatAskerInput,
  AiChatTurnRunConfig,
  AiClientToolId,
  AiCompactionTurnRunConfig,
  AiConversationFileSnapshot,
  AiConversationResourceObservation,
  AiModelPolicy,
  AiPendingTurnAction,
  AiRuntimeTool,
  AiStoredMessage,
  AiSubmittedDraft,
  AiTurn,
  AiTurnFinalizedAction,
  AiTurnFinalizedEvent,
  AiTurnToolSource,
} from "./types";
import { isAiImageMediaType } from "./types";
import { validateAiTurnRequest } from "./validate";

export { AiChatGone } from "./chat-asker";
export { createAiTurnCodeAndClientTools } from "./default-tools";
export { AiConversationCreationError, type AiConversationCreationRefusal } from "./new-chat";
export type { AiStoredMessageOrigin } from "./queue-contracts";
export type { ValidateAiTurnInput } from "./validate";
export { isAiSettingsError, validateAiTurnRequest } from "./validate";

const log = logger("ai:runtime");

const AI_WORKER_ID = `worker-${crypto.randomUUID()}`;
const AI_TURN_HEARTBEAT_MS = 3_000;
// Local turn orchestration (tools and approval waits included), not a model-provider quota.
const AI_TURN_WORKER_CONCURRENCY = 8;
const AI_TURN_MAX_ATTEMPTS = 5;

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

type AiTurnJob = { conversationId: string; turnId: string };

const aiTurnQueue = lazySync((sync) => {
  const handle = sync.queue<AiTurnJob>({
    id: "cloud-ai-turns",
    owner: "cloud",
    delivery: { ackWaitMs: AI_TURN_LEASE_MS, maxAttempts: 50 },
  });

  return handle;
});

// No idempotency key: the DB claim is the only gate, so re-enqueues (recovery,
// continuation, stale-sweep) are always allowed and never silently swallowed.
const enqueueAiTurn = (job: AiTurnJob): Promise<unknown> => aiTurnQueue().send({ data: job, orderingKey: job.turnId });

/** Wake the durable queue promptly; the periodic sweep retries a failed wake-up. */
export const wakeAiMessageQueue = (conversationId: string): void => {
  void drainQueuedMessages(enqueueAiTurn, conversationId, running?.validateQueuedChatStart).catch(() =>
    log.warn("AI message queue wake-up failed", { code: "queue_wakeup_failed", conversationId }),
  );
};

/** Enqueue a turn created atomically by another durable AI workflow. */
export const enqueueExistingAiTurn = (input: AiTurnJob): Promise<unknown> => enqueueAiTurn(input);

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------

export type SubmitAiChatTurnInput = {
  wakeup?: AiChatTurnRunConfig["wakeup"];
  /** Platform-only authority, absent from request schemas. */
  accessSubject?: AccessSubject;
  writerOrigin?: AiChatTurnRunConfig["writerOrigin"];
  turnTrigger?: AiChatTurnRunConfig["turnTrigger"];
  sourceRestricted?: true;
  send?: AiChatTurnRunConfig["send"];
  codeOrigin?: AiChatTurnRunConfig["codeOrigin"];
  /** Only interactive Assistant HTTP handlers set this server-owned marker. */
  assistantChat?: true;
  /** Only a handler that saw a signed-in session (browser or Cloud app) sets this server-owned marker; see `AiChatTurnRunConfig`. */
  signedInSession?: true;
  conversationId: string;
  /** Who sends, asked again when the message goes into the chat; see `submitChatTurn`. */
  asker?: AiChatAsker;
  /** Stable public ID exposed as runtime context, not instructions. */
  chatId?: string;
  input: Input;
  userMessage: Message;
  actor?: RequestActor;
  locale?: string;
  theme?: "light" | "dark";
  timeZone?: string;
  modelPolicy?: AiModelPolicy;
  model?: AiModelRequest;
  /** Optional instructions that apply only to this turn. */
  systemPrompt?: string;
  clientToolIds?: AiClientToolId[];
  client?: AiLocalClient;
  currentView?: AiChatTurnRunConfig["currentView"];
  localContext?: AiLocalContext;
  toolSource?: AiTurnToolSource;
  canInspectAttachedImages?: boolean;
  toolApprovalContext?: AiToolApprovalContext;
  /** Retry-in-place: drop active messages with seq >= this before creating the turn. */
  truncateFromSeq?: number;
  /** The newest message that the retry knew; if the chat has gone on since, nothing is dropped. */
  newestSeenMessageId?: string;
  /** The message is the text in the input of this person; see `submitChatTurn`. */
  draft?: AiSubmittedDraft;
  sendKey?: AiMessageSend;
  resources?: AiConversationResourceObservation[];
  /** Quotes the server checked against their messages; the user message keeps them as `meta.quotes`. */
  quotes?: AiMessageQuote[];
  expectedFiles?: ReadonlyArray<{ path: string; version: number }>;
  /** Files of a draft that come into the chat with this message; see `submitChatTurn`. */
  uploads?: QueuedChatSubmission["uploads"];
  fileSnapshot?: AiConversationFileSnapshot;
  retrySourceTurnId?: string;
  /** The person changed the retried text: the new message is the person's own. */
  retryEdited?: true;
};

export const prepareAiChatTurn = async (input: SubmitAiChatTurnInput) => {
  assertInteractiveChatTurn(input);
  if (input.localContext && !input.client) throw new Error("Local context requires a local client.");
  if (input.clientToolIds?.length && input.toolSource?.kind !== "default") {
    throw new Error("Optional client tools require the default tool source.");
  }
  const files =
    input.fileSnapshot ??
    (await snapshotAiConversationFiles(input.conversationId, input.userMessage, input.expectedFiles, input.uploads?.files));
  const userMessage = canonicalizeAiConversationAttachments(input.userMessage, files);
  const inputMessage = canonicalizeAiConversationAttachments(
    { role: "user", content: typeof input.input === "string" ? [input.input] : input.input },
    files,
  );
  const canonicalInput = files?.attached.length ? inputMessage.content : input.input;
  const hasImageAttachments = Boolean(files?.attached.some((file) => isAiImageMediaType(file.mediaType)));
  const state = await readAiSettingsState();
  const canInspectAttachedImages =
    input.canInspectAttachedImages ??
    (input.toolSource?.kind === "default" && (await isAiVisionModelConfigured(input.modelPolicy?.allowedDataBoundaries, state)));
  let requested = input.model;
  let previousLabel: string | undefined;
  if (input.assistantChat) {
    const latest = await aiConversations.getLatestTurn({ conversationId: input.conversationId, kind: "chat" });
    const previous = latest ? await aiConversations.getTurnRunConfig({ conversationId: input.conversationId, turnId: latest.id }) : null;
    const inherited = previous?.kind === "chat" ? previous.model : undefined;
    requested ??= inherited;
    if (inherited && "id" in inherited && requested && "id" in requested && requested.id === inherited.id) {
      if (!state.profiles.some((profile) => profile.id === inherited.id)) {
        previousLabel = previous?.kind === "chat" ? (previous.modelLabel ?? inherited.id) : inherited.id;
        const subject = input.accessSubject ?? aiChatAccessSubject(input.actor);
        const prefs = subject?.type === "user" ? await aiUserPrefs.get(subject.userId) : null;
        requested = prefs?.selection && "class" in prefs.selection ? prefs.selection : { class: "balanced" };
      }
    }
  }
  const model = input.assistantChat
    ? await selectAssistantAiModel(input.accessSubject ?? aiChatAccessSubject(input.actor), requested, input.modelPolicy, state)
    : requested;
  const { resolved } = await validateAiTurnRequest(
    {
      ...(input.locale ? { locale: input.locale } : {}),
      input: canonicalInput,
      hasImageAttachments,
      canInspectAttachedImages,
      modelPolicy: input.modelPolicy,
      model,
    },
    state,
  );
  const quotaSubject = input.accessSubject ?? aiChatAccessSubject(input.actor);
  if (input.assistantChat && quotaSubject) await aiQuotas.assertAllowed(quotaSubject, resolved.profile.id, state);
  const modelLabel =
    resolved.profile.label + (resolved.profile.id !== resolved.profile.modelId ? ` · ${resolved.profile.variantLabel}` : "");
  const runConfig: AiChatTurnRunConfig = {
    ...(input.accessSubject ? { accessSubject: input.accessSubject } : {}),
    ...(input.writerOrigin
      ? { writerOrigin: input.writerOrigin }
      : input.actor?.kind === "user"
        ? { writerOrigin: { kind: "person" as const, id: input.actor.user.id } }
        : {}),
    kind: "chat",
    turnTrigger: input.turnTrigger,
    sourceRestricted: input.sourceRestricted,
    send: input.send,
    codeOrigin: input.codeOrigin,
    wakeup: input.wakeup,
    selectedSkillIds: [
      ...new Set(
        (userMessage.role === "user" ? userMessage.content : []).flatMap((part) => {
          const marker = parseAiResourceMarker(typeof part === "string" ? part : part.type === "text" ? part.text : "");
          return marker?.ref.type === "core.ai.skill" ? [marker.ref.id] : [];
        }),
      ),
    ],
    ...(input.assistantChat ? { assistantChat: true } : {}),
    ...(input.signedInSession ? { signedInSession: true } : {}),
    input: canonicalInput,
    chatId: input.chatId,
    actor: input.actor,
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.theme ? { theme: input.theme } : {}),
    ...(input.timeZone ? { timeZone: input.timeZone } : {}),
    modelPolicy: input.modelPolicy,
    model,
    modelResolved: resolved.model,
    modelLabel,
    ...(previousLabel ? { modelReplacement: { kind: "model_replaced", previousLabel, nextLabel: modelLabel } } : {}),
    systemPrompt: input.systemPrompt,
    files,
    canInspectAttachedImages,
    clientToolIds: input.clientToolIds,
    client: input.client,
    ...(input.currentView ? { currentView: input.currentView } : {}),
    localContext: input.localContext,
    toolSource: input.toolSource ?? { kind: "none" },
    toolApprovalContext: input.toolApprovalContext,
    ...(input.quotes?.length ? { quotes: input.quotes } : {}),
  };

  return {
    conversationId: input.conversationId,
    ...(input.asker ? { asker: input.asker } : {}),
    modelId: resolved.profile.id,
    runConfig,
    userMessage,
    truncateFromSeq: input.truncateFromSeq,
    ...(input.newestSeenMessageId ? { newestSeenMessageId: input.newestSeenMessageId } : {}),
    ...(input.draft ? { draft: input.draft } : {}),
    ...(input.sendKey ? { sendKey: input.sendKey } : {}),
    ...(input.uploads ? { uploads: input.uploads } : {}),
    resources: input.resources,
    retrySourceTurnId: input.retrySourceTurnId,
    ...(input.retryEdited ? { retryEdited: true as const } : {}),
  };
};

export const submitAiChatTurn = async (input: SubmitAiChatTurnInput): Promise<{ turn: AiTurn; message: AiStoredMessage }> => {
  const submitted = await aiConversations.submitChatTurn(await prepareAiChatTurn(input));
  await enqueueAiTurn({ conversationId: input.conversationId, turnId: submitted.turn.id });
  return submitted;
};

/** `use`, asked while the chat is locked. Throws `AiChatGone` when the asker may not use it any more. */
export const sendQueuedAiChatMessageNow = async (conversationId: string, id: string, asker: AiChatAsker) => {
  const receipt = await queuedMessageReceipt(conversationId, id);
  if (!receipt || receipt.state === "submitted" || receipt.state === "sending") return receipt;
  await assertQueuedMessageQuota(conversationId, id);
  const requested = await changeChatToUse({ conversationId, asker }, (tx) => requestQueuedMessageSendNow(conversationId, id, tx), {
    strength: "FOR NO KEY UPDATE",
  });
  if (!requested) return null;
  if (requested.interrupt) {
    const target = { conversationId, turnId: requested.interrupt.turnId };
    // The reconciler proves idle/waiting turns safe to stop. An orphaned effect
    // without a durable result instead leaves this entry visibly not sent.
    await reconcileQueuedInterruptions(conversationId);
    if ((await queuedMessageReceipt(conversationId, id))?.state === "sending")
      await publishAiTurnInterrupt({ ...target, requestId: crypto.randomUUID() }).catch(() => undefined);
  }
  wakeAiMessageQueue(conversationId);
  return queuedMessageReceipt(conversationId, id);
};

export type SubmitAiCompactionInput = AiChatAskerInput & {
  conversationId: string;
  actor?: RequestActor;
  modelPolicy?: AiModelPolicy;
  model?: AiModelRequest;
};

export const submitAiCompaction = async (input: SubmitAiCompactionInput): Promise<{ turn: AiTurn }> => {
  const { resolved } = await validateAiTurnRequest({ input: "", modelPolicy: input.modelPolicy, model: input.model });
  await aiModelAccess.assertAllowed(resolved.profile.modelId, aiChatAccessSubject(input.actor));
  const runConfig: AiCompactionTurnRunConfig = {
    kind: "compact",
    actor: input.actor,
    modelPolicy: input.modelPolicy,
    model: { id: resolved.profile.id },
    modelResolved: resolved.model,
  };
  const turn = await aiConversations.createCompactionTurn({
    asker: input.asker,
    conversationId: input.conversationId,
    modelId: resolved.profile.id,
    runConfig,
  });
  await enqueueAiTurn({ conversationId: input.conversationId, turnId: turn.id });
  return { turn };
};

// ---------------------------------------------------------------------------
// Abort
// ---------------------------------------------------------------------------

const turnAbortHandlers = new Set<(input: { conversationId: string; turnId: string }) => Promise<void>>();
/** Hosts serialize their durable effects before cancellation becomes visible to the executor. */
export const registerAiTurnAbortHandler = (handler: (input: { conversationId: string; turnId: string }) => Promise<void>) => {
  turnAbortHandlers.add(handler);
  return () => {
    turnAbortHandlers.delete(handler);
  };
};

export const abortAiTurn = async (input: {
  conversationId: string;
  turnId: string;
  /** Needs `use`, asked while the chat is locked. Throws `AiChatGone` when they may not use it any more. `null`: Cloud itself. */
  asker: AiChatAsker | null;
  actor: RequestActor;
  reason?: "retry";
}): Promise<{ ok: true }> => {
  if (turnAbortHandlers.size) {
    const config = await aiConversations.getTurnRunConfig(input);
    if (config?.kind === "chat" && config.codeReview) for (const handler of turnAbortHandlers) await handler(input);
  }
  // Capture wire coordinates before the cancellation flag can wake its owner.
  const active = await aiConversations.getActiveTurn({ conversationId: input.conversationId }).catch(() => null);
  const reason = input.reason ?? (input.actor.kind === "user" ? "user" : "service_account");
  const target = { conversationId: input.conversationId, turnId: input.turnId, reason };
  const request =
    input.asker === null
      ? await aiConversations.requestTurnAbort(target)
      : await changeChatToUse(
          { conversationId: input.conversationId, asker: input.asker },
          (tx) => aiConversations.requestTurnAbort(target, { db: tx }),
          { strength: "FOR NO KEY UPDATE" },
        );
  await finishAiTurnAbort(input, request, active);
  return { ok: true };
};

// ---------------------------------------------------------------------------
// Actions (approvals + frontend tool results)
// ---------------------------------------------------------------------------

export const AiTurnActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("approval_response"),
    approved: z.boolean(),
    remember: z.enum(["chat", "always"]).optional(),
    digest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  z.strictObject({ type: z.literal("tool_result"), result: AiClientToolResultSchema }),
]);
export type AiTurnActionInput = z.infer<typeof AiTurnActionSchema>;

const actionMatchesResolvedEvent = (action: AiTurnActionInput, event: InboundEvent | null, callId: string): boolean => {
  if (!event || event.callId !== callId) return false;
  if (action.type === "approval_response") return event.type === "approval_response" && event.approved === action.approved;
  return event.type === "tool_result" && isDeepStrictEqual(event.result, action.result);
};

export const listPendingAiTurnActions = async (input: { conversationId: string; turnId: string }): Promise<AiPendingTurnAction[]> => {
  const [actions, config] = await Promise.all([aiConversations.listPendingTurnActions(input), aiConversations.getTurnRunConfig(input)]);
  return aiTurnAllowsRememberedApprovals(config)
    ? actions
    : actions.map((action) => (action.type === "approval_request" ? { ...action, allowAlways: false, allowChat: false } : action));
};

export const submitAiTurnAction = async (input: {
  conversationId: string;
  turnId: string;
  callId: string;
  action: AiTurnActionInput;
  decidedBy: { userId: string; via: ApprovalDecisionChannel; deviceId?: string };
  toolApprovalContext?: AiToolApprovalChangeContext;
  /** Whether a person decides in a signed-in session; only such a decision may remember a website. */
  signedInSession?: boolean;
  /** Who sends a tool result. The result runs with the turn's actor, so a missing writer refuses it. */
  actor?: RequestActor;
}): Promise<{ ok: true } | { ok: false; status: 400 | 403 | 404 | 409; message: string }> => {
  const pending = await aiConversations.getPendingTurnAction(input);
  if (!pending) return { ok: false, status: 404, message: "This request has expired — the assistant already moved on." };
  if (pending.status === "resolved") {
    if (!actionMatchesResolvedEvent(input.action, pending.resolvedEvent, input.callId)) {
      return { ok: false, status: 409, message: "AI action was already resolved with a different response." };
    }
    // Idempotent retry: ensure a continuation is queued and return success.
    await enqueueAiTurn({ conversationId: input.conversationId, turnId: input.turnId }).catch(() => undefined);
    return { ok: true };
  }
  if (pending.status !== "pending") {
    return { ok: false, status: 404, message: "This request has expired — the assistant already moved on." };
  }

  if (input.action.type === "approval_response") {
    if (pending.kind === "client_tool") return { ok: false, status: 400, message: "Frontend tool requests require a tool result." };
    const remember = input.action.remember;
    if (remember) {
      const config = await aiConversations.getTurnRunConfig(input);
      const toolName = pending.rememberToolName ?? pending.name;
      const allowed = remember === "always" ? pending.allowAlways : (pending.allowChat ?? pending.allowAlways);
      if (
        !input.action.approved ||
        !allowed ||
        !input.toolApprovalContext ||
        !aiTurnAllowsRememberedApprovals(config) ||
        // A website is remembered only by a person in a signed-in session: `cld`, an API key, or another delegated
        // credential can approve this one request, but cannot let the next ones through.
        (toolName === AI_WEBSITE_APPROVAL_TOOL && (remember !== "chat" || !input.signedInSession))
      ) {
        return { ok: false, status: 400, message: "This approval cannot be remembered." };
      }
    }
    if (pending.approvalId) {
      const decision = await approvals.decide(
        pending.approvalId,
        { approved: input.action.approved, digest: input.action.digest },
        input.decidedBy,
      );
      if (!decision.ok)
        return decision.code === "REVIEW_CHANGED"
          ? { ok: false, status: 409, message: "This draft changed. Reload and review it before approving." }
          : decision.code === "REVIEW_OUTDATED"
            ? { ok: false, status: 409, message: "This proposal can no longer be shown in full. Decline it and ask for a new one." }
            : decision.code === "REJECT_ONLY"
              ? { ok: false, status: 403, message: "Approve this request in Cloud. An editor can only reject it." }
              : decision.code === "ALREADY_DECIDED"
                ? { ok: false, status: 409, message: "AI action was already resolved with a different response." }
                : { ok: false, status: 404, message: "This request has expired — the assistant already moved on." };
    }
    if (remember && input.toolApprovalContext) {
      const toolName = pending.rememberToolName ?? pending.name;
      await rememberAiToolApproval(input.toolApprovalContext, {
        toolName,
        approvalScope: pending.approvalScope,
        conversationId: remember === "chat" ? input.conversationId : null,
      });
    }
    await aiToolAudit
      .noteApprovalResolved({
        turnId: input.turnId,
        callId: input.callId,
        decidedVia: input.decidedBy.via,
        approvalState: input.action.approved
          ? remember === "always"
            ? "approved_always"
            : remember === "chat"
              ? "approved_for_chat"
              : "approved_once"
          : "rejected",
      })
      .catch(() => undefined);

    const resolved = await aiConversations.resolvePendingTurnAction({
      ...input,
      signedInSession: input.signedInSession === true,
      event: { type: "approval_response", callId: input.callId, approved: input.action.approved },
    });
    if (!resolved) {
      const raced = await aiConversations.getPendingTurnAction(input);
      if (!raced || !actionMatchesResolvedEvent(input.action, raced.resolvedEvent, input.callId)) {
        return { ok: false, status: 409, message: "AI action was already resolved with a different response." };
      }
    }
  } else {
    if (pending.kind !== "client_tool") return { ok: false, status: 400, message: "Approval requests require an approval response." };
    const config = await aiConversations.getTurnRunConfig(input);
    if (!input.actor || !mayWriteIntoAiTurn(input.actor, config?.actor)) {
      return { ok: false, status: 403, message: AI_TURN_WRITE_FORBIDDEN };
    }
    const resolved = await aiConversations.resolvePendingTurnAction({
      ...input,
      signedInSession: input.signedInSession === true,
      event: { type: "tool_result", callId: input.callId, result: input.action.result },
    });
    if (!resolved) {
      const raced = await aiConversations.getPendingTurnAction(input);
      if (!raced || !actionMatchesResolvedEvent(input.action, raced.resolvedEvent, input.callId)) {
        return { ok: false, status: 409, message: "AI action was already resolved with a different response." };
      }
    }
    await aiToolAudit.noteToolCompleted({ turnId: input.turnId, callId: input.callId, isError: false }).catch(() => undefined);
  }

  wakeAiMessageQueue(input.conversationId);
  await enqueueAiTurn({ conversationId: input.conversationId, turnId: input.turnId });
  return { ok: true };
};

// ---------------------------------------------------------------------------
// Worker + sweep lifecycle
// ---------------------------------------------------------------------------

type ApprovalRequestedListener = NonNullable<ExecutorConfig["onApprovalRequested"]>;

const runClaimedTurn = async (
  job: AiTurnJob,
  signal: AbortSignal,
  leaseOwner: string,
  onTurnFinalized?: (event: AiTurnFinalizedEvent) => Promise<void>,
  onApprovalRequested?: ApprovalRequestedListener,
  tools?: readonly AiRuntimeTool[],
  beforeChatTurn?: ExecutorConfig["beforeChatTurn"],
): Promise<void> => {
  const timeoutMinutes = await coreSettings.get<number>("ai.turn_timeout_minutes");
  const runBudgetMs = Math.max(0, Number(timeoutMinutes ?? 30)) * 60_000;
  const claim =
    (await aiConversations.claimTurn({
      ...job,
      leaseOwner,
      leaseMs: AI_TURN_LEASE_MS,
      from: "queue",
      maxAttempts: AI_TURN_MAX_ATTEMPTS,
      runBudgetMs,
    })) ??
    (await aiConversations.claimTurn({
      ...job,
      leaseOwner,
      leaseMs: AI_TURN_LEASE_MS,
      from: "waiting",
      maxAttempts: AI_TURN_MAX_ATTEMPTS,
      runBudgetMs,
    }));

  if (!claim) return; // Already owned, done, cancelled, or attempt-capped.

  const executor = new AiTurnExecutor({
    leaseOwner,
    tools,
    heartbeatMs: AI_TURN_HEARTBEAT_MS,
    enqueueContinuation: (input) => enqueueAiTurn(input).then(() => undefined),
    onTurnFinalized,
    onApprovalRequested,
    beforeChatTurn,
  });
  await executor.run({ conversationId: job.conversationId, turnId: job.turnId, claim, signal });
};

const processMessage = async (
  message: Pick<QueueMessage<AiTurnJob>, "messageId" | "data" | "heartbeat">,
  signal: AbortSignal,
  onTurnFinalized?: (event: AiTurnFinalizedEvent) => Promise<void>,
  onApprovalRequested?: ApprovalRequestedListener,
  tools?: readonly AiRuntimeTool[],
  beforeChatTurn?: ExecutorConfig["beforeChatTurn"],
): Promise<void> => {
  const leaseOwner = `${AI_WORKER_ID}:${message.messageId}:${crypto.randomUUID()}`;
  let heartbeatFailed = false;
  // runtime-timer: lease heartbeat of work already in flight; quiesce drains that work, so the lease must keep running.
  const touch = setInterval(() => {
    void message
      .heartbeat()
      .then(() => {
        heartbeatFailed = false;
      })
      .catch(() => {
        if (!heartbeatFailed && !signal.aborted) {
          log.warn("AI queue heartbeat failed", {
            code: "queue_heartbeat_failed",
            conversationId: message.data.conversationId,
            turnId: message.data.turnId,
          });
        }
        heartbeatFailed = true;
      });
  }, AI_TURN_HEARTBEAT_MS);
  if (typeof touch === "object" && "unref" in touch) touch.unref();
  try {
    await runClaimedTurn(message.data, signal, leaseOwner, onTurnFinalized, onApprovalRequested, tools, beforeChatTurn);
  } catch (error) {
    log.error("AI turn worker error", {
      conversationId: message.data.conversationId,
      turnId: message.data.turnId,
      error,
    });
  } finally {
    clearInterval(touch);
    if (!signal.aborted) wakeAiMessageQueue(message.data.conversationId);
  }
};

const publishSweepFinished = async (turn: AiTurnFinalizedAction & { error?: string }, status: "failed" | "aborted"): Promise<void> => {
  // A legacy routine shares the conversation, but never owns its interactive stream.
  if (isRetiredRoutineConfig(await aiConversations.getTurnRunConfig(turn))) return;
  await publishAiWireEvent({
    v: 1,
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    attempt: turn.attempt,
    seq: turn.seq,
    type: "turn_finished",
    status,
    error: status === "failed" ? (turn.error ?? "AI turn failed.") : null,
  }).catch(() =>
    log.warn("AI completion notification failed", {
      code: "completion_publish_failed",
      conversationId: turn.conversationId,
      turnId: turn.turnId,
    }),
  );
};

export const sweepAiRuntime = async (onTurnFinalized?: (event: AiTurnFinalizedEvent) => Promise<void>): Promise<void> => {
  await aiQuotas.prune().catch(() => log.warn("Quota retention failed", { code: "quota_retention_failed" }));
  await pruneDraftFiles().catch(() => log.warn("Files of drafts could not be cleaned up", { code: "draft_file_retention_failed" }));
  await drainQueuedMessages(enqueueAiTurn, undefined, running?.validateQueuedChatStart);
  const limit = 200; // The existing runtime sweep batch, shared with delegated-completion repair.
  const sweep = await aiConversations.sweepTurns({ maxAttempts: AI_TURN_MAX_ATTEMPTS, limit });
  await Promise.all([
    ...sweep.requeued.map((job) =>
      enqueueAiTurn(job).catch(() => log.warn("AI recovery enqueue failed", { code: "recovery_enqueue_failed", ...job })),
    ),
    ...sweep.failed.map((turn) => publishSweepFinished(turn, "failed")),
    ...sweep.aborted.map((turn) => publishSweepFinished(turn, "aborted")),
  ]);
  if (onTurnFinalized) {
    await Promise.all([
      ...sweep.failed.map((turn) =>
        onTurnFinalized({ conversationId: turn.conversationId, turnId: turn.turnId, status: "failed", kind: null }),
      ),
      ...sweep.aborted.map((turn) =>
        onTurnFinalized({ conversationId: turn.conversationId, turnId: turn.turnId, status: "aborted", kind: null }),
      ),
    ]);
  }
  if (sweep.requeued.length || sweep.failed.length || sweep.aborted.length) {
    log.info("AI runtime sweep", { requeued: sweep.requeued.length, failed: sweep.failed.length, aborted: sweep.aborted.length });
  }
  await sweepAiChatDone(limit);
};

type AiRuntimeState = {
  listeners: Set<(event: AiTurnFinalizedEvent) => Promise<void>>;
  approvalListeners: Set<ApprovalRequestedListener>;
  validateQueuedChatStart?: ValidateQueuedChatStart;
  stop: () => void;
};

let running: AiRuntimeState | null = null;
let refCount = 0;

export const startAiRuntime = (
  input: {
    /** Host-owned tools for default Assistant turns. Register on the first runtime start. */
    tools?: readonly AiRuntimeTool[];
    concurrency?: number;
    /** Host-owned admission after the worker resolves the executed model. */
    beforeChatTurn?: ExecutorConfig["beforeChatTurn"];
    /** Recover host-owned terminal bookkeeping after crashes. */
    onSweep?: () => Promise<void>;
    /** Host-owned admission policy; runs on the current queued snapshot under the conversation lock. */
    validateQueuedChatStart?: ValidateQueuedChatStart;
    onTurnFinalized?: (event: AiTurnFinalizedEvent) => Promise<void>;
    onApprovalRequested?: ApprovalRequestedListener;
  } = {},
): (() => void) => {
  const listener = input.onTurnFinalized ? (event: AiTurnFinalizedEvent) => input.onTurnFinalized!(event) : null;
  const approvalListener: ApprovalRequestedListener | null = input.onApprovalRequested
    ? (event) => input.onApprovalRequested!(event)
    : null;
  if (running) {
    refCount += 1;
    if (listener) running.listeners.add(listener);
    if (approvalListener) running.approvalListeners.add(approvalListener);
    return releaseAiRuntime(listener, approvalListener);
  }

  const concurrency = Math.min(Math.max(Math.floor(input.concurrency ?? AI_TURN_WORKER_CONCURRENCY), 1), 64);
  const controller = new AbortController();
  const listeners = new Set<(event: AiTurnFinalizedEvent) => Promise<void>>();
  if (listener) listeners.add(listener);
  const approvalListeners = new Set<ApprovalRequestedListener>();
  if (approvalListener) approvalListeners.add(approvalListener);
  refCount = 1;
  const dispatchTurnFinalized = async (event: AiTurnFinalizedEvent): Promise<void> => {
    const results = await Promise.allSettled([...listeners].map((notify) => notify(event)));
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === "rejected").map((result) => result.reason);
    if (errors.length > 0) throw new AggregateError(errors, `${errors.length} AI turn finalized listener(s) failed`);
  };

  const dispatchApprovalRequested: ApprovalRequestedListener = async (event) => {
    const results = await Promise.allSettled([...approvalListeners].map((notify) => notify(event)));
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === "rejected").map((result) => result.reason);
    if (errors.length) throw new AggregateError(errors, `${errors.length} AI approval requested listener(s) failed`);
  };

  // runtime-timer: supervises the Sync worker, which follows quiesce and retries its resume without a limit.
  void superviseRuntimeTask({
    name: "AI turn worker",
    signal: controller.signal,
    run: async (signal) => {
      const worker = await aiTurnQueue().process({ concurrency, signal }, async (message) => {
        // A worker that stops, for a shutdown or for maintenance, may have received a turn it has not begun. An answer can
        // take longer than the stop waits, and would then show as stopped, so the turn goes back for the next worker.
        if (signal.aborted || backgroundWork.paused()) await enqueueAiTurn(message.data);
        else
          await processMessage(
            message,
            message.signal,
            dispatchTurnFinalized,
            dispatchApprovalRequested,
            input.tools,
            input.beforeChatTurn,
          );
      });
      try {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        worker.stop();
      }
    },
    onError: ({ error, failureCount, retryInMs }) =>
      log.error("AI turn worker failed to start; retrying", {
        error,
        failureCount,
        retryInMs,
      }),
  });

  const sweep = startRuntimeInterval({
    run: async () => {
      await Promise.all([sweepAiRuntime(dispatchTurnFinalized), input.onSweep?.()]);
    },
    intervalMs: AI_QUEUE_SWEEP_INTERVAL_MS,
    onError: (error) => log.warn("AI runtime sweep failed", { error }),
  });

  const stopDictations = startAiDictationRuntime();
  const state: AiRuntimeState = {
    listeners,
    approvalListeners,
    validateQueuedChatStart: input.validateQueuedChatStart,
    stop: () => {
      if (running !== state) return;
      controller.abort();
      stopDictations();
      void sweep.stop();
      listeners.clear();
      approvalListeners.clear();
      running = null;
      refCount = 0;
    },
  };
  running = state;
  log.info("AI runtime started", { workerId: AI_WORKER_ID, concurrency });
  return releaseAiRuntime(listener, approvalListener);
};

const releaseAiRuntime = (
  listener: ((event: AiTurnFinalizedEvent) => Promise<void>) | null,
  approvalListener: ApprovalRequestedListener | null,
): (() => void) => {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const state = running;
    if (!state) return;
    if (listener) state.listeners.delete(listener);
    if (approvalListener) state.approvalListeners.delete(approvalListener);
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0) state.stop();
  };
};

/**
 * Raises the approval hooks again for the approvals a conversation waits on,
 * once its last browser tab closed. The hooks themselves skip approvals that
 * were already notified, so a repeated call sends nothing twice.
 */
export const notifyAiConversationUnwatched = async (conversationId: string): Promise<void> => {
  const listeners = running?.approvalListeners;
  if (!listeners?.size) return;
  for (const approvalId of await waitingAiApprovals(conversationId))
    await Promise.allSettled([...listeners].map((notify) => notify({ approvalId })));
};

export const __aiRuntimeTest = { actionMatchesResolvedEvent, processMessage, publishSweepFinished };

export { type AiAutomationBudget, AiAutomationBudgetError, exhaustedAutomationBudget } from "./automation-budget";
export { AUTOMATION_TURN_BUDGET } from "./code-authoring-turn";
export { editAiApprovalDraft } from "./draft-edit";
export type AiChatTurnAdmission = NonNullable<ExecutorConfig["beforeChatTurn"]>;

export { enqueueAiChatSend } from "./chat-send";
export { AiTurnFailure } from "./turn-failure";

export { markAiWakeupMissed } from "./wakeup-store";
