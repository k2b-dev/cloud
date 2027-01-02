import type { AssistantMessage, CompactEvent, LoopAggregate, Message, NessiLoop, OutboundEvent, Tool } from "@k2b/nessi";
import { compact, nessi } from "@k2b/nessi";
import { z } from "zod";
import { capabilityReviewRememberScope } from "../_internal/capability-reviews";
import { splitCapabilityChatAsks } from "../_internal/capability-sentences";
import { getApp, getCapability, listCapabilities } from "../_internal/registry";
import { BlockViewSchema } from "../blocks/schema";
import { viewForm } from "../blocks/view-form";
import { capabilityCallFromTool } from "../capabilities/calls";
import type { CapabilityActionReviewData } from "../contracts/capabilities";
import { CapabilityActionReviewDataSchema, capabilityActionPolicy, NormalizedCapabilityCallSchema } from "../contracts/capabilities";
import type { AccessSubject, RequestActor } from "../server";
import { approvalAssurance, approvalScopeFromToolName, approvals } from "../services/approvals";
import { logger, trace } from "../services/logging";
import { coreSettings } from "../services/settings/api";
import type { AiModelRequest } from "../shared/ai-models";
import { resolveAppIdentityPresentation } from "../shared/app-presentation";
import { normalizeLocale } from "../shared/locale";
import { type AiActionCheck, type AiStoredActionReview, storedActionReview } from "./action-review";
import { chatMemoryOwner } from "./agents/chat-memory-owner";
import {
  AI_WEBSITE_APPROVAL_TOOL,
  type AiToolApprovalContext,
  aiToolAllowsAlways,
  aiToolApprovalScope,
  aiTurnAllowsRememberedApprovals,
  chatMaySkipCards,
  hasRememberedAiToolApproval,
} from "./approvals";
import { aiChatAccessSubject, resolveAssistantAudioModel } from "./assistant-models";
import { CODE_RUNTIME_TOOL_NAMES } from "./browser-code-contracts";
import {
  type AiCapabilityCatalogEntry,
  aiCapabilityArguments,
  buildAiCapabilityCatalog,
  buildAiCapabilityHistoryCatalog,
  createAiToolResolver,
} from "./capabilities";
import {
  AiCapabilityExecutionError,
  aiCapabilityCheckResult,
  checkAiCapability,
  executeAiCapability,
  resolveAiCapabilityActor,
  reviewAiCapability,
} from "./capability-execution";
import { aiChatMessages } from "./chat/messages";
import { isFailedTool } from "./chat/tool-groups";
import { aiTurnErrorText } from "./chat/turn-error";
import { layoutAiTurn, showsNothing } from "./chat/turn-layout";
import { mayReadChat } from "./chat-asker";
import { createChoiceCapabilityOrigin, projectAiChoices, viewChoice } from "./choices";
import {
  AUTOMATION_TURN_BUDGET,
  CODE_AUTHORING_TURN_BUDGET,
  createCodeAuthoringTurnBudget,
  isAutomaticAiChatTurn,
} from "./code-authoring-turn";
import { aiCodeReviewToolAllowed } from "./code-review-turn";
import { createCloudCompaction } from "./compaction";
import { CLOUD_AI_CODE_AUTHORING_TOOL_NAMES, createAiTurnCodeAndClientTools, createConfiguredDefaultCloudAiTools } from "./default-tools";
import { editedDraftArguments } from "./draft-edit";
import { aiFileStore } from "./files-store";
import { createFormCapabilityConsent } from "./forms";
import { cardToolResult, chartToolResult, gustavViewHeading } from "./gustav-views";
import { readAiTurnCallUsage } from "./inference-calls";
import { AI_LIVE_ARGS_INTERVAL_MS, createLiveArgsReader } from "./live-tool-args";
import { AI_LOCAL_TOOL_NAMES } from "./local-tool-contracts";
import { isMalformedToolCallId } from "./malformed-tool-calls";
import { aiMemories } from "./memories";
import { createCloudAiMemoryTool } from "./memory-tool";
import { recordAiMemoryWorkflowEvidence } from "./memory-workflow-evidence";
import { readQueuedTurnInterruption, reconcileQueuedInterruptions } from "./message-queue";
import { aiModelAccess } from "./model-access";
import { aiNextMessageEnabled, suggestNextMessage } from "./next-message";
import { withPlaceAssistantContext } from "./place-prompt";
import { loadPlaceAssistantRound } from "./place-round";
import { rejectUnavailablePlaceCalls, resolveAiPlaceTools } from "./place-tools";
import { type AiUserPrefs, aiActorUser, aiUserPrefs } from "./prefs";
import { CloudAiPresentedResourceSchema } from "./present-resources";
import type { AiResourceContext } from "./projects-authorization";
import {
  AI_TURN_LEASE_MS,
  type AiTurnBlock,
  type AiWireEvent,
  applyWireEventToBlocks,
  buildBlocksFromMessages,
  canonicalToolName,
  compactionBlockId,
  reconcileResolvedTurnActions,
  steerAppliedBlockId,
  steerMessageBlockId,
  streamBlockId,
  toolBlockId,
} from "./protocol";
import { retryTransientProviderErrors } from "./provider-retry";
import { publicAiToolBlock, publicAiToolInput, publicAiToolResult } from "./public-tool-input";
import { assistantQuotaProvider, blockedAiCall, inferenceProvider } from "./quota-provider";
import { aiQuotas } from "./quotas";
import { collectConversationResourceObservations } from "./resource-refs";
import { capabilityResultView } from "./result-view";
import { assertInteractiveChatTurn } from "./retired-routines";
import { compactCapabilityReview } from "./review-content";
import { AiRunTimeout } from "./run-timeout";
import { isAiVisionModelConfigured, type resolveAiModel } from "./settings";
import { mergeAiSkillCatalog, selectAiSkillCatalog } from "./skill-catalog";
import { createCloudAiLoadSkillTool, createCloudAiSearchSkillsTool, loadSelectedAiSkills, selectedAiSkillNames } from "./skill-tool";
import { aiSkills } from "./skills";
import {
  AI_TOOL_CHECK_STALE_MS,
  aiConversations,
  claimAiToolCheck,
  readAiToolCheck,
  recordAiToolReview,
  recordAiWebsiteReceipts,
  settleAiToolCheck,
} from "./store";
import { AiSenderRefused, currentAiSender, withStoredLimit } from "./stored-sender";
import { AI_LIVE_SNAPSHOT_INTERVAL_MS, publishAiWireEvent, subscribeAiTurnInterrupts } from "./stream";
import { composeAiSystemPrompt } from "./system-prompt";
import { aiToolAudit } from "./tool-audit";
import { scopeAiToolCallIds } from "./tool-call-ids";
import { acceptCanonicalToolNames } from "./tool-call-names";
import { resolveAiToolResultMaxChars } from "./tool-result-budget";
import { type AiApprovalUse, aiApprovalAskedLater, aiToolPromptHints, type PreparedAiTools, prepareAiTools } from "./tools";
import { AiTranscriptionError } from "./transcription";
import { AI_ACTION_BUDGET_MS } from "./turn-action-budget";
import { aggregateAiTurn } from "./turn-aggregate";
import {
  AiSelectedSkillGone,
  AiTurnFailure,
  type AiTurnFailureInfo,
  type AiTurnFailureReason,
  aiIssueDiagnostic,
  aiTurnFailureFromThrown,
  aiTurnReasonFromThrown,
  rememberProviderErrors,
} from "./turn-failure";
import { type AiTurnGuidance, loadAiTurnGuidance } from "./turn-guidance";
import { installAiTurnInferenceAllocation } from "./turn-inference-budget";
import { AiTurnInterruption, interruptedToolResult, isQueueInterruptedResult } from "./turn-interruption";
import { type AiTurnPolicyToolCall, applyAiTurnPolicy, isAssistantChatTurn } from "./turn-policy";
import { createTurnTimingRecorder, withDurableTurnTiming } from "./turn-timing";
import type {
  AiApprovalTarget,
  AiChatTurnRunConfig,
  AiFrontendToolMode,
  AiModelProfile,
  AiPendingTurnActionRecord,
  AiRuntimeTool,
  AiStoredMessage,
  AiToolPresentation,
  AiTurnClaim,
  AiTurnFinalizedEvent,
  AiTurnRunConfig,
  AiTurnSteer,
  AiWebsiteReceipt,
} from "./types";
import { isAiImageMediaType } from "./types";
import { validateAiTurnRequest } from "./validate";
import { CLOUD_AI_VIEW_ICONS, CloudAiViewSummarySchema } from "./view-block";
import { createAiWakeupTools } from "./wakeup-tools";

const log = logger("ai:executor");

const AI_COALESCE_MS = 25;
const AI_COALESCE_MAX_CHARS = 512;

// Failed or cut-off generation can contain calls that nessi deliberately never executes or resumes.
// Malformed calls are skipped too: they never run.
const isToolRound = (message: AssistantMessage): boolean =>
  message.stopReason !== "error" &&
  message.stopReason !== "interrupted" &&
  message.stopReason !== "aborted" &&
  message.stopReason !== "max_tokens" &&
  message.content.some((block) => block.type === "tool_call" && !isMalformedToolCallId(block.id));

const toolRoundState = (messages: AiStoredMessage[]): { issued: number; completed: number } => {
  const completedCallIds = new Set(messages.flatMap(({ message }) => (message.role === "tool_result" ? [message.callId] : [])));
  const rounds = messages.flatMap(({ message }) => {
    if (message.role !== "assistant" || !isToolRound(message)) return [];
    const callIds = message.content.flatMap((block) => (block.type === "tool_call" && !isMalformedToolCallId(block.id) ? [block.id] : []));
    return callIds.length > 0 ? [callIds] : [];
  });
  return {
    issued: rounds.length,
    completed: rounds.filter((callIds) => callIds.every((callId) => completedCallIds.has(callId))).length,
  };
};

const lastToolRoundFailed = (messages: AiStoredMessage[], blocks: AiTurnBlock[]): boolean => {
  const latest = messages.findLast(({ message }) => message.role === "assistant")?.message;
  if (latest?.role !== "assistant") return false;
  const callIds = new Set(latest.content.flatMap((block) => (block.type === "tool_call" ? [block.id] : [])));
  // A worker may have stored a malformed call but crashed before its error result; nessi stores it on resume without an event.
  return (
    [...callIds].some(isMalformedToolCallId) ||
    blocks.some((block) => block.kind === "tool" && callIds.has(block.callId) && isFailedTool(block))
  );
};

// The chat's rule for an ending without any answer, applied to the whole turn. Code presentations and versions count
// as results, as in every host that shows them.
const leavesNothingToShow = (blocks: readonly AiTurnBlock[]): boolean =>
  showsNothing(layoutAiTurn(blocks, { phase: "completed", codePresentations: true, codeVersions: true }));

const indexConversationResources = async (input: Parameters<typeof aiConversations.indexConversationResources>[0]): Promise<void> => {
  try {
    await aiConversations.indexConversationResources(input);
  } catch (error) {
    log.warn("Failed to index AI conversation resources", {
      conversationId: input.conversationId,
      turnId: input.turnId,
      error,
    });
  }
};

const recordMemoryWorkflowEvidence = async (input: Parameters<typeof recordAiMemoryWorkflowEvidence>[0]): Promise<void> => {
  try {
    await recordAiMemoryWorkflowEvidence(input);
  } catch (error) {
    log.warn("Failed to record AI workflow evidence", {
      conversationId: input.conversationId,
      turnId: input.turnId,
      capabilityId: input.capabilityId,
      error,
    });
  }
};

/**
 * Indexes what a finished tool call read or delivered; never throws. A browser tool ends here too, once the turn
 * continues with the result the browser reported.
 */
const indexConversationToolSource = async (input: {
  conversationId: string;
  turnId: string;
  callId: string;
  name: string;
  args: unknown;
  result: unknown;
  isError: boolean;
}): Promise<void> => {
  if (input.isError) return;
  try {
    if (input.name.startsWith("code_")) {
      const resources = collectConversationResourceObservations(input.result);
      if (resources.length)
        await indexConversationResources({
          conversationId: input.conversationId,
          turnId: input.turnId,
          callId: input.callId,
          resources,
        });
    }
    let source: Parameters<typeof aiConversations.indexConversationSource>[0]["source"] | null = null;
    const args = typeof input.args === "object" && input.args !== null ? (input.args as Record<string, unknown>) : {};
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const result = typeof input.result === "object" && input.result !== null ? (input.result as Record<string, unknown>) : {};
    if (input.name === "web_search") {
      const query = text(args.query);
      // One entry per query: each search is something the user may want to see that the assistant looked up.
      const key = query ? `web_search:${query.replace(/\s+/gu, " ").toLocaleLowerCase()}` : "web_search";
      source = { kind: "activity", key, title: query || "Web search", preview: "Searched the web", icon: "ti ti-world" };
    } else if (input.name === "present" && result.resource) {
      const resource = CloudAiPresentedResourceSchema.safeParse(result.resource);
      if (!resource.success) return;
      const { type, id, title, preview, icon } = resource.data;
      source = {
        kind: "result",
        key: `resource:${JSON.stringify([type, id])}`,
        ref: { type, id },
        title,
        preview,
        icon,
      };
    } else if (input.name === "present" && text(result.path)) {
      const path = text(result.path);
      // A view records what it shows, so lists name it ("Chart") with its sign instead of a file size.
      const view = CloudAiViewSummarySchema.safeParse(result.view);
      const blocks = BlockViewSchema.safeParse(result.view);
      const heading = blocks.success ? gustavViewHeading(blocks.data) : undefined;
      source = {
        kind: "result",
        key: path,
        title: text(args.title) || heading?.title || path.slice(path.lastIndexOf("/") + 1),
        preview: text(args.description) || undefined,
        icon: heading?.icon ?? (view.success ? CLOUD_AI_VIEW_ICONS[view.data.view] : "ti ti-file"),
      };
    } else if (input.name === "show" && result.view) {
      const blocks = BlockViewSchema.safeParse(result.view);
      const heading = blocks.success ? gustavViewHeading(blocks.data) : { icon: "ti ti-layout-cards" };
      source = { kind: "result", key: `view:${input.callId}`, title: heading.title || "View", icon: heading.icon };
    } else if (["chart", "card", "cloud_card"].includes(input.name) && result.view) {
      // Gustav's own chart or key figure is a result of the chat like a presented file; the box jumps to it.
      source = {
        kind: "result",
        key: `view:${input.callId}`,
        title: text(args.title) || input.name,
        preview: text(args.subtitle) || text(args.caption) || undefined,
        icon: input.name === "chart" ? "ti ti-chart-bar" : "ti ti-layout-cards",
      };
    } else if (input.name === "web_extract" && typeof input.result === "object" && input.result !== null) {
      const result = input.result as Record<string, unknown>;
      if (typeof result.url === "string" && result.url.trim()) {
        const url = new URL(result.url);
        url.hash = "";
        source = {
          kind: "web",
          key: url.href,
          title: typeof result.title === "string" && result.title.trim() ? result.title.trim() : url.hostname,
          preview: typeof result.description === "string" ? result.description.trim().slice(0, 500) : undefined,
          icon: "ti ti-world",
          href: url.href,
        };
      }
    }
    if (!source) return;
    await aiConversations.indexConversationSource({
      conversationId: input.conversationId,
      turnId: input.turnId,
      callId: input.callId,
      source,
    });
  } catch (error) {
    log.warn("Failed to index AI conversation source", {
      conversationId: input.conversationId,
      turnId: input.turnId,
      error,
    });
  }
};

const memoryQueryFromInput = (input: unknown): string => {
  if (typeof input === "string") return input;
  if (!Array.isArray(input)) return "";
  return input
    .map((part) => {
      if (typeof part === "string") return part;
      if (typeof part !== "object" || part === null || !("type" in part)) return "";
      return part.type === "text" && "text" in part && typeof part.text === "string" ? part.text : "";
    })
    .join(" ")
    .trim();
};

const accessSubjectForActor = (actor: RequestActor | undefined): AccessSubject | null => {
  if (!actor) return null;
  if (actor.kind === "user") return { type: "user", userId: actor.user.id };
  if (actor.delegatedUser) {
    return { type: "user", userId: actor.delegatedUser.id, delegatedByServiceAccountId: actor.serviceAccount.id };
  }
  return { type: "service_account", serviceAccountId: actor.serviceAccount.id };
};

/**
 * An answer begins and goes on only while the person for whom it runs still has the chat. Asked each time it begins or goes on,
 * before each further step of the model, and before each tool: since the person was asked, the message can have waited, a card
 * can have been open for hours, Core can have started again, and an answer can take half an hour.
 *
 * To read is enough here: whether the person may write was asked with their request, and without one nobody has more in a
 * private chat. A program writes for its person, so the same counts for it. A run that names no person is work of Cloud itself.
 *
 * Everybody in the chat can read the text when a tool did not run, so it says nothing about the person.
 */
const assertRunHasChat = async (conversationId: string, config: AiTurnRunConfig): Promise<void> => {
  const subject = (config.kind === "chat" ? config.accessSubject : undefined) ?? accessSubjectForActor(config.actor);
  if (subject?.type !== "user" || (await mayReadChat({ conversationId, asker: { storedPersonId: subject.userId } }))) return;
  throw new AiTurnFailure("not_allowed", "This answer may not go on.");
};

const resourceContextForActor = (actor: RequestActor | undefined): AiResourceContext | null => {
  const accessSubject = accessSubjectForActor(actor);
  return actor && accessSubject ? { actor, accessSubject } : null;
};

export type ExecutorConfig = {
  /** Host-owned tools added to default Assistant turns; matching names replace the platform implementation. */
  tools?: readonly AiRuntimeTool[];
  leaseOwner: string;
  heartbeatMs: number;
  /** Re-enqueue continuation work after a suspension so any worker can resume it. */
  enqueueContinuation: (input: { conversationId: string; turnId: string }) => Promise<void>;
  /** Settings/model resolution seam — tests inject a fake so they never touch shared settings. */
  validateTurn?: typeof validateAiTurnRequest;
  /** Host policy sees the executed profile, never a requested class or display label.
   * Optional instructions are rebuilt once per attempt, before any model call, and are never persisted in history. */
  beforeChatTurn?: (input: {
    turnId: string;
    conversationId: string;
    leaseOwner: string;
    runConfig: AiChatTurnRunConfig;
    profile: AiModelProfile;
    /** Execution cancellation, shared with model and tool work. */
    signal: AbortSignal;
  }) => Promise<{ systemPrompt?: string } | void>;
  /** Runs after the durable turn state and final wire event are flushed. */
  onTurnFinalized?: (event: AiTurnFinalizedEvent) => Promise<void>;
  onApprovalRequested?: (event: { approvalId: string }) => Promise<void>;
  /** Waits before retrying a transient provider failure without Retry-After; tests shorten them. */
  providerRetryDelaysMs?: readonly number[];
};

type ResolvedModel = Awaited<ReturnType<typeof resolveAiModel>>;
type ValidatedTurn = { settings: Awaited<ReturnType<typeof validateAiTurnRequest>>["settings"]; resolved: ResolvedModel };

// One entry per steering text returned to nessi.
const createChatSteering =
  (input: { appliedSteers: AiTurnSteer[]; takePendingSteers: () => Promise<AiTurnSteer[]>; noteSteering: () => void }) =>
  async ({ signal }: { signal: AbortSignal }) => {
    if (signal.aborted) return undefined;
    const steers = await input.takePendingSteers();
    input.appliedSteers.push(...steers);
    if (steers.length > 0) input.noteSteering();
    return steers.length > 0 ? steers.map((steer) => steer.text) : undefined;
  };

// ---------------------------------------------------------------------------
// Baseline rebuild — reconstruct the full active-turn view from persisted rounds
// ---------------------------------------------------------------------------

const withResultView = (block: AiTurnBlock): AiTurnBlock => {
  if (block.kind !== "tool" || block.status !== "completed" || block.isError) return block;
  const view = capabilityResultView(block.result, block.name) ?? undefined;
  return {
    ...block,
    view,
    ...(viewChoice(view ?? null) ? { choice: block.choice ?? { state: "open" } } : {}),
    ...(view && viewForm(view.blocks) && block.presentation?.kind === "capability" ? { form: block.form ?? { state: "open" } } : {}),
  };
};

const rebuildBlocksFromMessages = (
  messages: AiStoredMessage[],
  pending: AiPendingTurnActionRecord[],
  steers: AiTurnSteer[] = [],
): AiTurnBlock[] => {
  const blocks = buildBlocksFromMessages(projectAiChoices(messages)).map(publicAiToolBlock).map(withResultView);
  const indexByCallId = new Map(blocks.map((block, index) => [block.kind === "tool" ? block.callId : `_${index}`, index]));

  for (const action of pending) {
    const parentCallId = action.kind === "custom_approval" ? customApprovalParentCallId(action.callId) : undefined;
    const at = indexByCallId.get(action.callId) ?? (parentCallId ? indexByCallId.get(parentCallId) : undefined);
    const existing = at !== undefined ? blocks[at] : undefined;
    if (existing?.kind === "tool") {
      blocks[at!] = {
        ...existing,
        callId: action.callId,
        status: action.kind === "client_tool" ? "awaiting_client" : "awaiting_approval",
        approval:
          action.kind === "client_tool"
            ? undefined
            : {
                requestId: action.approvalId,
                digest: action.digest,
                message: action.message,
                review: action.review,
                allowAlways: action.allowAlways,
                allowChat: action.allowChat ?? action.allowAlways,
                ...(action.rememberToolName === AI_WEBSITE_APPROVAL_TOOL ? { website: action.approvalScope } : {}),
              },
        ...(action.rememberToolName === AI_WEBSITE_APPROVAL_TOOL ? { presentation: undefined, review: undefined } : {}),
        frontendMode: action.frontendMode,
      };
    }
  }

  const known = new Set(blocks.map((block) => block.id));
  for (const steer of steers) {
    if (steer.status === "discarded" || known.has(steerMessageBlockId(steer.id))) continue;
    blocks.push({
      id: steerMessageBlockId(steer.id),
      kind: "steer_message",
      steerId: steer.id,
      text: steer.text,
      status: steer.status === "pending" ? "pending" : "consumed",
    });
  }

  return blocks;
};

type ChatAttemptState = {
  loopMessages: AiStoredMessage[];
  pendingRecords: AiPendingTurnActionRecord[];
  resolvedRecords: AiPendingTurnActionRecord[];
  turnSteers: AiTurnSteer[];
};

const rebuildAttemptBaseline = (state: ChatAttemptState): AiTurnBlock[] => {
  const persisted = rebuildBlocksFromMessages(state.loopMessages, state.pendingRecords, state.turnSteers);
  const unresolvedCallIds = new Set(
    persisted.flatMap((block) => (block.kind === "tool" && block.status === "running" ? [block.callId] : [])),
  );
  const unreflectedResolvedRecords = state.resolvedRecords.filter((action) => {
    if (unresolvedCallIds.has(action.callId)) return true;
    const parentCallId = action.kind === "custom_approval" ? customApprovalParentCallId(action.callId) : undefined;
    return parentCallId ? unresolvedCallIds.has(parentCallId) : false;
  });
  if (unreflectedResolvedRecords.length === 0) return persisted;
  return reconcileResolvedTurnActions(
    rebuildBlocksFromMessages(state.loopMessages, [...state.pendingRecords, ...unreflectedResolvedRecords], state.turnSteers),
    unreflectedResolvedRecords,
  );
};

const loadChatAttemptState = async (conversationId: string, turnId: string): Promise<ChatAttemptState> => {
  const [loopMessages, pendingRecords, resolvedRecords, turnSteers] = await Promise.all([
    aiConversations.listTurnMessages({ conversationId, loopId: turnId }),
    aiConversations.listPendingActionRecords({ conversationId, turnId }),
    aiConversations.listResolvedPendingActions({ conversationId, turnId }),
    aiConversations.listTurnSteers({ conversationId, turnId }),
  ]);
  return { loopMessages, pendingRecords, resolvedRecords, turnSteers };
};

// ---------------------------------------------------------------------------
// Event mapper — Nessi block/tool events to Cloud wire block ops
// ---------------------------------------------------------------------------

type BlockSetOp = { type: "block_set"; block: AiTurnBlock };
type BlockDeltaOp = { type: "block_delta"; blockId: string; blockKind: "text" | "thinking"; delta: string };
type BlockRemoveOp = { type: "block_remove"; blockId: string };
type BlockOp = BlockSetOp | BlockDeltaOp | BlockRemoveOp;

type ToolBlockPatch = Partial<Extract<AiTurnBlock, { kind: "tool" }>> & { name?: string; clearApproval?: boolean };

const customApprovalParentCallId = (callId: string): string | undefined => /^(.*)-approval-\d+$/.exec(callId)?.[1];

const approvalReviewForCallId = (
  reviews: ReadonlyMap<string, CapabilityActionReviewData>,
  callId: string,
): CapabilityActionReviewData | undefined => {
  const direct = reviews.get(callId);
  if (direct) return direct;
  const parentCallId = customApprovalParentCallId(callId);
  return parentCallId ? reviews.get(parentCallId) : undefined;
};

/**
 * Map nessi's canonical block/tool events to Cloud wire ops. nessi owns block
 * structure and whitespace hygiene; the mapper only (a) scopes stream block ids
 * to (attempt, turn) so re-claimed attempts never collide, and (b) maintains
 * tool blocks keyed by callId, enriched with Cloud status/approval metadata.
 */
const createEventMapper = (
  attempt: number,
  seedBlocks: AiTurnBlock[],
  allowRememberedApprovals = true,
  location?: { conversationId: string; turnId: string },
) => {
  const toolBlocks = new Map<string, Extract<AiTurnBlock, { kind: "tool" }>>();
  /** Website receipts by the call that shows them and their index; every later state of that call keeps them. */
  const receiptsByCall = new Map<string, Map<number, { method: string; url: string }>>();
  for (const block of seedBlocks) {
    if (block.kind !== "tool") continue;
    toolBlocks.set(block.callId, block);
    // A pending nested approval shows on its parent call's block; receipts belong to that block.
    const shownCallId = block.id === toolBlockId(block.callId) ? block.callId : (customApprovalParentCallId(block.callId) ?? block.callId);
    if (block.receipts?.length) receiptsByCall.set(shownCallId, new Map(block.receipts.map((receipt, index) => [index, receipt])));
  }
  const receiptsOf = (callId: string) => {
    const receipts = receiptsByCall.get(callId);
    return receipts ? [...receipts].sort(([a], [b]) => a - b).map(([, receipt]) => receipt) : undefined;
  };
  const addReceipts = (callId: string, receipts: AiWebsiteReceipt[]) => {
    const known = receiptsByCall.get(callId) ?? new Map<number, { method: string; url: string }>();
    for (const { index, method, url } of receipts) known.set(index, { method, url });
    receiptsByCall.set(callId, known);
    return receiptsOf(callId) ?? [];
  };
  /** Real frontend mode per tool name — set once the turn's tools are prepared.
   *  Getting this wrong is not cosmetic: the client auto-resolves plain "client"
   *  blocks, so a mislabeled client_interaction tool (survey) would be answered
   *  with a fake result before the user ever sees it. */
  let frontendModes = new Map<string, AiFrontendToolMode>();
  const setFrontendModes = (modes: Map<string, AiFrontendToolMode>) => {
    frontendModes = modes;
  };
  let presentations = new Map<string, AiToolPresentation>();
  const setPresentations = (items: Map<string, AiToolPresentation>) => {
    presentations = items;
  };
  let canonicalNames = new Map<string, string>();
  const setCanonicalNames = (items: Map<string, string>) => {
    canonicalNames = items;
  };
  let streamArgs: PreparedAiTools["streamArgs"] = new Map();
  const setStreamArgs = (items: PreparedAiTools["streamArgs"]) => {
    streamArgs = items;
  };
  let approvalReviews = new Map<string, CapabilityActionReviewData>();
  let capabilityScopes: ReadonlyMap<string, string> = new Map();
  const setApprovalReviews = (items: Map<string, CapabilityActionReviewData>, scopes: ReadonlyMap<string, string> = new Map()) => {
    approvalReviews = items;
    capabilityScopes = scopes;
  };
  let approvalPolicies: PreparedAiTools["approvalPolicies"] = new Map();
  const setApprovalPolicies = (items: PreparedAiTools["approvalPolicies"]) => {
    approvalPolicies = items;
  };
  let approvalTargets: ReadonlyMap<string, AiApprovalTarget> = new Map();
  const setApprovalTargets = (items: ReadonlyMap<string, AiApprovalTarget>) => {
    approvalTargets = items;
  };
  let rejectedCallIds = new Set<string>();
  const setRejectedCallIds = (items: Set<string>) => {
    rejectedCallIds = items;
  };
  let approvedCallIds = new Set<string>();
  const setApprovedCallIds = (items: Set<string>) => {
    approvedCallIds = items;
  };
  /** nessi stream block ids (turn-scoped) that belong to tool_call blocks — their deltas are raw args JSON. */
  const toolStreamIds = new Set<string>();
  /** kind per open Cloud stream block id, for delta create-if-missing. */
  const streamKinds = new Map<string, "text" | "thinking">();
  /** Calls whose tool shows its arguments while the model writes them, by call id, until the call is final. */
  const liveCalls = new Map<string, { reader: ReturnType<typeof createLiveArgsReader>; sentAt: number }>();
  /** Calls of a failed and retried model call; later previews of them are stale. */
  const retiredCalls = new Set<string>();
  /** A step that shows only arguments still being written: no final call exists for it yet. */
  const isPreview = (callId: string) => toolBlocks.get(callId)?.liveArgs !== undefined;
  /** Takes back a step whose call never became final, so the chat shows only calls that exist. */
  const dropPreview = (callId: string): BlockOp[] => {
    liveCalls.delete(callId);
    if (!isPreview(callId)) return [];
    toolBlocks.delete(callId);
    return [{ type: "block_remove", blockId: toolBlockId(callId) }];
  };

  const setTool = (callId: string, patch: ToolBlockPatch, displayCallId = callId): BlockOp => {
    const existing = toolBlocks.get(callId) ?? toolBlocks.get(displayCallId);
    const rawName = patch.name ?? existing?.name ?? "tool";
    const name = canonicalNames.get(rawName) ?? rawName;
    const approval = patch.clearApproval ? undefined : "approval" in patch ? patch.approval : existing?.approval;
    const block: Extract<AiTurnBlock, { kind: "tool" }> = {
      id: toolBlockId(displayCallId),
      kind: "tool",
      callId,
      name,
      args: publicAiToolInput(name, "args" in patch ? patch.args : existing?.args),
      // New arguments end the live view unless they are a live update themselves.
      ...("args" in patch
        ? patch.liveArgs
          ? { liveArgs: patch.liveArgs }
          : {}
        : existing?.liveArgs
          ? { liveArgs: existing.liveArgs }
          : {}),
      status: patch.status ?? existing?.status ?? "running",
      at: patch.at ?? existing?.at,
      result: publicAiToolResult(
        name,
        patch.isError && existing?.result !== undefined ? existing.result : "result" in patch ? patch.result : existing?.result,
      ),
      isError: "isError" in patch ? patch.isError : existing?.isError,
      approval: approval && !allowRememberedApprovals ? { ...approval, allowAlways: false, allowChat: false } : approval,
      review: "review" in patch ? patch.review : existing?.review,
      check: patch.check ?? existing?.check,
      frontendMode: patch.frontendMode ?? existing?.frontendMode,
      presentation:
        "presentation" in patch ? patch.presentation : (existing?.presentation ?? presentations.get(rawName) ?? presentations.get(name)),
      ...(approvedCallIds.has(callId) || approvedCallIds.has(displayCallId) || existing?.approved ? { approved: true } : {}),
      ...(receiptsOf(displayCallId) ? { receipts: receiptsOf(displayCallId) } : {}),
    };
    if (block.status === "completed" && !block.isError) {
      block.view = capabilityResultView(block.result, block.name) ?? undefined;
      if (viewChoice(block.view ?? null)) block.choice = { state: "open" };
      if (block.view && viewForm(block.view.blocks) && block.presentation?.kind === "capability") block.form = { state: "open" };
    }
    toolBlocks.set(callId, block);
    return { type: "block_set", block };
  };

  const compaction = (
    status: "running" | "completed" | "skipped" | "failed",
    result?: Extract<AiTurnBlock, { kind: "compaction" }>["result"],
  ): BlockOp => ({
    type: "block_set",
    block: { id: compactionBlockId, kind: "compaction", status, ...(result ? { result } : {}) },
  });

  const translate = (event: OutboundEvent): BlockOp[] => {
    switch (event.type) {
      case "tool_args_delta": {
        const keys = streamArgs.get(event.name);
        // A call id that already names a final call is never shown as written again.
        if (!keys || retiredCalls.has(event.callId) || (toolBlocks.has(event.callId) && !isPreview(event.callId))) return [];
        let live = liveCalls.get(event.callId);
        if (!live) {
          live = { reader: createLiveArgsReader(keys), sentAt: Number.NEGATIVE_INFINITY };
          liveCalls.set(event.callId, live);
        }
        live.reader.push(event.delta);
        const now = Date.now();
        if (now - live.sentAt < AI_LIVE_ARGS_INTERVAL_MS) return [];
        const view = live.reader.view();
        if (!Object.keys(view.args).length) return [];
        live.sentAt = now;
        return [
          setTool(event.callId, { name: event.name, args: view.args, liveArgs: { omittedLines: view.omittedLines }, status: "running" }),
        ];
      }
      case "block_start": {
        if (event.kind === "tool_call") {
          toolStreamIds.add(`${event.turnIndex}:${event.blockId}`);
          if (!event.callId) return [];
          return [setTool(event.callId, { name: event.name, status: "running" })];
        }
        const id = streamBlockId(attempt, event.turnIndex, event.blockId);
        streamKinds.set(id, event.kind);
        return [{ type: "block_set", block: { id, kind: event.kind, text: "" } }];
      }
      case "block_delta": {
        if (toolStreamIds.has(`${event.turnIndex}:${event.blockId}`)) return []; // raw args JSON — not rendered
        const id = streamBlockId(attempt, event.turnIndex, event.blockId);
        return [{ type: "block_delta", blockId: id, blockKind: streamKinds.get(id) ?? "text", delta: event.delta }];
      }
      case "block_end": {
        if (event.block.type === "tool_call") {
          liveCalls.delete(event.block.id);
          return [setTool(event.block.id, { name: event.block.name, args: event.block.args, status: "running" })];
        }
        // Converge on the final block content (covers any missed delta).
        const id = streamBlockId(attempt, event.turnIndex, event.blockId);
        const text = event.block.type === "text" ? event.block.text : event.block.thinking;
        return [{ type: "block_set", block: { id, kind: event.block.type, text } }];
      }
      case "tool_execution_start":
        if (rejectedCallIds.has(event.callId)) return [];
        return [setTool(event.callId, { name: event.name, args: event.args, status: "running" })];
      case "tool_action_request":
        const displayCallId = event.kind === "custom_approval" ? (customApprovalParentCallId(event.callId) ?? event.callId) : event.callId;
        const target = event.kind === "custom_approval" ? approvalTargets.get(event.callId) : undefined;
        const rawReview =
          target?.toolName === AI_WEBSITE_APPROVAL_TOOL
            ? approvalReviews.get(event.callId)
            : approvalReviewForCallId(approvalReviews, event.callId);
        const review = rawReview && location ? compactCapabilityReview(rawReview, { ...location, callId: displayCallId }) : rawReview;
        const allowAlways = target
          ? target.always
          : capabilityScopes.has(customApprovalParentCallId(event.callId) ?? event.callId) ||
            aiToolAllowsAlways(approvalPolicies.get(event.name));
        return [
          setTool(
            event.callId,
            {
              name: event.name,
              args: event.args,
              status: event.kind === "client_tool" ? "awaiting_client" : "awaiting_approval",
              approval:
                event.kind === "client_tool"
                  ? undefined
                  : {
                      message: event.message,
                      review,
                      allowAlways,
                      allowChat: target !== undefined || allowAlways,
                      ...(target?.toolName === AI_WEBSITE_APPROVAL_TOOL ? { website: target.approvalScope } : {}),
                    },
              frontendMode: event.kind === "client_tool" ? (frontendModes.get(event.name) ?? "client") : undefined,
              // A website question after an app Action belongs to the website, not the earlier target app.
              ...(target?.toolName === AI_WEBSITE_APPROVAL_TOOL ? { presentation: undefined, review: undefined } : {}),
            },
            displayCallId,
          ),
        ];
      case "tool_execution_end":
        return [
          setTool(event.callId, {
            name: event.name,
            status: isQueueInterruptedResult(event.result)
              ? "running"
              : rejectedCallIds.has(event.callId)
                ? "rejected"
                : event.isError
                  ? "failed"
                  : "completed",
            at: new Date().toISOString(),
            result: event.result,
            isError: !isQueueInterruptedResult(event.result) && Boolean(event.isError),
            clearApproval: true,
          }),
        ];
      case "issue": {
        const callId = "callId" in event.issue ? event.issue.callId : undefined;
        if (callId && rejectedCallIds.has(callId)) return [];
        // A call cut off or malformed while it was written never runs; nessi records a malformed one as its own step.
        if (callId && isPreview(callId)) return dropPreview(callId);
        if (callId && toolBlocks.has(callId)) {
          const existing = toolBlocks.get(callId);
          if (existing && existing.status !== "completed" && existing.status !== "failed") {
            return [
              setTool(callId, {
                status: "failed",
                at: new Date().toISOString(),
                result: event.issue.message,
                isError: true,
                clearApproval: true,
              }),
            ];
          }
        }
        return [];
      }
      case "compaction_start":
        return [compaction("running")];
      case "compaction_end":
        return [compaction(event.applied ? "completed" : "failed")];
      default:
        return [];
    }
  };

  const storedMessage = (message: Message, at: string): BlockOp[] =>
    message.role === "tool_result" && isMalformedToolCallId(message.callId)
      ? [
          setTool(message.callId, {
            name: canonicalToolName(message.name),
            args: {},
            status: "failed",
            at,
            result: message.result,
            isError: true,
            clearApproval: true,
          }),
        ]
      : [];

  return {
    translate: (event: OutboundEvent) => translate(event),
    /**
     * Takes back the steps a failed model call was writing, as its retry leaves no trace. A preview of theirs that the
     * loop still delivers afterwards shows nothing; their final calls show as usual.
     */
    retirePreviews: (callIds: readonly string[]) =>
      callIds.flatMap((callId) => {
        retiredCalls.add(callId);
        return dropPreview(callId);
      }),
    setTool,
    storedMessage,
    compaction,
    setFrontendModes,
    setPresentations,
    setCanonicalNames,
    setStreamArgs,
    setApprovalPolicies,
    setApprovalReviews,
    setApprovalTargets,
    setRejectedCallIds,
    setApprovedCallIds,
    addReceipts,
  };
};

// ---------------------------------------------------------------------------
// Run-config materialization
// ---------------------------------------------------------------------------

type MaterializedChatConfig = {
  actor?: RequestActor;
  systemPrompt?: string;
  tools: AiRuntimeTool[];
  toolApprovalContext?: AiToolApprovalContext;
  modelPolicy: AiChatTurnRunConfig["modelPolicy"];
  model?: AiModelRequest;
};

const materializeChatConfig = async (config: AiChatTurnRunConfig, signal: AbortSignal, turnId: string): Promise<MaterializedChatConfig> => {
  const source = config.toolSource ?? { kind: "none" };
  return {
    actor: config.actor,
    systemPrompt: config.systemPrompt,
    tools:
      source.kind === "default"
        ? [
            ...(await createConfiguredDefaultCloudAiTools({
              accessSubject: aiChatAccessSubject(config.actor),
              allowedDataBoundaries: config.modelPolicy?.allowedDataBoundaries,
            })),
            ...createAiTurnCodeAndClientTools(config),
          ]
        : [],
    toolApprovalContext: config.toolApprovalContext,
    modelPolicy: config.modelPolicy,
    model: config.model,
  };
};

// ---------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------

type AttemptOutcome =
  | { kind: "finished"; status: "completed" | "failed" | "aborted"; failure: AiTurnFailureInfo | null; timing?: LoopAggregate["timing"] }
  | { kind: "suspended" };

/** The worker ends before its answer does. The stored results stay, and the person decides whether it starts again. */
const workerStopped = (): AiTurnFailureInfo => ({ error: { code: "interrupted" }, detail: "The worker stopped before the turn ended." });

const guardToolStart = (
  tool: Extract<Tool, { kind: "server" }>,
  input: {
    conversationId: string;
    turnId: string;
    toolName: string;
    signal: AbortSignal;
    interruption: AiTurnInterruption;
    /** Throws when the answer may not go on. Then the tool does not run, and no card of it opens. */
    assertMayGoOn: () => Promise<void>;
  },
): Extract<Tool, { kind: "server" }> => {
  const { conversationId, turnId } = input;
  return {
    ...tool,
    execute: async (args, context) => {
      const signal = AbortSignal.any([input.signal, context.signal]);
      const callId = context.callId ?? tool.def.name;
      await input.interruption.waitForDecision(signal);
      signal.throwIfAborted();
      input.interruption.assertCanStart();
      await input.assertMayGoOn();
      signal.throwIfAborted();
      let started = await aiToolAudit.noteToolStarted({
        conversationId,
        turnId,
        callId,
        toolName: input.toolName,
      });
      signal.throwIfAborted();
      while (!started) {
        input.interruption.request();
        await input.interruption.waitForDecision(signal);
        signal.throwIfAborted();
        input.interruption.assertCanStart();
        started = await aiToolAudit.noteToolStarted({
          conversationId,
          turnId,
          callId,
          toolName: input.toolName,
        });
        signal.throwIfAborted();
      }
      // The audit may return before local withdrawal catches up with the database.
      await input.interruption.waitForDecision(signal);
      signal.throwIfAborted();
      input.interruption.begin(callId);
      return tool.execute(args, context);
    },
  };
};

export class AiTurnExecutor {
  constructor(private readonly config: ExecutorConfig) {}

  async run(input: { conversationId: string; turnId: string; claim: AiTurnClaim; signal: AbortSignal }): Promise<void> {
    const { conversationId, turnId, claim, signal } = input;
    const maySkipCards = await chatMaySkipCards(conversationId);
    const pipeline = new StreamPipeline({
      conversationId,
      turnId,
      attempt: claim.turn.attempt,
      startSeq: claim.liveSeq,
      leaseOwner: this.config.leaseOwner,
      seedBlocks: claim.liveBlocks ?? [],
      maySkipCards,
      allowRememberedApprovals: maySkipCards && aiTurnAllowsRememberedApprovals(claim.runConfig),
    });
    const runConfig = claim.runConfig;
    if (!runConfig) {
      pipeline.seedBaseline(claim.liveBlocks ?? []);
      await pipeline.emitTurnStarted(claim.turn.modelId ?? "");
      await pipeline.emitBaseline();
      await this.finalize(
        conversationId,
        turnId,
        pipeline,
        "failed",
        { error: { code: "failed" }, detail: "AI turn is missing its run configuration." },
        null,
      );
      return;
    }

    if (runConfig.kind === "compact") {
      pipeline.seedBaseline(claim.liveBlocks ?? []);
      await pipeline.emitTurnStarted(claim.turn.modelId ?? "");
      await pipeline.emitBaseline();
      await this.runCompaction(conversationId, turnId, pipeline, runConfig, signal);
      return;
    }

    let attemptState: ChatAttemptState;
    try {
      attemptState = await loadChatAttemptState(conversationId, turnId);
    } catch (error) {
      pipeline.seedBaseline(claim.liveBlocks ?? []);
      await pipeline.emitTurnStarted(claim.turn.modelId ?? "");
      await pipeline.emitBaseline();
      await this.finalize(
        conversationId,
        turnId,
        pipeline,
        "failed",
        aiTurnFailureFromThrown(error, "AI turn state could not be loaded."),
        "chat",
        claim.runConfig?.kind === "chat" ? claim.runConfig.locale : undefined,
      );
      return;
    }
    pipeline.seedBaseline(rebuildAttemptBaseline(attemptState));
    await pipeline.emitTurnStarted(claim.turn.modelId ?? "");
    await pipeline.emitBaseline();
    await this.runChat(conversationId, turnId, claim, runConfig, pipeline, signal, false, attemptState);
  }

  /**
   * Ends the turn. A failure stores its reason twice: as a code on the turn's last message, which the chat words in
   * the reader's language, and as text in the turn's language for readers without the chat view. The diagnostic cause,
   * with provider and loop issues reduced to fixed text, goes only to the log. A failed compaction left the chat as it was, so its text names
   * only the reason.
   */
  private async finalize(
    conversationId: string,
    turnId: string,
    pipeline: StreamPipeline,
    status: "completed" | "failed" | "aborted",
    failure: AiTurnFailureInfo | null,
    kind: AiTurnRunConfig["kind"] | null,
    locale?: string,
  ) {
    const failed = status === "failed" ? (failure ?? { error: { code: "failed" as const }, detail: "AI turn failed" }) : null;
    let error: string | null = null;
    if (failed) {
      log.error("AI turn failed", { conversationId, turnId, code: failed.error.code, error: failed.detail });
      error = failed.message ?? null;
      if (!error) {
        const textLocale = normalizeLocale(locale ?? (await coreSettings.get<string>("app.locale")));
        error = kind === "compact" ? aiChatMessages(textLocale).turnErrorReason(failed.error) : aiTurnErrorText(failed.error, textLocale);
      }
    }
    const finalized = await aiConversations.completeTurn({
      conversationId,
      turnId,
      status,
      error,
      turnError: failed?.error ?? null,
      leaseOwner: this.config.leaseOwner,
    });
    if (finalized === "interrupted") {
      status = "aborted";
      error = null;
    }
    if (finalized === "completed" || finalized === "interrupted") await pipeline.emitTurnFinished(status, error);
    await pipeline.flush().catch(() => undefined);
    if ((finalized === "completed" || finalized === "interrupted") && this.config.onTurnFinalized) {
      await this.config.onTurnFinalized({ conversationId, turnId, status, kind }).catch((hookError) => {
        log.warn("AI turn finalized hook failed", {
          conversationId,
          turnId,
          status,
          error: hookError,
        });
      });
    }
    return finalized;
  }

  private async runChat(
    conversationId: string,
    turnId: string,
    claim: AiTurnClaim,
    config: AiChatTurnRunConfig,
    pipeline: StreamPipeline,
    signal: AbortSignal,
    skipResolvedActions = false,
    attemptState?: ChatAttemptState,
  ): Promise<void> {
    const startedAt = Date.now();
    const abortController = new AbortController();
    const interruption = new AiTurnInterruption(() => abortController.abort());
    const onSignal = () => abortController.abort();
    if (signal.aborted) abortController.abort();
    else signal.addEventListener("abort", onSignal, { once: true });

    let material: MaterializedChatConfig;
    let validated: ValidatedTurn;
    let chatId = config.chatId ?? "";
    let allowedTools: string[] | null = null;
    let sourceToolNames: string[] = [];
    try {
      assertInteractiveChatTurn(config);
      // A message can have waited long before its answer starts, so its person and their key may have changed since. Asked
      // before the chat: whoever is locked has lost every chat too, and this reason is the more exact one.
      const stored = config.actor;
      const sender = aiActorUser(stored);
      const actor =
        stored && sender && claim.turn.attempt === 1 && !skipResolvedActions
          ? await currentAiSender(stored, sender.id).catch((error: unknown) => {
              // For an alarm the host asks the same when it admits it below, and keeps the alarm for its owner.
              if (config.wakeup && error instanceof AiSenderRefused) return stored;
              throw error;
            })
          : withStoredLimit(stored);
      config = { ...config, actor };
      const [nextMaterial, conversation] = await Promise.all([
        materializeChatConfig(config, abortController.signal, turnId),
        aiConversations.getConversationUnchecked({ conversationId }),
        // The host asks for an alarm when it admits it below, and keeps the alarm for its owner if they may not use the chat.
        config.wakeup ? undefined : assertRunHasChat(conversationId, config),
      ]);
      if (!conversation) throw new AiTurnFailure("not_allowed", "The chat of this turn is gone.");
      material = nextMaterial;
      if ((config.toolSource?.kind === "default" || config.codeReview) && this.config.tools?.length) {
        material.tools = [...new Map([...material.tools, ...this.config.tools].map((tool) => [tool.def.name, tool])).values()];
      }
      material.tools = material.tools.filter((tool) => aiCodeReviewToolAllowed(config, tool.def.name));
      allowedTools = conversation.allowedTools ?? null;
      const allowed = allowedTools === null ? null : new Set(allowedTools);
      sourceToolNames = material.tools.map((tool) => tool.def.name);
      if (allowed) material.tools = material.tools.filter((tool) => allowed.has(tool.def.name));
      chatId ||= conversation.shortId;
      validated = await (this.config.validateTurn ?? validateAiTurnRequest)({
        input: config.input,
        hasImageAttachments: config.files?.attached.some((file) => isAiImageMediaType(file.mediaType)),
        canInspectAttachedImages:
          material.tools.some((tool) => tool.def.name === "view_image") &&
          (await isAiVisionModelConfigured(material.modelPolicy?.allowedDataBoundaries)),
        modelPolicy: material.modelPolicy,
        model: claim.turn.modelId ? { id: claim.turn.modelId } : material.model,
      });
      // Every turn runs only with a model its access subject may use, however it was started.
      await aiModelAccess.assertAllowed(validated.resolved.profile.modelId, config.accessSubject ?? accessSubjectForActor(material.actor));
      if ((config.codeOrigin || config.wakeup) && !this.config.beforeChatTurn)
        throw new AiTurnFailure("not_allowed", "Code chat admission is unavailable.");
      const admission = await this.config.beforeChatTurn?.({
        turnId,
        conversationId,
        leaseOwner: this.config.leaseOwner,
        runConfig: config,
        profile: validated.resolved.profile,
        signal: abortController.signal,
      });
      if (admission?.systemPrompt) material.systemPrompt = [material.systemPrompt, admission.systemPrompt].filter(Boolean).join("\n\n");
      if (!config.codeOrigin && !config.wakeup && isAutomaticAiChatTurn(config))
        await installAiTurnInferenceAllocation({ turnId, conversationId, leaseOwner: this.config.leaseOwner });
    } catch (error) {
      signal.removeEventListener("abort", onSignal);
      await this.finalize(
        conversationId,
        turnId,
        pipeline,
        "failed",
        signal.aborted ? workerStopped() : aiTurnFailureFromThrown(error, "AI turn failed"),
        "chat",
        config.locale,
      );
      return;
    }
    const { settings, resolved } = validated;
    if (config.modelResolved?.id === resolved.profile.id) resolved.model = config.modelResolved;
    await trace.record({
      event: "model.resolved",
      attributes: { ...resolved.model, resolvedClass: resolved.model.class, turnId, conversationId },
    });

    const defaultToolSource = config.toolSource?.kind === "default" ? config.toolSource : null;
    const toolActor =
      defaultToolSource && resolved.profile.capabilities.includes("tools") && material.actor?.kind === "user" ? material.actor : null;
    const toolDiscoveryEnabled = toolActor !== null;
    const appToolsEnabled = toolActor !== null && defaultToolSource?.appTools === true;
    let toolAuthority: Awaited<ReturnType<typeof resolveAiCapabilityActor>> | null = null;
    try {
      // Also for a model without tools: a person who is gone or may not open the chat any more gets no answer.
      const authority =
        material.actor?.kind === "user"
          ? await resolveAiCapabilityActor({ conversationId, persistedActor: material.actor, store: aiConversations })
          : null;
      if (toolActor) toolAuthority = authority;
    } catch (error) {
      signal.removeEventListener("abort", onSignal);
      await this.finalize(
        conversationId,
        turnId,
        pipeline,
        "failed",
        {
          error: { code: "not_allowed" },
          detail: error instanceof Error ? error : "Cloud capability actor resolution failed",
        },
        "chat",
        config.locale,
      );
      return;
    }
    if (toolAuthority) material.actor = toolAuthority.actor;
    if (aiActorUser(material.actor)?.profile === "guest")
      material.tools = material.tools.filter((tool) => !CLOUD_AI_CODE_AUTHORING_TOOL_NAMES.has(tool.def.name));
    // Skills need current authority even when application operations are disabled.
    // Keep the appTools switch responsible for exposing and executing those operations.
    const capabilityAuthority = appToolsEnabled ? toolAuthority : null;

    // Personalization applies to user-backed personal conversations.
    const user = aiActorUser(material.actor);
    let prefs: AiUserPrefs | null = null;
    if (user && config.toolSource?.kind === "default") {
      prefs = await aiUserPrefs.get(user.id);
    }
    const query = memoryQueryFromInput(config.input);
    // The chat says whose memories count, not the account that acts. A team agent has none, and no tool for them.
    const remembers = config.toolSource?.kind === "default" ? await chatMemoryOwner(conversationId) : null;
    const memoryPrefs = remembers && (remembers.userId === user?.id ? prefs : await aiUserPrefs.get(remembers.userId));
    const memoryActive = Boolean(memoryPrefs?.memoryEnabled);
    const memory = memoryActive && remembers ? await aiMemories.selectHot(remembers, query) : null;
    const timeZone = String((await coreSettings.get<string>("app.timezone")) || "").trim() || "UTC";
    const promptLocale = normalizeLocale(config.locale ?? (await coreSettings.get<string>("app.locale")));
    // Skills are an Assistant/default-tool capability. Custom and structured
    // executions must not gain an implicit database dependency or extra tools.
    const skillSubject =
      defaultToolSource && resolved.profile.capabilities.includes("tools") ? resourceContextForActor(material.actor) : null;
    const availableSkills = skillSubject
      ? (await aiSkills.list(skillSubject, { authority: toolAuthority })).filter((skill) => skill.enabled)
      : [];
    const localClient = config.client;
    const localContext = localClient ? config.localContext : undefined;
    const localSkills = (localContext?.skills ?? []).map((skill) => ({
      name: skill.name,
      description: skill.description,
      manualOnly: skill.manualOnly,
      source: "local" as const,
    }));
    const skillCatalog = selectAiSkillCatalog(
      mergeAiSkillCatalog(
        availableSkills.map(({ name, description, manualOnly }) => ({ name, description, manualOnly })),
        localSkills,
      ),
      resolved.provider.contextWindow ?? 0,
      query,
    );
    const skillFiles = skillSubject
      ? {
          list: () => aiSkills.listTurnFiles(turnId, skillSubject, toolAuthority),
          read: (path: string) => aiSkills.readTurnFile(turnId, path, skillSubject, toolAuthority),
        }
      : undefined;
    const runtimeTools = [
      ...material.tools,
      ...(memoryActive ? [createCloudAiMemoryTool(query)] : []),
      ...(skillSubject && availableSkills.length ? [createCloudAiLoadSkillTool(skillSubject, toolAuthority)] : []),
      ...(skillCatalog.omitted > 0 ? [createCloudAiSearchSkillsTool(skillSubject, localSkills, toolAuthority)] : []),
      ...createAiWakeupTools(config, chatId, turnId, allowedTools),
    ];
    const toolsSupported = resolved.profile.capabilities.includes("tools");
    const allowed = allowedTools === null ? null : new Set(allowedTools);
    const activeTools = toolsSupported ? runtimeTools.filter((tool) => !allowed || allowed.has(tool.def.name)) : [];
    let audioUnavailableInstruction: string | undefined;
    if (
      defaultToolSource &&
      toolsSupported &&
      [...(config.files?.attached ?? []), ...(config.files?.available ?? [])].some((file) => file.mediaType.startsWith("audio/")) &&
      !sourceToolNames.includes("transcribe_audio")
    ) {
      try {
        await resolveAssistantAudioModel(aiChatAccessSubject(config.actor), material.modelPolicy?.allowedDataBoundaries);
      } catch (error) {
        const reason = error instanceof AiTranscriptionError ? error.message : "Audio transcription is not available right now.";
        audioUnavailableInstruction = `Audio files in this conversation cannot be transcribed: ${reason} Tell the user this reason when they ask about audio content.`;
      }
    }
    const offeredToolNames = new Set(activeTools.map((tool) => tool.def.name));
    // Built-ins that exist but this turn does not offer: client tools without their client, tools a
    // task cannot use, and tools outside the conversation's fixed scope. load_tools explains each one.
    const unofferedTools = [
      ...new Set([
        ...sourceToolNames,
        ...runtimeTools.map((tool) => tool.def.name),
        ...CODE_RUNTIME_TOOL_NAMES,
        "local_bash",
        ...AI_LOCAL_TOOL_NAMES,
      ]),
    ].filter((name) => !offeredToolNames.has(name));
    const memoryToolEnabled = activeTools.some((tool) => tool.def.name === "memory");

    const approvalTargets = new Map<string, AiApprovalTarget>();
    const linkedApprovals = new Map<string, string>();
    const freshApprovalRequired = new Set<string>();
    const capabilityActionReviews = new Map<string, CapabilityActionReviewData>();
    const capabilityOperations = new Map<string, AiCapabilityCatalogEntry>();
    const storedReviews = new Map<string, AiStoredActionReview>();
    const dynamicToolRuntimeContext = {
      authority: toolAuthority ?? undefined,
      effectiveArguments: (callId: string, name: string, args: unknown) =>
        editedDraftArguments({ conversationId, turnId, callId, name, args }),
      turnId,
      reportToolProgress: (callId: string, message: string) => pipeline.reportToolProgress(callId, message),
      reportToolResult: (callId: string, result: unknown) => pipeline.reportToolResult(callId, result),
      maxToolResultChars: resolveAiToolResultMaxChars({
        contextWindow: resolved.provider.contextWindow,
        configuredMaxChars: settings.maxToolResultChars,
      }),
      reportWebsiteReceipts: (callId: string, receipts: AiWebsiteReceipt[]) => pipeline.reportWebsiteReceipts(callId, receipts),
      localToolsEnabled: activeTools.some((tool) => tool.def.name === "local_upload"),
      attachedFilePaths: new Set(config.files?.attached.map((file) => file.path) ?? []),
      allowedDataBoundaries: material.modelPolicy?.allowedDataBoundaries,
      skillFiles,
      selectedModel: resolved,
      locale: promptLocale,
      timeZone,
      linkApproval: (approvalCallId: string, approvalId: string) => {
        linkedApprovals.set(approvalCallId, approvalId);
      },
      consumeApproval: async (approvalCallId: string, input: unknown): Promise<AiApprovalUse> => {
        const pending = await aiConversations.getPendingTurnAction({ conversationId, turnId, callId: approvalCallId });
        if (!pending?.approvalId) return "approved";
        const result = await approvals.consume(pending.approvalId, {
          input: capabilityApprovalArgs(capabilityOperations.get(pending.name), input, pending.args),
          review: approvalReviewForCallId(capabilityActionReviews, approvalCallId) ?? null,
          requester: { kind: "assistant_turn", ref: `${turnId}/${approvalCallId}` },
        });
        if (result.ok) return "approved";
        if (result.code === "ALREADY_CONSUMED") {
          // A later question of the same call proves this run resumes after it, not after a crash during the effect.
          const [open, resolved] = await Promise.all([
            aiConversations.listPendingActionRecords({ conversationId, turnId }),
            aiConversations.listResolvedPendingActions({ conversationId, turnId }),
          ]);
          return aiApprovalAskedLater(
            approvalCallId,
            [...open, ...resolved].map((action) => action.callId),
          )
            ? "approved"
            : "used";
        }
        freshApprovalRequired.add(customApprovalParentCallId(approvalCallId) ?? approvalCallId);
        return "changed";
      },
      describeApproval: (approvalCallId: string, target: AiApprovalTarget) => approvalTargets.set(approvalCallId, target),
      describeReview: async (approvalCallId: string, review: CapabilityActionReviewData) => {
        capabilityActionReviews.set(approvalCallId, review);
        const callId = customApprovalParentCallId(approvalCallId) ?? approvalCallId;
        const stored = await recordAiToolReview({ conversationId, turnId, callId, review: storedActionReview(review) });
        storedReviews.set(callId, stored);
        await pipeline.setToolReview(callId, stored);
      },
    };
    const prepared = prepareAiTools({
      tools: activeTools,
      ...dynamicToolRuntimeContext,
      actor: material.actor,
      conversationId,
    });
    const rememberableCapabilityApprovals = new Map<string, string>();
    pipeline.setApprovalTargets(approvalTargets);
    pipeline.setFrontendModes(prepared.frontendModes);
    pipeline.setCanonicalNames(prepared.canonicalNames);
    pipeline.setStreamArgs(prepared.streamArgs);
    pipeline.setApprovalPolicies(prepared.approvalPolicies);
    const toolPresentations = new Map<string, AiToolPresentation>();
    const rejectedToolCallIds = new Set<string>();
    const unavailablePlaceToolNames = new Set<string>();
    const approvedToolCallIds = new Set<string>();
    pipeline.setPresentations(toolPresentations);
    pipeline.setApprovalReviews(capabilityActionReviews, rememberableCapabilityApprovals);
    let turnInput = config.input;
    try {
      if (resolved.profile.capabilities.includes("vision") && config.files?.attached.some((file) => isAiImageMediaType(file.mediaType))) {
        const parts = typeof turnInput === "string" ? [{ type: "text" as const, text: turnInput }] : [...turnInput];
        for (const file of config.files.attached) {
          if (!isAiImageMediaType(file.mediaType)) continue;
          const stored = await aiFileStore.readTurnFile({ turnId, path: file.path });
          if (!stored) throw new Error(`Attached conversation image is no longer available: ${file.path}`);
          parts.push({ type: "file", mediaType: stored.mediaType, data: Buffer.from(stored.bytes).toString("base64") });
        }
        turnInput = parts;
      }
    } catch (error) {
      signal.removeEventListener("abort", onSignal);
      await this.finalize(
        conversationId,
        turnId,
        pipeline,
        "failed",
        aiTurnFailureFromThrown(error, "Image preparation failed"),
        "chat",
        promptLocale,
      );
      return;
    }
    let authoringBudget: ReturnType<typeof createCodeAuthoringTurnBudget> | undefined;
    const store = aiConversations.createSessionStore({
      codeAuthoringStop: () => authoringBudget?.stopped() ?? null,
      automationTurnStop: () => authoringBudget?.automationStopped() ?? null,
      onMessage: async (message) => {
        if (message.message.role === "assistant") await pipeline.timing.finishGeneration();
        await pipeline.emitMessage(message);
      },
      conversationId,
      modelId: resolved.profile.id,
      turnId,
      leaseOwner: this.config.leaseOwner,
      turnInput,
      toolPresentations,
      rejectedToolCallIds,
      approvedToolCallIds,
    });

    const { loopMessages, pendingRecords, resolvedRecords, turnSteers } =
      attemptState ?? (await loadChatAttemptState(conversationId, turnId));
    const personalChat =
      config.assistantChat &&
      config.signedInSession &&
      !config.sourceRestricted &&
      config.turnTrigger?.kind === "person" &&
      config.turnTrigger.id === toolActor?.user.id &&
      !config.codeOrigin &&
      !config.codeReview &&
      !config.wakeup &&
      !toolActor?.delegation &&
      pipeline.maySkipCards;
    // A resumed question still belongs to the person, even when a newer review would no longer ask.
    const previousApprovalCalls = new Set(
      [...pendingRecords, ...resolvedRecords]
        .filter((record) => record.kind === "custom_approval")
        .map((record) => customApprovalParentCallId(record.callId) ?? record.callId),
    );
    const onCapabilityReview = async (
      callId: string,
      review: CapabilityActionReviewData,
      approval: "none" | "rememberable" | undefined,
      entry: AiCapabilityCatalogEntry,
    ) => {
      capabilityActionReviews.set(callId, review);
      const scope = capabilityReviewRememberScope(review, approval);
      if (scope) rememberableCapabilityApprovals.set(callId, scope);
      else rememberableCapabilityApprovals.delete(callId);
      const policy = capabilityActionPolicy(entry.app.manifest, entry.operation.localId);
      const stored = await recordAiToolReview({
        conversationId,
        turnId,
        callId,
        review: storedActionReview(review, policy),
      });
      storedReviews.set(callId, stored);
      await pipeline.setToolReview(callId, stored);
      if (
        personalChat &&
        !previousApprovalCalls.has(callId) &&
        // A form that sent values it did not show asks about them, as in search and on the dashboard.
        !(config.formCall?.callId === callId && config.formCall.fixedInput) &&
        scope &&
        policy &&
        "silent" in policy &&
        policy.chat === "automatic" &&
        "sentence" in review
      ) {
        // Text can join while the turn runs and restrict it, so the stored turn decides, not the copy this attempt holds.
        const current = await aiConversations.getTurnRunConfig({ conversationId, turnId });
        if (current && current.kind !== "compact" && !current.sourceRestricted) return "automatic" as const;
      }
    };
    for (const action of resolvedRecords) {
      if (action.resolvedEvent?.type !== "approval_response") continue;
      // A decision on a custom approval belongs to the call that asked for it.
      const callId = action.kind === "custom_approval" ? (customApprovalParentCallId(action.callId) ?? action.callId) : action.callId;
      (action.resolvedEvent.approved ? approvedToolCallIds : rejectedToolCallIds).add(callId);
    }
    pipeline.setRejectedCallIds(rejectedToolCallIds);
    pipeline.setApprovedCallIds(approvedToolCallIds);
    const assistantMessages = loopMessages.filter((message) => message.message.role !== "user");
    const isFresh = assistantMessages.length === 0 && resolvedRecords.length === 0 && !skipResolvedActions;

    // Rebuild the whole active-turn view so a re-run/continuation reconstructs it.
    if (!attemptState) {
      pipeline.seedBaseline(rebuildAttemptBaseline({ loopMessages, pendingRecords, resolvedRecords, turnSteers }));
      await pipeline.emitTurnStarted(resolved.profile.id);
      await pipeline.emitBaseline();
      // The input was committed before execution; publish it too so other tabs update its source block.
      const choiceMessage = loopMessages.find((stored) => stored.message.role === "user" && (stored.meta?.choice || stored.meta?.form));
      if (choiceMessage) await pipeline.emitMessage(choiceMessage);
    }

    const appliedSteers: AiTurnSteer[] = [];

    if (config.choiceCall) {
      await aiConversations.loadTools({
        conversationId,
        names: [config.choiceCall.query],
        maxLoadedTools: resolved.profile.maxLoadedTools,
      });
    }
    if (config.formCall) {
      await aiConversations.loadTools({ conversationId, names: [config.formCall.name], maxLoadedTools: resolved.profile.maxLoadedTools });
    }
    const choiceOrigin = createChoiceCapabilityOrigin(
      config.choiceCall,
      loopMessages.some((stored) => stored.message.role === "tool_result" && stored.message.callId === config.choiceCall?.callId),
    );
    const formConsent = createFormCapabilityConsent(
      config.formCall,
      loopMessages.some((stored) => stored.message.role === "tool_result" && stored.message.callId === config.formCall?.callId) ||
        [...pendingRecords, ...resolvedRecords].some(
          (record) => (customApprovalParentCallId(record.callId) ?? record.callId) === config.formCall?.callId,
        ),
    );
    let discoveryHint = "";
    const tools = toolActor
      ? createAiToolResolver({
          conversationId,
          actor: toolAuthority?.actor ?? toolActor,
          authority: toolAuthority,
          staticTools: activeTools,
          ...(capabilityAuthority &&
          config.assistantChat &&
          config.signedInSession &&
          !config.sourceRestricted &&
          !config.client &&
          config.currentView
            ? { currentView: config.currentView }
            : {}),
          ...(activeTools.some((tool) => tool.def.name === "load_skill") ? { skillNames: availableSkills.map((skill) => skill.name) } : {}),
          allowedTools,
          unofferedTools,
          runtimeContext: dynamicToolRuntimeContext,
          store: aiConversations,
          ...(capabilityAuthority ? { listRegistry: listCapabilities } : {}),
          onCapabilityRegistryError: (error) =>
            log.warn("AI Capability registry unavailable; continuing without app capabilities", {
              error,
            }),
          locale: promptLocale,
          maxLoadedTools: resolved.profile.maxLoadedTools,
          ...(capabilityAuthority
            ? {
                review: (entry, args, context) => {
                  capabilityOperations.set(entry.name, entry);
                  return reviewAiCapability({
                    conversationId,
                    // The review is part of this turn: the target checks the same turn authority as the run.
                    turnId,
                    authority: capabilityAuthority!,

                    locale: promptLocale,
                    entry,
                    args,
                    context,
                  });
                },
              }
            : {}),
          onReview: onCapabilityReview,
          formConsent,
          everyActionAsks: !pipeline.maySkipCards,
          place: capabilityAuthority
            ? () =>
                resolveAiPlaceTools({
                  conversationId,
                  actor: toolAuthority?.actor ?? toolActor,
                  locale: promptLocale,
                  signal: abortController.signal,
                })
            : undefined,
          onRejected: (callId) => rejectedToolCallIds.add(callId),
          onUnavailablePlaceTools: (snapshot) => {
            unavailablePlaceToolNames.clear();
            for (const name of snapshot.unavailable) unavailablePlaceToolNames.add(name);
            rejectUnavailablePlaceCalls(loopMessages, snapshot, rejectedToolCallIds);
          },
          ...(capabilityAuthority
            ? {
                execute: async (entry, args, context, actionApproval) => {
                  try {
                    // Retired routine mandates never regain authority, including on resumed dispatch.
                    assertInteractiveChatTurn(config);
                    interruption.assertCanStart();
                    const result = await executeAiCapability({
                      conversationId,
                      turnId,
                      origin: choiceOrigin(entry, context.callId),
                      authority: capabilityAuthority!,
                      actionApproval,
                      locale: promptLocale,
                      entry,
                      args,
                      context,
                    }).catch(async (error: unknown) => {
                      const review = context.callId ? storedReviews.get(context.callId) : undefined;
                      if (entry.kind !== "action" || !(error instanceof AiCapabilityExecutionError)) throw error;
                      // Only an answer from the app about the request itself (a 4xx) proves that nothing happened. A 5xx,
                      // a timeout, or a cancellation leaves the outcome open only once Cloud sent the request to the app;
                      // before that, nothing ran and the error stays as it is. The idempotency codes speak of an earlier
                      // attempt with the same key, so they leave it open even when this one sent nothing.
                      const uncertain =
                        ["ACTION_OUTCOME_UNKNOWN", "IDEMPOTENCY_UNCERTAIN", "IDEMPOTENCY_IN_PROGRESS"].includes(error.code) ||
                        (error.dispatched && (error.status >= 500 || error.status === 499));
                      if (!uncertain) throw error;
                      const unknown =
                        error.code === "ACTION_OUTCOME_UNKNOWN"
                          ? error
                          : new AiCapabilityExecutionError(
                              "ACTION_OUTCOME_UNKNOWN",
                              error.status,
                              `The outcome is unknown after ${error.code}; do not retry automatically.`,
                              error.dispatched,
                            );
                      if (!review || !("sentence" in review) || !review.check || !context.callId) throw unknown;
                      let check: AiActionCheck;
                      try {
                        // Durable first: the claim stores `checking` before the Query runs. If this worker stops, the
                        // claim goes stale and the person can check again; while it holds, no re-check runs beside it.
                        const target = { conversationId, turnId, callId: context.callId };
                        const claimedAt = new Date().toISOString();
                        const claimed = await claimAiToolCheck({
                          ...target,
                          at: claimedAt,
                          staleBefore: new Date(Date.now() - AI_TOOL_CHECK_STALE_MS).toISOString(),
                          first: true,
                        });
                        if (!claimed) {
                          // A person's check holds or settled the call already; its stored result is the outcome.
                          const stored = await readAiToolCheck(target);
                          const known = stored && stored.state !== "checking" ? stored : { state: "pending" as const };
                          check = known;
                        } else {
                          await pipeline.setToolCheck(context.callId, { state: "checking" });
                          const answered = await checkAiCapability({
                            conversationId,
                            turnId,
                            authority: capabilityAuthority!,

                            // The receipt joins the review's sentence, so it is asked for in the review's language.
                            locale: review.locale,
                            entry,
                            check: review.check,
                            catalog: buildAiCapabilityCatalog([entry.app], promptLocale),
                            context,
                          });
                          // A claim that went stale and was taken over loses to the newer check's stored result.
                          check = (await settleAiToolCheck({ ...target, claimedAt, check: answered }))
                            ? answered
                            : ((await readAiToolCheck(target)) ?? answered);
                        }
                        await pipeline.setToolCheck(context.callId, check);
                      } catch (recoveryError) {
                        log.warn("AI Action outcome recovery failed", {
                          code: "action_outcome_recovery_failed",
                          turnId,
                          callId: context.callId,
                          error: recoveryError,
                        });
                        throw unknown;
                      }
                      return aiCapabilityCheckResult(check);
                    });
                    const resources = collectConversationResourceObservations(args, result);
                    if (resources.length) {
                      // Bookkeeping after a call that ran never turns its outcome into a failure: the effect happened.
                      await Promise.all([
                        indexConversationResources({ conversationId, turnId, callId: context.callId, resources }),
                        recordMemoryWorkflowEvidence({
                          conversationId,
                          turnId,
                          capabilityId: entry.name,
                          resources,
                        }),
                      ]).catch((error: unknown) =>
                        log.warn("AI capability bookkeeping failed after the call ran", {
                          code: "capability_bookkeeping_failed",
                          turnId,
                          callId: context.callId,
                          error,
                        }),
                      );
                    }
                    return result;
                  } catch (error) {
                    const resources = collectConversationResourceObservations(args);
                    if (resources.length) {
                      await indexConversationResources({ conversationId, turnId, callId: context.callId, resources });
                    }
                    throw error;
                  }
                },
              }
            : {}),
          onPrepared: ({ prepared: snapshot, presentations, rememberableApprovals, discoveryHint: hint }) => {
            discoveryHint = hint;
            prepared.canonicalNames.clear();
            prepared.approvalPolicies.clear();
            prepared.frontendModes.clear();
            prepared.streamArgs.clear();
            rememberableCapabilityApprovals.clear();
            toolPresentations.clear();
            for (const [name, canonicalName] of snapshot.canonicalNames) prepared.canonicalNames.set(name, canonicalName);
            for (const [name, policy] of snapshot.approvalPolicies) prepared.approvalPolicies.set(name, policy);
            for (const [name, mode] of snapshot.frontendModes) prepared.frontendModes.set(name, mode);
            for (const [name, keys] of snapshot.streamArgs) prepared.streamArgs.set(name, keys);
            for (const [name, scope] of rememberableApprovals) rememberableCapabilityApprovals.set(name, scope);
            for (const [name, presentation] of presentations) toolPresentations.set(name, presentation);
            pipeline.setFrontendModes(prepared.frontendModes);
            pipeline.setCanonicalNames(prepared.canonicalNames);
            pipeline.setStreamArgs(prepared.streamArgs);
            pipeline.setApprovalPolicies(prepared.approvalPolicies);
            pipeline.setPresentations(toolPresentations);
          },
        })
      : prepared.tools;

    let loadedSkills: Awaited<ReturnType<typeof loadSelectedAiSkills>>;
    try {
      loadedSkills = await loadSelectedAiSkills(
        config.selectedSkillIds ?? [],
        turnId,
        skillSubject,
        // Not whether load_skill is offered: without any Skill left it is not, and the selected one is gone.
        toolsSupported && (!allowed || allowed.has("load_skill")),
        toolAuthority,
        selectedAiSkillNames(config.input),
      );
    } catch (error) {
      if (!(error instanceof AiSelectedSkillGone)) throw error;
      signal.removeEventListener("abort", onSignal);
      await this.finalize(
        conversationId,
        turnId,
        pipeline,
        "failed",
        aiTurnFailureFromThrown(error, "Selected Skill unavailable"),
        "chat",
        promptLocale,
      );
      return;
    }
    const chat = await aiConversations.getConversationUnchecked({ conversationId });
    const workingPlan = chat?.todoPlan;
    const skillCatalogOffered = activeTools.some((tool) => ["load_skill", "load_local_skill"].includes(tool.def.name));
    const skillCreatorAvailable = availableSkills.some((skill) => skill.name === "skill-creator" && !skill.manualOnly);
    // Offer hints and the recent-work summary only guide a fresh turn a person follows; a resumed
    // attempt after an approval or a scheduled run gets neither.
    let guidance: AiTurnGuidance = {};
    if (isFresh && defaultToolSource && user && chat) {
      try {
        guidance = await loadAiTurnGuidance(
          {
            chat,
            turnId,
            // Like memories: what the person does elsewhere goes only into a chat that nobody else reads.
            asker: remembers ? { storedPersonId: user.id } : null,
            input: config.input,
            quotes: config.quotes,
            instructions: [settings.globalInstructions, memory?.text],
            skillOffers: skillCatalogOffered && skillCreatorAvailable && loadedSkills.length === 0,
            memoryOffers: memoryToolEnabled,
            hasAttachments: Boolean(config.files?.attached.length),
          },
          aiConversations,
        );
      } catch (error) {
        log.warn("AI turn guidance unavailable; continuing without it", {
          conversationId,
          turnId,
          error,
        });
      }
    }
    const systemPrompt = composeAiSystemPrompt({
      globalInstructions: settings.globalInstructions,
      loadedSkills: [...loadedSkills, ...(localContext?.selectedSkills ?? []).map((skill) => ({ ...skill, source: "local" as const }))],
      localClient: localClient
        ? {
            client: localClient,
            cloudUrl: (await coreSettings.get<string>("app.url")) || "",
            instructions: settings.localClientInstructions,
          }
        : undefined,
      workspaceInstructions: localContext?.instructions,
      localSkillsAvailable: skillCatalogOffered && localSkills.some((skill) => !skill.manualOnly),
      turnInstructions: [
        material.systemPrompt,
        audioUnavailableInstruction,
        user?.profile === "guest"
          ? "This person is a guest. Code authoring is available to Cloud members only. If asked to create or change lasting Code, explain kindly that guests cannot create Code or submit versions and suggest asking a Cloud member for help."
          : undefined,
        guidance.offerHint,
        workingPlan
          ? `Current working plan (new todo_write results supersede this):\n${JSON.stringify({ todos: workingPlan.todos })}`
          : undefined,
        ...(allowedTools === null
          ? []
          : [
              `This conversation has a fixed tool scope. Only these task tools may be used: ${allowedTools.join(", ") || "none"}. Discovery cannot widen it. Explain unavailable operations; do not bypass this scope through another conversation or tool.`,
            ]),
      ]
        .filter(Boolean)
        .join("\n\n"),
      chatId,
      files: config.files,
      skills: skillCatalogOffered ? skillCatalog.skills : undefined,
      omittedSkillCount: activeTools.some((tool) => tool.def.name === "search_skills") ? skillCatalog.omitted : 0,
      user,
      memoryEnabled: memoryActive,
      memoryToolEnabled,
      toolDiscoveryEnabled,
      appToolsEnabled,
      toolHints: aiToolPromptHints(activeTools),
      memory: memory?.text,
      about: prefs?.about,
      timeZone,
      locale: promptLocale,
      interactive: true,
      skillCreatorAvailable,
      recentWork: guidance.recentWork,
    });
    // The turn policy counts the whole turn, including rounds that compaction archived.
    const turnMessages = await aiConversations.listTurnMessages({ conversationId, loopId: turnId, includeCompacted: true });
    const turnBlocks = buildBlocksFromMessages(projectAiChoices(turnMessages)).map(withResultView);
    const providerNamesByCallId = new Map(
      turnMessages.flatMap(({ message }) =>
        message.role === "assistant"
          ? message.content.flatMap((part) => (part.type === "tool_call" ? [[part.id, part.name] as const] : []))
          : [],
      ),
    );
    const priorToolRounds = toolRoundState(turnMessages);
    const quotaSubject = config.accessSubject ?? accessSubjectForActor(material.actor);
    const deadline = claim.turn.deadline ? Date.parse(claim.turn.deadline) : null;
    // The reason a failed turn names: the one the current model call or the turn's own checks gave.
    const failureReason: { current: AiTurnFailureReason | null } = { current: null };
    const remember = (reason: AiTurnFailureReason | null) => {
      failureReason.current = reason;
    };
    const nonPerson = isAutomaticAiChatTurn(config);
    const allocation = nonPerson ? AUTOMATION_TURN_BUDGET : CODE_AUTHORING_TURN_BUDGET;
    const inputTokenCeiling = config.codeOrigin ? resolved.profile.contextWindow : undefined;
    const usage = await readAiTurnCallUsage(turnId, inputTokenCeiling);
    authoringBudget = createCodeAuthoringTurnBudget({
      priorCalls: {
        calls: usage.calls,
        inputTokens: usage.inputTokens + usage.unknownCalls * (inputTokenCeiling ?? allocation.unknownInputTokens),
      },
      finishedToolCalls: turnBlocks.flatMap((block) =>
        block.kind === "tool" && !isMalformedToolCallId(block.callId)
          ? [{ ...block, name: providerNamesByCallId.get(block.callId) ?? block.name }]
          : [],
      ),
      selected: Boolean(config.codeReview) || loadedSkills.some((skill) => skill.name === "code-authoring"),
      nonPerson,
      inputTokenCeiling,
      // Only person/review chat calls with effective cost admission replace the authoring token cap.
      billable:
        !nonPerson &&
        isAssistantChatTurn(config) &&
        quotaSubject !== null &&
        (await aiQuotas.assertAllowed(quotaSubject, resolved.profile.id, settings)),
      onStop: (reason) => log.info("AI chat turn reached its safety budget", { conversationId, turnId, reason }),
    });
    const turnPolicy = applyAiTurnPolicy({
      provider: acceptCanonicalToolNames(
        retryTransientProviderErrors(
          scopeAiToolCallIds(
            rememberProviderErrors(
              authoringBudget.wrap(
                assistantQuotaProvider(resolved.provider, config, quotaSubject, resolved.profile, turnId, conversationId, resolved.model),
              ),
              remember,
            ),
          ),
          {
            deadline,
            delaysMs: this.config.providerRetryDelaysMs,
            onRetry: async ({ retry, delayMs, issue, previewedCallIds }) => {
              log.warn("AI provider call retried", { conversationId, turnId, retry, delayMs, kind: issue.kind, message: issue.message });
              await pipeline.emitProviderRetry(previewedCallIds);
            },
          },
        ),
        prepared.canonicalNames,
      ),
      tools,
      discoveryHint: () => discoveryHint,
      maxToolRounds: resolved.profile.maxToolRounds,
      issuedToolRounds: priorToolRounds.issued,
      completedToolRounds: priorToolRounds.completed,
      deadline,
      runBudgetMs: claim.turn.runBudgetMs ?? null,
      finishedToolCalls: turnBlocks
        .slice(turnBlocks.findLastIndex((block) => block.kind === "steer_applied") + 1)
        .flatMap((block) =>
          block.kind === "tool" && !isMalformedToolCallId(block.callId)
            ? [{ ...block, name: providerNamesByCallId.get(block.callId) ?? block.name }]
            : [],
        ),
      onDecision: (decision) =>
        decision.kind === "hint"
          ? log.warn("AI turn got a loop hint", { conversationId, turnId, hints: decision.hints })
          : log.info("AI turn answers without further tools", { conversationId, turnId, reason: decision.reason }),
    });
    const outputTokens = resolved.profile.maxOutputTokens ?? (config.codeOrigin ? resolved.profile.outputTokenLimit : undefined);
    const compaction = createCloudCompaction({
      modelId: resolved.profile.id,
      providerType: resolved.profile.provider,
      // Retains background accounting; shares this turn’s call/input allowance.
      provider: authoringBudget.wrap(
        rememberProviderErrors(
          inferenceProvider(resolved.provider, resolved.profile, {
            subject: quotaSubject,
            turnId,
            conversationId,
            modelRef: resolved.model,
            kind: "background",
            task: "chat-compaction",
          }),
          remember,
        ),
        "compaction",
      ),
      additionalInstructions: settings.compactionInstructions,
      maxOutputTokens: outputTokens,
    });
    const loop = nessi({
      agentId: "cloud",
      loopId: turnId,
      ...(isFresh ? { input: turnInput } : {}),
      provider:
        chat?.place && defaultToolSource
          ? withPlaceAssistantContext(turnPolicy.provider, (signal) =>
              loadPlaceAssistantRound({
                conversationId,
                persistedActor: material.actor,
                skillsEnabled: activeTools.some((tool) => tool.def.name === "load_skill"),
                locale: promptLocale,
                signal,
              }),
            )
          : turnPolicy.provider,
      systemPrompt,
      store,
      steering: createChatSteering({
        appliedSteers,
        takePendingSteers: async () => {
          await interruption.waitForDecision(abortController.signal);
          abortController.signal.throwIfAborted();
          return aiConversations.takePendingTurnSteers({
            conversationId,
            turnId,
            leaseOwner: this.config.leaseOwner,
          });
        },
        noteSteering: turnPolicy.noteSteering,
      }),
      // The loop asks for them before every step of the model, once the calls of the step before are done.
      tools: async () => {
        try {
          await assertRunHasChat(conversationId, config);
          const current = authoringBudget.tools(await turnPolicy.tools()).filter((tool) => aiCodeReviewToolAllowed(config, tool.def.name));
          return current.map(
            (tool): Tool =>
              tool.kind !== "server"
                ? tool
                : guardToolStart(tool, {
                    conversationId,
                    turnId,
                    toolName: prepared.canonicalNames.get(tool.def.name) ?? tool.def.name,
                    signal: abortController.signal,
                    interruption,
                    assertMayGoOn: () => assertRunHasChat(conversationId, config),
                  }),
          );
        } catch (error) {
          remember(aiTurnReasonFromThrown(error));
          throw error;
        }
      },
      ...(turnPolicy.maxTurns === undefined ? {} : { maxTurns: turnPolicy.maxTurns }),
      temperature: resolved.profile.temperature,
      maxOutputTokens: outputTokens,
      reasoningEffort: resolved.profile.reasoningEffort,
      coalesce: { ms: AI_COALESCE_MS, maxChars: AI_COALESCE_MAX_CHARS },
      // Steps of tools that declare `streamArgs` show those arguments while the model writes them.
      toolArgsPreview: true,
      context: {
        compaction: compaction.resolve,
        compactionThreshold: authoringBudget.compactionThreshold(resolved.provider.contextWindow, outputTokens),
        keepRecentRatio: 0.2,
        maxToolResultChars: dynamicToolRuntimeContext.maxToolResultChars,
      },
      signal: abortController.signal,
    });

    // Seed the resumed loop with resolved actions before iterating.
    for (const record of skipResolvedActions ? [] : resolvedRecords) {
      if (record.resolvedEvent) loop.push(record.resolvedEvent);
    }

    const stopControls = await subscribeAiTurnInterrupts({ conversationId, turnId, onInterrupt: () => interruption.request() }).catch(
      () => async () => {},
    );
    const outcome = await (async () => {
      // Cursor first, durable flag second closes the startup race.
      const beforeLoop = await aiConversations.getTurn({ conversationId, turnId });
      if (beforeLoop?.cancellationReason === "queue_interrupt") interruption.request();
      return this.driveChatLoop({
        loop,
        recordCompaction: compaction.record,
        pipeline,
        locale: promptLocale,
        initialRoundFailed: lastToolRoundFailed(turnMessages, turnBlocks),
        previousMessages: turnMessages,
        conversationId,
        turnId,
        abortController,
        interruption,
        prepared,
        personId: user?.id,
        approvalContext: material.toolApprovalContext,
        allowRememberedApprovals: pipeline.allowRememberedApprovals,
        rememberableCapabilityApprovals,
        capabilityActionReviews,
        capabilityOperations,
        approvalTargets,
        linkedApprovals,
        freshApprovalRequired,
        appliedSteers,
        noteToolRound: turnPolicy.noteToolRound,
        noteToolCall: (call) => {
          authoringBudget.noteToolCall(call);
          turnPolicy.noteToolCall(call);
        },
        stoppedWithNotice: () => Boolean(authoringBudget?.stopped() || authoringBudget?.automationStopped()),
        failureReason,
        rejectedToolCallIds,
        unavailablePlaceToolNames,
      });
    })().finally(stopControls);
    signal.removeEventListener("abort", onSignal);

    if (outcome.kind === "suspended") {
      log.info("AI turn suspended", { conversationId, turnId, attempt: claim.turn.attempt, durationMs: Date.now() - startedAt });
      await this.config.enqueueContinuation({ conversationId, turnId }).catch(() => undefined);
      await pipeline.flush().catch(() => undefined);
      return;
    }

    // A provider/tool may notice the lost lease before the next heartbeat tick.
    // Resolve the durable cause too, so deadline expiry never looks like a user stop.
    const finalTurn =
      outcome.status !== "completed" || interruption.draining ? await aiConversations.getTurn({ conversationId, turnId }) : null;
    const timeout =
      abortController.signal.reason instanceof AiRunTimeout
        ? abortController.signal.reason
        : finalTurn?.deadline &&
            Date.parse(finalTurn.deadline) <= Date.now() &&
            (!finalTurn.cancelRequestedAt || finalTurn.cancellationReason === "queue_interrupt")
          ? new AiRunTimeout(finalTurn.runBudgetMs ?? null)
          : null;
    if (timeout) {
      outcome.status = "failed";
      outcome.failure = { error: timeout.turnError(), detail: "Run time limit reached." };
    } else if (outcome.status === "aborted" && signal.aborted && !finalTurn?.cancelRequestedAt) {
      // Nobody stopped this answer: Cloud ended the worker, for example for an update.
      outcome.status = "failed";
      outcome.failure = workerStopped();
    } else if (outcome.status === "failed" && finalTurn?.cancellationReason === "user") {
      // A tool start can observe Stop in the database before the worker receives its abort signal.
      outcome.status = "aborted";
      outcome.failure = null;
    }
    const finalized = await this.finalize(conversationId, turnId, pipeline, outcome.status, outcome.failure, "chat", promptLocale);
    if (finalized === "pending_steering" && outcome.status === "completed" && !signal.aborted) {
      await this.runChat(conversationId, turnId, claim, config, pipeline, signal, true);
      return;
    }
    log.info("AI turn finished", {
      conversationId,
      turnId,
      attempt: claim.turn.attempt,
      status: outcome.status,
      cancelled: outcome.status === "aborted",
      durationMs: Date.now() - startedAt,
      firstBlockMs: pipeline.firstBlockMs,
      generationMs: outcome.timing?.generationMs,
      toolMs: outcome.timing?.toolExecutionMs,
      wireSeq: pipeline.seq,
    });
    if (
      finalized === "completed" &&
      outcome.status === "completed" &&
      config.actor?.kind === "user" &&
      quotaSubject &&
      aiNextMessageEnabled(config, prefs) &&
      !abortController.signal.aborted &&
      !signal.aborted
    ) {
      // The visible turn and its clock are finished. A hint may occupy at most one more worker heartbeat.
      await suggestNextMessage({
        conversationId,
        turnId,
        userId: config.actor.user.id,
        subject: quotaSubject,
        policy: material.modelPolicy,
        boundary: resolved.profile.dataBoundary,
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.heartbeatMs)]),
      });
    }
  }

  private async driveChatLoop(input: {
    recordCompaction?: ReturnType<typeof createCloudCompaction>["record"];
    locale?: string;
    loop: NessiLoop;
    pipeline: StreamPipeline;
    initialRoundFailed: boolean;
    previousMessages: AiStoredMessage[];
    rejectedToolCallIds: Set<string>;
    unavailablePlaceToolNames?: ReadonlySet<string>;
    conversationId: string;
    turnId: string;
    abortController: AbortController;
    interruption: AiTurnInterruption;
    prepared: PreparedAiTools;
    /** The person this turn acts for. They decide about its actions. */
    personId: string | undefined;
    approvalContext?: AiToolApprovalContext;
    allowRememberedApprovals: boolean;
    rememberableCapabilityApprovals: ReadonlyMap<string, string>;
    capabilityActionReviews: Map<string, CapabilityActionReviewData>;
    capabilityOperations?: ReadonlyMap<string, AiCapabilityCatalogEntry>;
    approvalTargets: ReadonlyMap<string, AiApprovalTarget>;
    linkedApprovals: ReadonlyMap<string, string>;
    freshApprovalRequired?: ReadonlySet<string>;
    appliedSteers: AiTurnSteer[];
    noteToolRound: () => void;
    noteToolCall: (call: AiTurnPolicyToolCall) => void;
    /**
     * The turn's safety budget stopped it: its empty closing message carries the pause, which the chat shows as a
     * notice. Such an ending is visible, so it never counts as one without any answer.
     */
    stoppedWithNotice?: () => boolean;
    /**
     * Why the turn would fail now, as a model call or the turn's own checks said. A new model call starts without one,
     * so a context overflow that compaction resolved never names a later failure. Only the model calls and checks set
     * it, in the order they run; the events here arrive later than that.
     */
    failureReason: { current: AiTurnFailureReason | null };
  }): Promise<AttemptOutcome> {
    const {
      loop,
      pipeline,
      conversationId,
      turnId,
      abortController,
      prepared,
      approvalContext,
      allowRememberedApprovals,
      rememberableCapabilityApprovals,
      capabilityActionReviews,
      approvalTargets,
      appliedSteers,
      noteToolRound,
      noteToolCall,
      failureReason,
    } = input;
    const stopHeartbeat = this.startHeartbeat(conversationId, turnId, abortController, input.interruption);
    let lastIssueMessage: string | null = null;
    let lastResponse: AssistantMessage | undefined;
    let roundFailed = input.initialRoundFailed;
    let followedFailedRound = false;
    let resumed = false;

    try {
      for await (const event of loop) {
        if (event.type === "compaction_end") await input.recordCompaction?.(input.conversationId, input.turnId, event);
        if (event.type === "turn_start" && event.resumed) resumed = true;
        if (event.type === "tool_execution_start" && input.unavailablePlaceToolNames?.has(event.name))
          input.rejectedToolCallIds.add(event.callId);
        await pipeline.timing.event(event);
        if (event.type === "tool_action_request") {
          if (input.interruption.draining) {
            await input.interruption.waitForDecision(abortController.signal);
            if (input.interruption.draining) {
              await this.skipInterruptedAction({ ...input, event });
              continue;
            }
          }
          if (event.kind === "client_tool") input.interruption.begin(event.callId.replace(/-client-[0-9]+$/, ""));
          const suspended = await this.handleActionRequest({
            event,
            locale: input.locale,
            interruption: input.interruption,
            loop,
            pipeline,
            conversationId,
            turnId,
            prepared,
            personId: input.personId,
            approvalContext,
            allowRememberedApprovals,
            rememberableCapabilityApprovals,
            capabilityActionReviews,
            capabilityOperations: input.capabilityOperations,
            approvalTargets,
            linkedApprovals: input.linkedApprovals,
            freshApprovalRequired: input.freshApprovalRequired,
            signal: abortController.signal,
          });
          if (suspended) {
            abortController.abort();
            loop.abort();
            return { kind: "suspended" };
          }
          continue;
        }

        if (event.type === "steer_applied") {
          const steer = appliedSteers.shift();
          if (steer) await pipeline.applySteer(steer);
        } else {
          await pipeline.apply(event);
        }

        if (event.type === "tool_execution_start") {
          const toolName = prepared.canonicalNames.get(event.name) ?? event.name;
          await aiToolAudit
            .noteToolCall({
              conversationId,
              turnId,
              callId: event.callId,
              toolName,
              location: prepared.frontendModes.get(event.name) ?? "server",
            })
            .catch(() => undefined);
        } else if (event.type === "tool_execution_end") {
          // Nessi has journaled this result before yielding the event. Finish the
          // running effect before aborting, so its result remains in next-turn context.
          input.interruption.settled(event.callId);
          await aiToolAudit
            .noteToolCompleted({
              turnId,
              callId: event.callId,
              isError: event.isError,
              rejected: input.rejectedToolCallIds.has(event.callId),
            })
            .catch(() => log.warn("AI tool audit write failed", { code: "tool_audit_complete_failed", turnId, callId: event.callId }));
          const toolBlock = pipeline.blocks.find((block) => block.kind === "tool" && block.callId === event.callId);
          if (toolBlock?.kind === "tool" && isFailedTool(toolBlock)) roundFailed = true;
          // The policy keys calls by the name the model called, as the persisted calls it seeds from.
          noteToolCall(
            toolBlock?.kind === "tool"
              ? { ...toolBlock, name: event.name }
              : { name: event.name, status: event.isError ? "failed" : "completed", result: event.result },
          );
          await indexConversationToolSource({
            conversationId,
            turnId,
            callId: event.callId,
            name: event.name,
            args: toolBlock?.kind === "tool" ? toolBlock.args : undefined,
            result: event.result,
            isError: event.isError === true,
          });
        } else if (event.type === "turn_end") {
          lastResponse = event.message;
          followedFailedRound = roundFailed;
          const calls = new Set(event.message.content.flatMap((block) => (block.type === "tool_call" ? [block.id] : [])));
          // nessi closes a round after executing its tools; its malformed calls are part of the message, with failed blocks.
          roundFailed = pipeline.blocks.some((block) => block.kind === "tool" && calls.has(block.callId) && isFailedTool(block));
          if (!abortController.signal.aborted && isToolRound(event.message)) noteToolRound();
        } else if (event.type === "issue") {
          const diagnostic = aiIssueDiagnostic(event.issue);
          lastIssueMessage = diagnostic.message;
          log.warn("AI turn issue", { conversationId, turnId, ...diagnostic });
        } else if (event.type === "loop_end") {
          const stoppedAfterFailure =
            event.reason === "stop" &&
            !abortController.signal.aborted &&
            followedFailedRound &&
            lastResponse !== undefined &&
            !lastResponse.content.some((block) => block.type === "tool_call" || (block.type === "text" && block.text.trim() !== ""));
          // A stop that leaves nothing to show fails visibly, for every reader of the turn (#3755).
          const stoppedWithoutAnswer =
            event.reason === "stop" &&
            !abortController.signal.aborted &&
            !stoppedAfterFailure &&
            lastResponse !== undefined &&
            !lastResponse.content.some((block) => block.type === "tool_call" || (block.type === "text" && block.text.trim() !== "")) &&
            !input.stoppedWithNotice?.() &&
            leavesNothingToShow(pipeline.blocks);
          const doneReason = stoppedAfterFailure || stoppedWithoutAnswer ? "error" : event.reason;
          const aggregate = await withDurableTurnTiming(turnId, aggregateAiTurn(input.previousMessages, event.aggregate, resumed));
          if (aggregate.assistantMessageCount > 0) {
            await aiConversations
              .setLatestAssistantLoopAggregate({ conversationId, loopId: turnId, aggregate, doneReason })
              .catch(() => undefined);
          }
          const timing = aggregate.timing;
          if (event.reason === "aborted") return { kind: "finished", status: "aborted", failure: null, timing };
          if (event.reason === "blocked")
            return {
              kind: "finished",
              status: "failed",
              timing,
              failure: aiTurnFailureFromThrown(blockedAiCall(event.meta), "AI request blocked"),
            };
          if (stoppedAfterFailure)
            return {
              kind: "finished",
              status: "failed",
              failure: { error: { code: "tool_failed" }, detail: "The model stopped without an answer after a failed tool call." },
              timing,
            };
          if (stoppedWithoutAnswer)
            return {
              kind: "finished",
              status: "failed",
              failure: { error: { code: "provider_stopped" }, detail: "The model stopped without any answer, result, or action." },
              timing,
            };
          if (event.reason === "stop") return { kind: "finished", status: "completed", failure: null, timing };
          const detail = lastIssueMessage ?? `AI turn ended: ${event.reason}`;
          const reason: AiTurnFailureReason =
            event.reason === "max_turns"
              ? { error: { code: "step_limit" } }
              : event.reason === "context_overflow"
                ? { error: { code: "context_full" } }
                : (failureReason.current ?? { error: { code: "failed" } });
          return { kind: "finished", status: "failed", failure: { ...reason, detail }, timing };
        }
      }
      return { kind: "finished", status: abortController.signal.aborted ? "aborted" : "completed", failure: null };
    } catch (error) {
      if (abortController.signal.aborted) return { kind: "finished", status: "aborted", failure: null };
      return { kind: "finished", status: "failed", failure: aiTurnFailureFromThrown(error, "AI turn failed") };
    } finally {
      // Keep the lease heartbeat until a pending request is confirmed or withdrawn.
      await input.interruption.waitForDecision(abortController.signal);
      stopHeartbeat();
      await pipeline.flush().catch(() => undefined);
    }
  }

  private async skipInterruptedAction(input: {
    event: Extract<OutboundEvent, { type: "tool_action_request" }>;
    conversationId: string;
    turnId: string;
    pipeline: StreamPipeline;
    interruption: AiTurnInterruption;
  }): Promise<void> {
    const message = interruptedToolResult(input.event);
    const store = aiConversations.createSessionStore({
      conversationId: input.conversationId,
      turnId: input.turnId,
      leaseOwner: this.config.leaseOwner,
      onMessage: (saved) => input.pipeline.emitMessage(saved),
    });
    await store.append(message);
    await input.pipeline.apply({
      ...input.event,
      type: "tool_execution_end",
      callId: message.callId,
      name: input.event.name,
      result: message.result,
      isError: false,
    });
    // A custom approval is waiting inside its parent body. It has no response:
    // release that waiter by stopping the loop, after other effects have journaled.
    input.interruption.settled(message.callId);
  }

  /** Returns true when the turn was suspended for the action; false when resolved inline. */
  private async handleActionRequest(input: {
    locale?: string;
    event: Extract<OutboundEvent, { type: "tool_action_request" }>;
    loop: NessiLoop;
    pipeline: StreamPipeline;
    conversationId: string;
    turnId: string;
    prepared: PreparedAiTools;
    personId: string | undefined;
    approvalContext?: AiToolApprovalContext;
    allowRememberedApprovals: boolean;
    rememberableCapabilityApprovals: ReadonlyMap<string, string>;
    capabilityActionReviews: Map<string, CapabilityActionReviewData>;
    capabilityOperations?: ReadonlyMap<string, AiCapabilityCatalogEntry>;
    approvalTargets: ReadonlyMap<string, AiApprovalTarget>;
    linkedApprovals: ReadonlyMap<string, string>;
    freshApprovalRequired?: ReadonlySet<string>;
    signal: AbortSignal;
    interruption: AiTurnInterruption;
  }): Promise<boolean> {
    const {
      loop,
      pipeline,
      conversationId,
      turnId,
      prepared,
      approvalContext,
      allowRememberedApprovals,
      rememberableCapabilityApprovals,
      capabilityActionReviews,
      approvalTargets,
    } = input;
    const effective = await editedDraftArguments({
      conversationId,
      turnId,
      callId: customApprovalParentCallId(input.event.callId) ?? input.event.callId,
      name: prepared.canonicalNames.get(input.event.name) ?? input.event.name,
      args: input.event.args,
    });
    const event = { ...input.event, args: effective.args };
    const approvalPolicy = prepared.approvalPolicies.get(event.name);
    const toolName = prepared.canonicalNames.get(event.name) ?? event.name;
    const frontendMode: AiFrontendToolMode | undefined =
      event.kind === "client_tool" ? (prepared.frontendModes.get(event.name) ?? "client") : undefined;
    const capabilityApprovalScope =
      event.kind === "custom_approval"
        ? rememberableCapabilityApprovals.get(customApprovalParentCallId(event.callId) ?? event.callId)
        : undefined;
    // A tool that names what it asks for (a code run's HTTP request or Action, a web page to read) already looked up
    // its own remembered approvals under its own rules; the approval is remembered for that target, not the tool.
    const target = event.kind === "custom_approval" ? approvalTargets.get(event.callId) : undefined;
    const approvalScope = target?.approvalScope ?? capabilityApprovalScope ?? aiToolApprovalScope(toolName, approvalPolicy);
    const allowAlways =
      allowRememberedApprovals && (target ? target.always : capabilityApprovalScope !== undefined || aiToolAllowsAlways(approvalPolicy));
    const allowChat = allowRememberedApprovals && (target !== undefined || allowAlways);

    // Display-only client_view tools (cards, charts) need neither a browser nor input: Cloud answers them itself, in
    // the transcript shows them later. The block goes from running straight to completed:
    // a published awaiting_client would read as an open request to clients and remount the result in the chat.
    // nessi emits no tool_execution_end for client tools, so Cloud ends the call itself.
    if (frontendMode === "client_view") {
      // The stored result carries the chart or key figure as blocks, so people see it as the same island an app's
      // result is (`gustav-views.ts`), live and after a reload. The model reads it at the provider boundary like any
      // view: `displayed` and a short summary (`modelCapabilityMessage`). Older results without a view keep their drawing.
      const result =
        toolName === "chart"
          ? chartToolResult(event.args)
          : toolName === "card" || toolName === "cloud_card"
            ? cardToolResult(event.args)
            : { displayed: true };
      loop.push({ type: "tool_result", callId: event.callId, result });
      await pipeline.apply({ type: "tool_execution_end", callId: event.callId, name: event.name, result, isError: false } as OutboundEvent);
      await indexConversationToolSource({
        conversationId,
        turnId,
        callId: event.callId,
        name: toolName,
        args: event.args,
        result,
        isError: false,
      });
      await aiToolAudit
        .noteToolCompleted({ turnId, callId: event.callId, isError: false })
        .catch(() => log.warn("AI tool audit write failed", { code: "tool_audit_complete_failed", turnId, callId: event.callId }));
      return false;
    }

    // Remembered approvals resolve inline too.
    if (
      event.kind !== "client_tool" &&
      !target &&
      allowAlways &&
      approvalContext &&
      // A stale decided snapshot needs another human decision, even if the first response also remembered it.
      !input.freshApprovalRequired?.has(customApprovalParentCallId(event.callId) ?? event.callId)
    ) {
      const remembered = await hasRememberedAiToolApproval(approvalContext, { toolName, approvalScope, conversationId }).catch(() => false);
      if (remembered) {
        await aiToolAudit
          .noteApprovalResolved({ turnId, callId: event.callId, approvalState: "approved_by_preference" })
          .catch(() => undefined);
        loop.push({ type: "approval_response", callId: event.callId, turnId: event.turnId, approved: true });
        return false;
      }
    }

    let review = event.kind === "custom_approval" ? approvalReviewForCallId(capabilityActionReviews, event.callId) : undefined;
    let approvalId: string | undefined;
    let presented = event;
    if (event.kind !== "client_tool") {
      // The person the turn acts for decides, not everybody who may use the chat.
      const approver = input.personId;
      const conversation = await aiConversations.getConversationUnchecked({ conversationId });
      if (!conversation || !approver) throw new Error("Approval requires a person the turn acts for");
      const linked = input.linkedApprovals.get(event.callId);
      if (linked) {
        const record = await approvals.get(linked);
        if (
          !record ||
          record.status !== "pending" ||
          record.requesterKind !== "assistant_turn" ||
          record.requesterAppId !== "assistant" ||
          record.approverUserId !== approver ||
          !record.requesterRef.startsWith(`${conversationId}/code/`) ||
          !z.uuid().safeParse(record.requesterRef.slice(`${conversationId}/code/`.length)).success
        )
          throw new Error("Approval does not belong to an open chat code request of this person");
        approvalId = linked;
        // The card shows the question the effect's own record holds, never the text the relay sent.
        presented = { ...event, message: record.sentence };
        // A later linked question without structured details replaces an earlier child's review too.
        review = record.details === null ? undefined : CapabilityActionReviewDataSchema.parse(record.details);
        if (review) capabilityActionReviews.set(event.callId, review);
        else capabilityActionReviews.delete(event.callId);
        const callId = event.kind === "custom_approval" ? (customApprovalParentCallId(event.callId) ?? event.callId) : event.callId;
        const capability = await getCapability(record.appId).catch(() => null);
        const target = capability
          ? buildAiCapabilityHistoryCatalog([capability], input.locale).find(
              (entry) => entry.kind === "action" && entry.operation.localId === record.action,
            )
          : undefined;
        const app = capability
          ? {
              name: capability.appName,
              description: capability.appDescription,
              presentation: capability.appPresentation,
              icon: capability.appIcon,
            }
          : await getApp(record.appId).catch(() => null);
        const presentation: AiToolPresentation = {
          kind: "capability",
          appId: record.appId,
          appName: app ? resolveAppIdentityPresentation(app, input.locale ?? "en").name : record.appId,
          appIcon: app?.icon ?? "ti ti-app",
          appAccent: capability?.appAccent,
          title: target?.display.title ?? record.sentence.split("\n", 1)[0]!,
          capabilityKind: "action",
        };
        // Keep the original proposal on the existing tool-call message as well as the approval.
        // Its chat reference must remain readable after the approval has been consumed.
        const stored = await recordAiToolReview({
          conversationId,
          turnId,
          callId,
          presentation,
          review: storedActionReview(
            review ?? { message: splitCapabilityChatAsks(record.sentence).text },
            capability ? capabilityActionPolicy(capability.manifest, record.action) : undefined,
          ),
        });
        await pipeline.setToolReview(callId, stored, presentation);
      } else {
        const record = await approvals.request({
          ...approvalScopeFromToolName(toolName),
          approvalScope,
          requester: { kind: "assistant_turn", ref: `${turnId}/${event.callId}`, appId: "assistant", title: conversation.title },
          subjectId: approver,
          approverUserId: approver,
          assurance: approvalAssurance(target !== undefined || capabilityApprovalScope !== undefined || aiToolAllowsAlways(approvalPolicy)),
          sentence: event.message ?? toolName,
          review,
          input: capabilityApprovalArgs(input.capabilityOperations?.get(toolName), event.args),
          expiresInMs: AI_ACTION_BUDGET_MS,
        });
        if (!record.ok) throw new Error("This approval was already decided or has expired.");
        approvalId = record.id;
      }
    }
    const saved = await aiConversations.savePendingTurnAction({
      approvalId,
      turnId,
      conversationId,
      callId: event.callId,
      kind: event.kind,
      status: "pending",
      name: toolName,
      args: event.args,
      message: presented.message,
      review,
      approvalScope,
      allowAlways,
      allowChat,
      ...(target ? { rememberToolName: target.toolName } : {}),
      frontendMode,
      resolvedEvent: null,
    });

    if (!saved) {
      // The durable Send now barrier refused this step; stop starting further ones as well.
      input.interruption.request();
      await input.interruption.waitForDecision(input.signal);
      if (input.interruption.draining) {
        if (approvalId) await approvals.cancel([approvalId]);
        await this.skipInterruptedAction(input);
        return false;
      }
      if (input.signal.aborted) return false;
      // The request was withdrawn while the durable barrier was closed. Retry this
      // same action through the ordinary approval path, never invent a decision.
      return this.handleActionRequest(input);
    }

    if (event.kind === "client_tool") {
      await aiToolAudit
        .noteToolCall({
          conversationId,
          turnId,
          callId: event.callId,
          toolName,
          location: frontendMode ?? "client",
          status: "waiting_for_frontend",
        })
        .catch(() => undefined);
    } else {
      await aiToolAudit
        .noteApprovalRequested({ conversationId, turnId, callId: event.callId, toolName, location: "server" })
        .catch(() => undefined);
    }

    await pipeline.apply(presented);
    if (approvalId) {
      const record = await approvals.get(approvalId, undefined, true);
      await pipeline.setApprovalRequest(event.callId, approvalId, record?.reviewDigest);
    }
    if (
      event.kind === "client_tool" &&
      frontendMode === "client" &&
      (toolName === "local_bash" || AI_LOCAL_TOOL_NAMES.some((name) => name === toolName))
    ) {
      await pipeline.flush();
      // One wait stays inside a heartbeat interval, keeping lease renewal and abort detection on their cadence.
      const deadline = performance.now() + this.config.heartbeatMs / 2;
      while (!input.signal.aborted && performance.now() < deadline) {
        const action = await aiConversations.getPendingTurnAction({ conversationId, turnId, callId: event.callId });
        if (action?.status === "resolved" && action.resolvedEvent) {
          // The durable queue reconciler journals the receipt without replaying the tool body.
          if (input.interruption.draining) break;
          await aiConversations.markPendingTurnActionConsumedInline({ conversationId, turnId, callId: event.callId });
          loop.push(action.resolvedEvent);
          return false;
        }
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            input.signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, 10);
          input.signal.addEventListener("abort", done, { once: true });
        });
      }
    }
    const suspended = await aiConversations.suspendTurn({
      conversationId,
      turnId,
      leaseOwner: this.config.leaseOwner,
      blocks: pipeline.blocks,
      seq: pipeline.seq,
      waitingBudgetMs: AI_ACTION_BUDGET_MS,
    });
    await pipeline.flush().catch(() => undefined);
    if (suspended && approvalId && this.config.onApprovalRequested) {
      await this.config.onApprovalRequested({ approvalId }).catch((error) => {
        log.warn("AI approval requested hook failed", {
          conversationId,
          turnId,
          approvalId,
          error,
        });
      });
    }
    return suspended;
  }

  private startHeartbeat(
    conversationId: string,
    turnId: string,
    abortController: AbortController,
    interruption?: AiTurnInterruption,
  ): () => void {
    let stopped = false;
    let ticking = false;
    let failures = 0;
    const tick = async () => {
      if (stopped || ticking) return;
      ticking = true;
      let succeeded = true;
      try {
        let ok = await aiConversations.heartbeatTurn({
          conversationId,
          turnId,
          leaseOwner: this.config.leaseOwner,
          leaseMs: AI_TURN_LEASE_MS,
          drainingInterruption: interruption?.draining,
        });
        if (stopped || (ok && !interruption?.draining)) return;
        const turn = await aiConversations.getTurn({ conversationId, turnId });
        if (stopped) return;
        const timedOut =
          turn?.deadline &&
          Date.parse(turn.deadline) <= Date.now() &&
          (!turn.cancelRequestedAt || turn.cancellationReason === "queue_interrupt");
        if (timedOut) {
          abortController.abort(new AiRunTimeout(turn.runBudgetMs ?? null));
          return;
        }
        if (turn?.cancellationReason === "queue_interrupt" && interruption) {
          // A failed renewal can also mean a lost lease. Prove ownership and the
          // original deadline before granting the queue its drain exception.
          if (!ok)
            ok = await aiConversations.heartbeatTurn({
              conversationId,
              turnId,
              leaseOwner: this.config.leaseOwner,
              leaseMs: AI_TURN_LEASE_MS,
              drainingInterruption: true,
            });
          if (!ok) {
            abortController.abort();
            return;
          }
          interruption.request();
          let state = await readQueuedTurnInterruption(conversationId, turnId);
          if (state === "unconfirmed") {
            await reconcileQueuedInterruptions(conversationId);
            state = await readQueuedTurnInterruption(conversationId, turnId);
          }
          if (stopped) return;
          if (state === "withdrawn") interruption.withdraw();
          else if (state === "confirmed") interruption.confirm();
          return;
        }
        if (ok && turn?.status === "running" && !turn.cancelRequestedAt) interruption?.withdraw();
        else abortController.abort();
      } catch {
        succeeded = false;
        failures += 1;
        if (failures >= 3 && !stopped) abortController.abort();
      } finally {
        if (succeeded) failures = 0;
        ticking = false;
      }
    };
    // runtime-timer: lease heartbeat of work already in flight; quiesce drains that work, so the lease must keep running.
    const timer = setInterval(() => void tick(), this.config.heartbeatMs);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  private async runCompaction(
    conversationId: string,
    turnId: string,
    pipeline: StreamPipeline,
    config: Extract<AiTurnRunConfig, { kind: "compact" }>,
    signal: AbortSignal,
  ): Promise<void> {
    const abortController = new AbortController();
    const onSignal = () => abortController.abort();
    if (signal.aborted) abortController.abort();
    else signal.addEventListener("abort", onSignal, { once: true });

    let validated: ValidatedTurn;
    try {
      await assertRunHasChat(conversationId, config);
      validated = await (this.config.validateTurn ?? validateAiTurnRequest)({
        input: "",
        modelPolicy: config.modelPolicy,
        model: config.model,
      });
      await aiModelAccess.assertAllowed(validated.resolved.profile.modelId, accessSubjectForActor(config.actor));
    } catch (error) {
      signal.removeEventListener("abort", onSignal);
      await this.finalize(conversationId, turnId, pipeline, "failed", aiTurnFailureFromThrown(error, "AI compaction failed"), "compact");
      return;
    }
    const { settings, resolved } = validated;
    if (config.modelResolved?.id === resolved.profile.id) resolved.model = config.modelResolved;
    await trace.record({
      event: "model.resolved",
      attributes: { ...resolved.model, resolvedClass: resolved.model.class, turnId, conversationId },
    });

    const store = aiConversations.createSessionStore({
      conversationId,
      modelId: resolved.profile.id,
      turnId,
      leaseOwner: this.config.leaseOwner,
    });
    const reason: { current: AiTurnFailureReason | null } = { current: null };
    const compaction = createCloudCompaction({
      modelId: resolved.profile.id,
      providerType: resolved.profile.provider,
      additionalInstructions: settings.compactionInstructions,
      maxOutputTokens: resolved.profile.maxOutputTokens,
    });
    const loop = compact({
      agentId: "cloud",
      loopId: turnId,
      store,
      provider: rememberProviderErrors(
        inferenceProvider(resolved.provider, resolved.profile, {
          kind: "background",
          task: "chat-compaction",
          modelRef: resolved.model,
          conversationId,
          turnId,
          appId: "core",
        }),
        (remembered) => {
          reason.current = remembered;
        },
      ),
      signal: abortController.signal,
      context: {
        compaction: compaction.resolve,
        // A manual request keeps the protected exchange even when it exceeds this target.
        keepRecentRatio: 0,
        maxToolResultChars: resolveAiToolResultMaxChars({
          contextWindow: resolved.provider.contextWindow,
          configuredMaxChars: settings.maxToolResultChars,
        }),
      },
    });

    const stopHeartbeat = this.startHeartbeat(conversationId, turnId, abortController);
    let status: "completed" | "failed" | "aborted" = "failed";
    let failure: AiTurnFailureInfo | null = null;
    let issueMessage: string | null = null;
    try {
      for await (const event of loop as AsyncIterable<CompactEvent>) {
        if (event.type === "compaction_start") await pipeline.applyCompaction("running");
        else if (event.type === "compaction_end") await compaction.record(conversationId, turnId, event);
        else if (event.type === "issue") issueMessage = aiIssueDiagnostic(event.issue).message;
        else if (event.type === "loop_end") {
          status = event.reason === "stop" ? "completed" : event.reason === "aborted" ? "aborted" : "failed";
          await pipeline.applyCompaction(event.result.applied ? "completed" : status === "failed" ? "failed" : "skipped", event.result);
          if (event.reason === "blocked") failure = aiTurnFailureFromThrown(blockedAiCall(event.meta), "AI compaction blocked");
          else if (status === "failed")
            failure = {
              ...(reason.current ?? { error: { code: "failed" } }),
              detail: issueMessage ?? `AI compaction ended: ${event.reason}`,
            };
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        status = "aborted";
      } else {
        status = "failed";
        const thrown = aiTurnFailureFromThrown(err, "AI compaction failed");
        failure = reason.current ? { ...reason.current, detail: thrown.detail } : thrown;
      }
    } finally {
      stopHeartbeat();
      signal.removeEventListener("abort", onSignal);
    }

    if (abortController.signal.reason instanceof AiRunTimeout) {
      status = "failed";
      failure = { error: abortController.signal.reason.turnError(), detail: "Run time limit reached." };
    } else if (status === "aborted" && signal.aborted) {
      status = "failed";
      failure = workerStopped();
    }
    await this.finalize(conversationId, turnId, pipeline, status, failure, "compact");
  }
}

// ---------------------------------------------------------------------------
// Stream pipeline — seq allocation, ordered publish + snapshot throttle
// ---------------------------------------------------------------------------

class StreamPipeline {
  blocks: AiTurnBlock[];
  seq: number;
  /** Wall-clock ms from construction to the first streamed block op (provider TTFB proxy). */
  firstBlockMs: number | null = null;
  private readonly createdAt = Date.now();
  private readonly conversationId: string;
  private readonly turnId: string;
  private readonly attempt: number;
  private readonly leaseOwner: string;
  private readonly mapper: ReturnType<typeof createEventMapper>;
  /** The kind of the chat never changes, so a turn asks for it once. */
  readonly maySkipCards: boolean;
  readonly allowRememberedApprovals: boolean;
  readonly timing: ReturnType<typeof createTurnTimingRecorder>;
  private lastSnapshotAt = 0;
  private snapshotDirty = false;
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  /** The newest save of the live state. Saves run one after another, so an older one never lands last. */
  private saving: Promise<void> = Promise.resolve();
  private chain: Promise<void> = Promise.resolve();

  constructor(input: {
    conversationId: string;
    turnId: string;
    attempt: number;
    startSeq: number;
    leaseOwner: string;
    seedBlocks: AiTurnBlock[];
    maySkipCards: boolean;
    allowRememberedApprovals: boolean;
  }) {
    this.timing = createTurnTimingRecorder(input.turnId);
    this.conversationId = input.conversationId;
    this.turnId = input.turnId;
    this.attempt = input.attempt;
    this.leaseOwner = input.leaseOwner;
    this.seq = input.startSeq;
    this.blocks = [];
    this.maySkipCards = input.maySkipCards;
    this.allowRememberedApprovals = input.allowRememberedApprovals;
    this.mapper = createEventMapper(input.attempt, input.seedBlocks, input.allowRememberedApprovals, input);
  }

  private ordered(run: () => Promise<void>): Promise<void> {
    this.chain = this.chain.catch(() => undefined).then(run);
    return this.chain;
  }

  private nextSeq(): number {
    this.seq += 1;
    // The saved state follows every event, so a reader that reloads it catches up with the live stream.
    this.snapshotDirty = true;
    return this.seq;
  }

  private envelope<T extends { type: string }>(event: T): T & { v: 1; conversationId: string; turnId: string; attempt: number } {
    return { ...event, v: 1, conversationId: this.conversationId, turnId: this.turnId, attempt: this.attempt };
  }

  seedBaseline(blocks: AiTurnBlock[]): void {
    this.blocks = this.allowRememberedApprovals
      ? blocks
      : blocks.map((block) =>
          block.kind === "tool" && block.approval
            ? { ...block, approval: { ...block.approval, allowAlways: false, allowChat: false } }
            : block,
        );
  }

  setFrontendModes(modes: Map<string, AiFrontendToolMode>): void {
    this.mapper.setFrontendModes(modes);
  }

  setPresentations(presentations: Map<string, AiToolPresentation>): void {
    this.mapper.setPresentations(presentations);
  }

  setCanonicalNames(names: Map<string, string>): void {
    this.mapper.setCanonicalNames(names);
  }

  setStreamArgs(items: PreparedAiTools["streamArgs"]): void {
    this.mapper.setStreamArgs(items);
  }

  setApprovalReviews(reviews: Map<string, CapabilityActionReviewData>, scopes: ReadonlyMap<string, string>): void {
    this.mapper.setApprovalReviews(reviews, scopes);
  }

  setApprovalPolicies(policies: PreparedAiTools["approvalPolicies"]): void {
    this.mapper.setApprovalPolicies(policies);
  }

  setApprovalTargets(targets: ReadonlyMap<string, AiApprovalTarget>): void {
    this.mapper.setApprovalTargets(targets);
  }

  setRejectedCallIds(callIds: Set<string>): void {
    this.mapper.setRejectedCallIds(callIds);
  }

  setApprovedCallIds(callIds: Set<string>): void {
    this.mapper.setApprovedCallIds(callIds);
  }

  async emitBaseline(): Promise<void> {
    for (const block of this.blocks) {
      const seq = this.nextSeq();
      await this.publish(this.envelope({ type: "block_set" as const, seq, block }) as AiWireEvent);
    }
    // A new attempt's baseline is saved at once: a stream that reloads the turn must not wait for the first model event.
    await this.maybeSnapshot();
  }

  async emitMessage(message: AiStoredMessage): Promise<void> {
    // A malformed call shows once its error result is saved, at the end of its response as in history.
    for (const op of this.mapper.storedMessage(message.message, message.createdAt)) await this.emitOp(op);
    const seq = this.nextSeq();
    await this.publish(this.envelope({ type: "message_saved" as const, seq, message }));
    await this.maybeSnapshot();
  }

  async emitTurnStarted(modelId: string): Promise<void> {
    const seq = this.nextSeq();
    await this.publish(
      this.envelope({ type: "turn_started" as const, seq, modelId, providerModel: "", blocks: this.blocks }) as AiWireEvent,
    );
  }

  async apply(event: OutboundEvent): Promise<void> {
    const ops = this.mapper.translate(event);
    if (ops.length > 0 && this.firstBlockMs === null) this.firstBlockMs = Date.now() - this.createdAt;
    for (const op of ops) await this.emitOp(op);
    await this.maybeSnapshot();
  }

  async applySteer(steer: AiTurnSteer): Promise<void> {
    await this.emitOp({
      type: "block_set",
      block: {
        id: steerMessageBlockId(steer.id),
        kind: "steer_message",
        steerId: steer.id,
        text: steer.text,
        status: "consumed",
      },
    });
    await this.emitOp({
      type: "block_set",
      block: { id: steerAppliedBlockId(steer.id), kind: "steer_applied", steerId: steer.id },
    });
    await this.maybeSnapshot();
  }

  /**
   * Shows requests a website approval let through on the call's block, and records them on its message before they go
   * out, so the chat keeps each receipt and its revoke action whether the call succeeds, fails, or the turn stops.
   */
  async reportWebsiteReceipts(callId: string, receipts: AiWebsiteReceipt[]): Promise<void> {
    if (!receipts.length) return;
    await recordAiWebsiteReceipts({ conversationId: this.conversationId, turnId: this.turnId, callId, receipts });
    const merged = this.mapper.addReceipts(callId, receipts);
    const block = this.blocks.find((block) => block.kind === "tool" && block.id === toolBlockId(callId));
    if (block?.kind !== "tool") return;
    await this.emitOp({ type: "block_set", block: { ...block, receipts: merged } });
    await this.maybeSnapshot();
  }

  async setApprovalRequest(callId: string, requestId: string, digest?: string): Promise<void> {
    const block = this.blocks.find((block) => block.kind === "tool" && block.callId === callId);
    if (block?.kind !== "tool" || !block.approval) return;
    await this.emitOp({ type: "block_set", block: { ...block, approval: { ...block.approval, requestId, digest } } });
    await this.maybeSnapshot();
  }

  async setToolReview(callId: string, review: AiStoredActionReview, presentation?: AiToolPresentation): Promise<void> {
    await this.emitOp(this.mapper.setTool(callId, { review, ...(presentation ? { presentation } : {}) }));
    await this.maybeSnapshot();
  }

  async setToolCheck(callId: string, check: AiActionCheck): Promise<void> {
    await this.emitOp(this.mapper.setTool(callId, { check, status: "running" }));
    await this.maybeSnapshot();
  }

  async reportToolResult(callId: string, result: unknown): Promise<void> {
    const block = this.blocks.find((block) => block.kind === "tool" && block.callId === callId);
    if (!block || block.kind !== "tool" || block.status !== "running") return;
    await this.emitOp(this.mapper.setTool(callId, { result }));
    await this.maybeSnapshot();
  }

  async reportToolProgress(callId: string, progress: string): Promise<void> {
    const block = this.blocks.find((block) => block.kind === "tool" && block.callId === callId);
    if (!block || block.kind !== "tool" || block.progress === progress) return;
    await this.emitOp({ type: "block_set", block: { ...block, progress } });
    await this.maybeSnapshot();
  }

  async applyCompaction(
    status: "running" | "completed" | "skipped" | "failed",
    result?: Extract<AiTurnBlock, { kind: "compaction" }>["result"],
  ): Promise<void> {
    await this.emitOp(this.mapper.compaction(status, result));
    await this.maybeSnapshot();
  }

  private async emitOp(op: BlockOp): Promise<void> {
    const seq = this.nextSeq();
    const event = this.envelope({ ...op, seq }) as AiWireEvent;
    this.blocks = applyWireEventToBlocks(this.blocks, event);
    this.snapshotDirty = true;
    await this.publish(event);
  }

  /**
   * Saves the live state at most once per interval. A change inside the interval is saved when it ends, even if no
   * event follows, so the saved state lags the live stream by at most one interval.
   */
  private async maybeSnapshot(): Promise<void> {
    if (!this.snapshotDirty) return;
    const wait = AI_LIVE_SNAPSHOT_INTERVAL_MS - (Date.now() - this.lastSnapshotAt);
    if (wait > 0) {
      // runtime-timer: saves the live state of a turn in flight; it ends with the turn.
      this.snapshotTimer ??= setTimeout(() => {
        this.snapshotTimer = undefined;
        void this.maybeSnapshot();
      }, wait);
      return;
    }
    await this.persistSnapshot();
  }

  async persistSnapshot(): Promise<void> {
    this.cancelSnapshotTimer();
    this.lastSnapshotAt = Date.now();
    this.snapshotDirty = false;
    const blocks = this.blocks;
    const seq = this.seq;
    this.saving = this.saving.then(() =>
      aiConversations
        .saveTurnLiveState({ conversationId: this.conversationId, turnId: this.turnId, leaseOwner: this.leaseOwner, blocks, seq })
        .then(() => undefined)
        .catch(() => undefined),
    );
    await this.saving;
  }

  /** Transient: says a model call is waiting to be retried. Snapshots never carry it. */
  async emitProviderRetry(previewedCallIds: readonly string[]): Promise<void> {
    // The retried call starts its arguments over; what the failed call had written so far goes.
    for (const op of this.mapper.retirePreviews(previewedCallIds)) await this.emitOp(op);
    const seq = this.nextSeq();
    await this.publish(this.envelope({ type: "provider_retry" as const, seq }));
    await this.maybeSnapshot();
  }

  async emitTurnFinished(status: "completed" | "failed" | "aborted", error: string | null): Promise<void> {
    const seq = this.nextSeq();
    await this.publish(this.envelope({ type: "turn_finished" as const, seq, status, error }) as AiWireEvent);
  }

  private publish(event: AiWireEvent): Promise<void> {
    return this.ordered(() => publishAiWireEvent(event).catch(() => undefined));
  }

  private cancelSnapshotTimer(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = undefined;
  }

  /**
   * Waits for every publish and save. The attempt ends here: a later save would overwrite what suspension or the next
   * attempt saved.
   */
  async flush(): Promise<void> {
    this.cancelSnapshotTimer();
    await Promise.all([this.chain, this.saving]);
  }
}

export const __aiExecutorTest = {
  guardToolStart,
  createChatSteering,
  indexConversationToolSource,
  StreamPipeline,
  createEventMapper,
  rebuildAttemptBaseline,
  rebuildBlocksFromMessages,
  toolRoundState,
  capabilityApprovalArgs,
};

/** Uses the operation already loaded for this call; approvals never add a registry dependency. */
function capabilityApprovalArgs(entry: AiCapabilityCatalogEntry | undefined, args: unknown, storedArgs?: unknown): unknown {
  // Startup migration normalizes existing app-wide approvals too; consume that same representation.
  // Fresh app-wide approvals keep the existing runtime contract.
  const migrated = storedArgs !== undefined && NormalizedCapabilityCallSchema.safeParse(storedArgs).success;
  return entry && (entry.operation.target !== undefined || entry.operation.refs !== undefined || migrated)
    ? capabilityCallFromTool(entry.appId, entry.operation, aiCapabilityArguments(entry.operation, args), entry.place)
    : args;
}
