import type {
  ContentPart,
  DoneReason,
  InboundEvent,
  Input,
  LoopAggregate,
  Message,
  Provider,
  SessionStore,
  Tool,
  ToolContext,
} from "@k2b/nessi";
import type { Usage } from "@k2b/nessi/ai";
import type { SQL } from "bun";
import type { z } from "zod";
import type { CapabilitySentenceField } from "../_internal/capability-sentences";
import type { BoundBlockView } from "../blocks/schema";
import type {
  CapabilityActionCallReview,
  CapabilityActionReviewPresentation,
  CapabilityActionSentences,
  CloudResourceRef,
} from "../contracts/capabilities";
import type { AccessSubject, RequestActor, RequestAuthority } from "../server";
import type { AiModelRequest, AiResolvedModelRef } from "../shared/ai-models";
import type { AiActionCheck, AiStoredActionReview } from "./action-review";
import type { AiToolUnavailableReason } from "./capabilities";
import type { AiLocalClient, AiLocalContext, AiLocalToolName } from "./local-tool-contracts";
import type { AiTurnBlock } from "./protocol";

/** Current reader-confirmed metadata for a recently sent resource. */
export type AiRecentResource = {
  ref: CloudResourceRef;
  context?: string;
  status?: string;
  title: string;
  icon?: string;
  href?: string;
  kind: string;
  preview?: string;
  appName: string;
  count: number;
};

export type AiRecentSentResourceRef = {
  ref: CloudResourceRef;
  count: number;
  lastSentAt: string;
  /** Internal UUID of the conversation that supplied this reference. */
  conversationId: string;
};

export const AI_MODEL_CAPABILITIES = ["tools", "vision", "transcription", "live-transcription"] as const;
export type AiModelCapability = (typeof AI_MODEL_CAPABILITIES)[number];

export const AI_IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"] as const;
export type AiImageMediaType = (typeof AI_IMAGE_MEDIA_TYPES)[number];
export const isAiImageMediaType = (value: string): value is AiImageMediaType =>
  AI_IMAGE_MEDIA_TYPES.some((mediaType) => mediaType === value);

export type AiProviderId =
  | "openai"
  | "openrouter"
  | "anthropic"
  | "mistral"
  | "gemini"
  | "ollama"
  | "vllm"
  | "vllm-realtime"
  | "openai-compatible";

export const AI_DATA_BOUNDARIES = ["hosted", "private", "restricted"] as const;
export type AiDataBoundary = (typeof AI_DATA_BOUNDARIES)[number];
/** @deprecated Use AiDataBoundary. */
export type AiDataPolicy = AiDataBoundary;

export type AiModelProfile = {
  /** Catalog model kind; absent on application-constructed legacy profiles. */
  kind?: import("../shared/ai-models").AiModel["kind"];
  id: string;
  label: string;
  modelId: string;
  providerId: string;
  variantLabel: string;
  description: string;
  icon: import("../shared/ai-models").AiModelIcon;
  showInPicker: boolean;
  provider: AiProviderId;
  model: string;
  enabled: boolean;
  capabilities: AiModelCapability[];
  dataBoundary: AiDataBoundary;
  baseURL?: string;
  contextWindow?: number;
  temperature?: number;
  maxOutputTokens?: number;
  /** Provider-reported maximum completion size; a bound for the automatic reasoning budget. */
  outputTokenLimit?: number;
  reasoningEffort?: string;
  extraBody?: Record<string, unknown>;
  /** Maximum deferred tools retained per conversation. Missing or <= 0 keeps all loaded tools. */
  maxLoadedTools?: number;
  /** Tool-using model rounds per chat turn. Missing or <= 0 is unlimited. */
  maxToolRounds?: number;
  pricing?: import("../shared/ai-costs").AiModelPricing;
  /** The accounting unit of the catalog prices, independent of any gateway charge. */
  priceUnit?: string;
};

export type AiUserContentPart = ContentPart;

export type AiSettingsErrorCode = "ai_disabled" | "ai_no_model" | "model_policy_mismatch";
export type AiSettingsError = { code: AiSettingsErrorCode; message: string; fields?: Record<string, string> };
export type AiSettingsState = {
  ok: true;
  enabled: boolean;
  assignments: import("../shared/ai-models").AiModelAssignment[];
  globalInstructions: string;
  localClientInstructions: string;
  compactionInstructions: string;
  maxToolResultChars: number;
  firecrawlConfigured: boolean;
  profiles: AiModelProfile[];
};

export type AiModelPolicy =
  | { kind: "platform-default"; allowedDataBoundaries?: AiDataBoundary[]; requiredCapabilities?: AiModelCapability[] }
  | { kind: "locked"; modelId: string; allowedDataBoundaries?: AiDataBoundary[]; requiredCapabilities?: AiModelCapability[] }
  | {
      kind: "selectable";
      allowedModelIds?: string[];
      allowedDataBoundaries?: AiDataBoundary[];
      requiredCapabilities?: AiModelCapability[];
    };

export type AiResolvedModel = {
  model: import("../shared/ai-models").AiResolvedModelRef;
  profile: AiModelProfile;
  provider: Provider;
};

/** A file that somebody attached to their draft. It belongs to this draft until the message is sent. */
export type AiDraftUpload = { id: string; name: string; mediaType: string; size: number };

export type AiDraftContentPart =
  | { type: "text"; text: string }
  | { type: "resource"; ref: CloudResourceRef; title?: string; icon?: string; href?: string; inline?: boolean }
  /** A file that is in the chat already. */
  | { type: "file"; path: string; mediaType: string; size: number; version: number; inline?: boolean }
  | ({ type: "upload" } & AiDraftUpload)
  /** A passage quoted from a message of this conversation; the server checks it and sets `from` when the turn is sent. */
  | { type: "quote"; messageId: string; from?: import("./quote-markers").AiQuoteSource; text: string };

export type AiConversationDraft = {
  content: AiDraftContentPart[];
  revision: number;
  updatedAt: string | null;
};

/** A send from the input: whose draft it is follows from `authority`, and `revision` is the version that they have seen. */
export type AiSubmittedDraft = { authority: RequestAuthority; revision: number };

export type AiConversationFieldSource = "default" | "auto" | "user";
export type AiConversationTitleSource = AiConversationFieldSource;
export type AiConversationRunStatus = "idle" | "queued" | "running" | "needs_attention" | "waiting_for_browser" | "failed";
export type AiConversationStatusFilter = Exclude<AiConversationRunStatus, "idle" | "queued" | "waiting_for_browser"> | "unread";

export type AiConversationPlace = { ref: CloudResourceRef; title: string };
export type AiConversationCounts = {
  unread: number;
  needsAttention: number;
  places: { total: number; unread: number; needsAttention: number };
  /** The person has archived chats, which every other count leaves out. */
  hasArchived: boolean;
};
export type AiConversationPlaceFilter = "none" | "any" | `${string}:${string}`;

export type AiConversation = {
  /** The owner’s place binding; absent or null for ordinary chats. */
  place?: AiConversationPlace | null;
  activity?: { completed: number; total: number; step: string | null; tool: string | null };
  todoPlan?: { seq: number; todos: import("./todo-contracts").AiTodoPlan["todos"] };
  id: string;
  shortId: string;
  title: string;
  /** Who set the current title — enrichment never overwrites a user-chosen title. */
  titleSource: AiConversationFieldSource;
  /** User-visible description. Kept fresh by the enrichment job until the user edits it. */
  description: string;
  /** Who wrote the current description — enrichment never overwrites a user-authored one. */
  descriptionSource: AiConversationFieldSource;
  /** AI-generated keywords for search. */
  keywords: string[];
  pinnedAt: string | null;
  archivedAt: string | null;
  /** null: automatic after seven days without use; false: explicitly active; true: finished. */
  done: boolean | null;
  isDone: boolean;
  lastUsedAt: string;
  runStatus: AiConversationRunStatus;
  /** Error from the latest turn when `runStatus` is `failed`. */
  runError: string | null;
  /** Public ID of the latest turn, which `runStatus` and `runError` describe; null before the first turn. */
  runTurnId?: string | null;
  unreadCompletion: boolean;
  /** Application that explicitly launched this chat through `launchAssistant`; null for direct Assistant chats. */
  launchedByAppId?: string | null;
  /** Immutable tool ceiling for this conversation; null means unrestricted discovery. */
  allowedTools?: string[] | null;
  createdAt: string;
  updatedAt: string;
};

export const AI_MESSAGE_FEEDBACK_REASONS = [
  "incorrect",
  "did_not_follow_request",
  "incomplete",
  "poor_tool_choice",
  "too_slow",
  "other",
] as const;
export type AiMessageFeedbackReason = (typeof AI_MESSAGE_FEEDBACK_REASONS)[number];

export type AiMessageFeedback = {
  rating: "up" | "down";
  reasons: AiMessageFeedbackReason[];
  comment: string | null;
  updatedAt: string;
};

export type AiEnrichmentRunStatus = "ok" | "failed" | "skipped";
export type AiEnrichmentTrigger = "scheduled" | "manual";

/** One recorded enrichment attempt for a conversation — user-visible in chat settings. */
export type AiEnrichmentRun = {
  id: string;
  conversationId: string;
  status: AiEnrichmentRunStatus;
  trigger: AiEnrichmentTrigger;
  modelId: string | null;
  /** nessi structured mode of the successful call: native | fallback | repair. */
  mode: string | null;
  durationMs: number | null;
  titleUpdated: boolean;
  keywordsCount: number;
  error: string | null;
  createdAt: string;
};

/** Current index state of one conversation, for the chat settings UI. */
export type AiEnrichmentStatus = {
  enrichedAt: string | null;
  /** Content changed since the last enrichment (or never enriched). */
  dirty: boolean;
  enrichFailCount: number;
  /** Current AI-generated search keywords. */
  keywords: string[];
};

/** One run as the administration of AI sees it. A private chat gives neither its title nor the text of an error. */
export type AiEnrichmentOverviewRun = AiEnrichmentRun & {
  conversationTitle: string | null;
};

export type AiEnrichmentOverview = {
  totalConversations: number;
  dirtyConversations: number;
  failedConversations: number;
  oldestDirtyAt: string | null;
  lastRunAt: string | null;
  avgDurationMs: number | null;
  failedRuns24h: number;
  totalRuns24h: number;
  errorRate24h: number;
  recentRuns: AiEnrichmentOverviewRun[];
};

export type AiEnrichmentCandidate = AiConversation & {
  /**
   * The conversation's updated_at exactly as stored (Postgres microsecond
   * precision, via ::text). Written back as enriched_at — the ISO `updatedAt`
   * field is millisecond-truncated and would leave the chat dirty forever.
   */
  dirtyAsOf: string;
  /** Consecutive failed enrichment attempts (drives the retry backoff). */
  enrichFailCount: number;
};

export type AiConversationPage = {
  items: AiConversation[];
  total: number;
  page: number;
  perPage: number;
  hasNext: boolean;
};

export type AiCodeOrigin = { codeId: string; title: string; runId: string; requestId: string; label: string };

export type AiAutomationTurnStop = { reason: "model_calls" | "input_tokens" | "output_tokens" };

/** Receipt-based snapshot at an authoring stop; deliberately contains no source or paths. */
export type AiCodeAuthoringStop = {
  reason: "model_calls" | "input_tokens" | "output_tokens" | "repeated_error";
  completedSteps: number;
  drafts: number;
  unchecked: number;
  untested: number;
  unsubmitted: number;
};

/** One row of a quote check: a message a quote names, one text part of a quoted answer, or an answer over the bound. */
export type AiQuoteSourceRow =
  | {
      part: "quoted";
      shortId: string;
      role: string;
      loopId: string | null;
      /** A user message whole; nothing for other roles. */
      message: Message | null;
      quotes?: import("./quote-markers").AiMessageQuote[];
      automation: boolean;
    }
  /** One text part of a quoted answer, in order; `key` is its turn, or the message itself outside a turn. */
  | { part: "answer"; key: string; seq: number; text: string }
  /** A quoted answer longer than `AI_MESSAGE_SEARCH_TEXT_MAX_CHARS`, whose text is not read. */
  | { part: "over"; key: string };

export type AiStoredMessage = {
  /** Personal composer hint, projected only for the person who triggered the latest completed answer. */
  suggestedNextMessage?: { text: string; dismissedAt: string | null };
  id: string;
  shortId: string;
  conversationId: string;
  seq: number;
  kind: "message" | "summary";
  message: Message;
  loopId: string | null;
  modelId: string | null;
  providerModel: string | null;
  usage: Usage | null;
  stopReason: string | null;
  loopAggregate: LoopAggregate | null;
  loopDoneReason: DoneReason | null;
  /**
   * Set once compaction archived this message out of the model context.
   * Archived messages stay visible in the chat; only the model stops seeing them.
   */
  compactedAt: string | null;
  /** UI metadata (e.g. how many messages a compaction summary replaced). */
  meta: {
    /** Server-bound result view; projected for readers, never persisted by the tool. */
    resultView?: BoundBlockView;
    resultChoice?: import("./choice-state").AiChoiceState;
    choice?: import("./choice-state").AiChoiceProvenance;
    resultForm?: import("./form-state").AiFormState;
    form?: import("./form-state").AiFormProvenance;
    /**
     * The person's answer to the form in this stored result. It stays with the form, so a retry that removes the later
     * messages never opens the form again. Readers get `resultForm` instead.
     */
    formAnswer?: import("./form-state").AiFormProvenance;
    /** Server-authored writer attribution, with links projected for the viewer. */
    origin?: import("./queue-contracts").AiMessageOrigin;
    /** This turn was interrupted by Send now; its history has no resume action. */
    queueInterrupted?: true;
    /** The key the sender chose for this message, used to confirm a local send. */
    sendKey?: string;
    codeAuthoringStop?: AiCodeAuthoringStop;
    automationTurnStop?: AiAutomationTurnStop;
    codeOrigin?: AiCodeOrigin;
    /**
     * Read projection only: the source data an automation or another chat sent with this message, apart from its
     * instruction. Data, never instructions; the stored message keeps both for the model.
     */
    sourceContext?: string;
    /** Passages this user message quotes, checked by the server against their messages; the only source of quotes. */
    quotes?: import("./quote-markers").AiMessageQuote[];
    /** Cloud's visible start of its one scoped automatic revision. */
    codeReviewStart?: { codeId: string; versionId: string };
    /** A Cloud-authored fact, never an instruction or an assistant answer. */
    codeDecision?: {
      codeId: string;
      versionId: string;
      number: number;
      outcome: "approved" | "changes_requested" | "rejected" | "activated";
      person: { id: string | null; name: string | null };
      anchor: string;
      /** Decision/action time, independent of delivery after a busy turn. */
      at?: string;
      nextRunAt?: string | null;
      /** Page presence reserves the handoff; names and links require a fresh authorized preview. */
      pageCount?: number;
    };
    modelRequest?: AiModelRequest;
    modelResolved?: AiResolvedModelRef;
    modelReplacement?: { kind: "model_replaced"; previousLabel: string; nextLabel: string };
    compactedCount?: number;
    /** Original user rows behind an intra-task summary. File bodies and turn-only model input stay out of metadata. */
    retainedSeqs?: number[];
    /** Session-local tool result handle. Provider call IDs can repeat in subsequent turns. */
    resultRef?: string;
    resultHidden?: boolean;
    todoPlan?: import("./todo-contracts").AiTodoPlan;
    steerId?: string;
    agentMessage?: {
      id: string;
      sourceChatId: string;
      sourceTurnId: string;
      sourceTitle: string;
      sourceHref?: string;
    };
    /** Server-authored writer attribution; grants no authority. */
    writerOrigin?: import("./chat-origin").AiChatOrigin;
    /** Immutable initiator retained when messages are copied. */
    turnTrigger?: import("./chat-origin").AiChatTurnTrigger;
    wakeupEvent?: import("./wakeup-contracts").AiWakeupEvent;
    chatDone?: import("./chat-done").AiChatDone;
    scheduledTask?: {
      reason?: { code: string; at: string; action?: string };
      /** Historical marker; the original stored text remains the display source. */
      reasonOnly?: true;
      stop?: { cause: "paused" | "deleted"; done: string[] };
      taskId: string;
      occurrenceId: string;
      scheduledFor: string;
      trigger: "scheduled" | "manual";
    };
    toolPresentations?: Record<string, AiToolPresentation>;
    toolReviews?: Record<string, AiStoredActionReview>;
    toolChecks?: Record<string, AiActionCheck>;
    toolInterimResults?: Record<string, unknown>;
    /** How the person decided an approval; `expired` when the turn ended while it still waited. */
    toolOutcomes?: Record<string, "rejected" | "approved" | "expired">;
    /** Requests a website approval let through, by tool call and then by `AiWebsiteReceipt.index`. */
    websiteReceipts?: Record<string, Record<string, { method: string; url: string }>>;
    /** Why the turn failed, on the last message of its loop. The chat words it in the reader's language. */
    turnError?: AiTurnError;
  } | null;
  /**
   * The rating of this answer. Its reasons and its comment belong to the person for whom the answer ran, and everybody else who
   * reads the chat gets them empty. Never enters model context.
   */
  feedback?: AiMessageFeedback | null;
  createdAt: string;
};

/** Lightweight navigation anchor for one user message in a long conversation. */
export type AiConversationTimelineEntry = {
  id: string;
  seq: number;
  loopId: string | null;
  modelReplacement?: { kind: "model_replaced"; previousLabel: string; nextLabel: string };
  userPreview: string;
  assistantPreview: string;
  isSteer: boolean;
  inputFileCount: number;
  outputFileCount: number;
  toolCount: number;
  createdAt: string;
};

/**
 * Why a turn failed, as a stable code. `limitMinutes` comes with `time_limit` when the turn had a run time limit.
 * Codes are never translated; clients word platform reasons, while hosts supply their own localized message.
 */
export type AiTurnErrorCode =
  | "model_unavailable"
  | "provider_stopped"
  | "tool_failed"
  | "quota_exhausted"
  | "automation_turn_limit"
  | "host_budget_limit"
  | "host_budget_unknown"
  | "host_budget_changed"
  | "host_budget_settled"
  | "host_rejected"
  | "context_full"
  | "time_limit"
  | "step_limit"
  | "capability_changed"
  | "wait_expired"
  | "interrupted"
  | "not_allowed"
  | "skill_unavailable"
  | "sender_refused"
  | "failed";

export type AiTurnError = {
  code: AiTurnErrorCode;
  limitMinutes?: number;
  /** Final localized explanation authored by the host for host_* failures, never provider diagnostics. */
  message?: string;
  /** The Skills of `skill_unavailable`, by the names the person's message shows; absent when it shows one without a name. */
  skills?: string[];
};

export type AiTurnStatus = "queued" | "running" | "waiting_for_action" | "completed" | "failed" | "aborted";

export type AiTurnSteerStatus = "pending" | "consumed" | "discarded";

export type AiTurnSteer = {
  id: string;
  conversationId: string;
  turnId: string;
  seq: number;
  clientRequestId: string;
  text: string;
  status: AiTurnSteerStatus;
  messageId: string | null;
  createdAt: string;
  consumedAt: string | null;
};

export type AiTurnSteerEnqueueResult =
  | { ok: true; steer: AiTurnSteer }
  | { ok: false; reason: "not_found" | "not_chat" | "not_active" | "forbidden" };

export type AiTurnCompletionResult = "completed" | "interrupted" | "pending_steering" | "waiting_for_client" | "lost";

export type AiTurnFinalizedEvent = {
  conversationId: string;
  turnId: string;
  status: "completed" | "failed" | "aborted";
  kind: AiTurnRunConfig["kind"] | null;
};

export type AiTurn = {
  codeOrigin?: AiCodeOrigin;
  deadline?: string | null;
  runBudgetMs?: number | null;
  cancelRequestedAt?: string | null;
  cancellationReason?: string | null;
  id: string;
  shortId: string;
  conversationId: string;
  status: AiTurnStatus;
  attempt: number;
  modelId: string | null;
  createdAt: string;
  completedAt: string | null;
  error: string | null;
};

export type AiPendingTurnAction =
  | {
      type: "approval_request";
      requestId?: string;
      digest?: string;
      turnId: string;
      conversationId: string;
      callId: string;
      name: string;
      args: unknown;
      message?: string;
      /** Stored review, including the declared ask reason for new-shape reviews. */
      review?: CapabilityActionReviewPresentation;
      /** Owning application, with its registry name in the turn's request locale. */
      app?: { id: string; name: string };
      /** The chat's current title, when known. */
      chatTitle?: string | null;
      /** Expiry of the platform approval request, as an ISO timestamp. */
      expiresAt?: string;
      allowAlways: boolean;
      /** Whether the approval can be remembered for this chat. */
      allowChat: boolean;
      /** The website origin a chat approval would allow, for an HTTP request a code run makes. */
      website?: string;
    }
  | {
      type: "frontend_tool";
      turnId: string;
      conversationId: string;
      callId: string;
      name: string;
      args: unknown;
      mode: AiFrontendToolMode;
    };

export type AiTurnAbortRequest =
  | { found: false }
  | {
      found: true;
      status: AiTurnStatus;
      /** True when no live lease exists — the caller must finalize the turn itself. */
      ownerless: boolean;
    };

export type AiPendingTurnActionRecord = {
  approvalId?: string;
  digest?: string;
  turnId: string;
  conversationId: string;
  callId: string;
  kind: "approval" | "custom_approval" | "client_tool";
  status: "pending" | "resolved" | "aborted";
  name: string;
  args: unknown;
  message?: string;
  review?: CapabilityActionReviewPresentation;
  approvalScope: string;
  allowAlways: boolean;
  /** Whether the approval can be remembered for this chat; defaults to `allowAlways`. */
  allowChat?: boolean;
  /** Remembered-approval name when it differs from `name`: the website or Action a code run asks for. */
  rememberToolName?: string;
  frontendMode?: AiFrontendToolMode;
  resolvedEvent: InboundEvent | null;
};

export type AiTurnToolSource = { kind: "none" } | { kind: "default"; appTools?: boolean };

export type AiClientToolId = "local_bash" | AiLocalToolName | "code_run" | "code_inspect" | "code_stop" | "code_export" | "code_secret";

export type AiSkillFileToolStat = {
  path: string;
  mediaType: string;
  size: number;
  updatedAt: string;
};

export type AiSkillFileToolContent = AiSkillFileToolStat & { bytes: Uint8Array };

/** Permission-checked, immutable loaded-skill snapshots mounted below /skills. */
export type AiSkillFileToolSource = {
  list: () => Promise<AiSkillFileToolStat[]>;
  read: (path: string) => Promise<AiSkillFileToolContent | null>;
};

export type AiConversationResourceRef = {
  ref: CloudResourceRef;
  context?: string | null;
  status?: string | null;
  title: string | null;
  preview: string | null;
  icon: string | null;
  href: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  sourceTurnId: string | null;
  sourceCallId: string | null;
};

export type AiConversationResourceObservation = {
  ref: CloudResourceRef;
  context?: string;
  status?: string;
  title?: string;
  preview?: string;
  icon?: string;
  href?: string;
};

export type AiConversationResourceOccurrence = AiConversationResourceRef & {
  chat: Pick<AiConversation, "shortId" | "title" | "updatedAt">;
};

/**
 * - `result`: something the assistant delivered with `present` (a file, `path` set, or a resource, `ref` set), or
 *   a chat visualization (neither set; `sourceCallId` names it).
 * - `web`: a page read with `web_extract`; `activity`: a web search, one entry per query.
 * - `resource`: a Cloud resource a tool call read, or one indexed without a call.
 * - `file`: a conversation file.
 */
export type AiConversationSourceKind = "result" | "web" | "file" | "resource" | "activity";

export type AiConversationSource = {
  context?: string | null;
  status?: string | null;
  kind: AiConversationSourceKind;
  key: string;
  title: string;
  preview: string | null;
  icon: string;
  href: string | null;
  path: string | null;
  mediaType: string | null;
  size: number | null;
  ref: CloudResourceRef | null;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  sourceTurnId: string | null;
  sourceCallId: string | null;
  /**
   * Chat position of the source: the assistant message that holds `sourceCallId`, otherwise the start of its turn.
   * Use it as the `message` link target; null when the turn is gone.
   */
  sourceMessageSeq: number | null;
};

export type AiConversationSourceObservation = {
  kind: "result" | "web" | "activity";
  key: string;
  title: string;
  /** For `result`, the delivered description; a new delivery always replaces it, also with none. */
  preview?: string;
  icon?: string;
  href?: string;
  /** The delivered Cloud resource of a `result`, for example an opened app. */
  ref?: CloudResourceRef;
};

export type AiConversationFileSnapshotEntry = {
  dictationRecordedAt?: string;
  path: string;
  size: number;
  mediaType: string;
  origin: "user" | "assistant";
  updatedAt: string;
  version?: number;
};

export type AiConversationFileSnapshot = {
  attached: AiConversationFileSnapshotEntry[];
  available: AiConversationFileSnapshotEntry[];
  total: number;
};

/** Read-only projection of retired routine transcripts. Never accepted for execution. */
type RetiredRoutineContext = {
  scheduledFor?: string;
  trigger?: "scheduled" | "manual";
  timezone?: string;
  stopDeliveredAt?: string;
  needsApproval?: { action: string };
  taskId: string;
  occurrenceId: string;
  context: Array<{ seq: number; kind: "message" | "summary"; message: Message }>;
};

export type AiChatTurnRunConfig = {
  /** The panel may bind a detail to this submission. Never rebind it from the next page. */
  currentView?: import("./current-view").AiBoundView;
  wakeup?: import("./wakeup-contracts").AiWakeupOccurrence;
  /** Platform-authorized subject, separate from an automation's actor identity. */
  accessSubject?: AccessSubject;
  /** Writer attribution, independent of the turn initiator and execution authority. */
  writerOrigin?: import("./chat-origin").AiChatOrigin;
  /** Immutable server-authored initiator. Absence never means a person initiated the turn. */
  turnTrigger?: import("./chat-origin").AiChatTurnTrigger;
  /** Source credential limits cannot be widened through another chat. */
  sourceRestricted?: true;
  /** Account-scoped send receipt on the existing queue, independent of personal authorship. */
  send?: { id: string; accountId: string; keyHash: string; requestHash: string };
  /** Server-owned technical limits and, for automation, the applicable spending accounts.
   * All attributed model attempts share it, including tool/vision requests. */
  inferenceBudget?: {
    modelProfileId?: string;
    automation?: import("./automation-budget").AiAutomationBudget;
    contextWindow?: number;
    maxOutputTokens?: number;
    /** All calls of the turn together; unknown output counts as the per-call ceiling. */
    outputTokens?: number;
    inputTokens: number;
    modelCalls: number;
    unknownInputTokens: number;
  };
  /** Trusted Core review entrypoint; the executor offers only the bounded Code tool set. */
  codeReview?: { codeId: string; versionId: string };
  /** Trusted host attribution; never grants tool authority. */
  codeOrigin?: AiCodeOrigin;
  /** Quotes the server checked for this turn's user message; stored as its `meta.quotes`. */
  quotes?: import("./quote-markers").AiMessageQuote[];
  background?: RetiredRoutineContext;
  selectedSkillIds?: string[];
  /** Server-owned marker for interactive Assistant chat: personal model selection and chat quotas. Model grants apply to every turn. */
  assistantChat?: true;
  /**
   * Server-owned marker: a person started this turn in a signed-in session (browser or Cloud app), not through `cld`, an API key,
   * a delegated account, or a schedule. Only such a turn uses website approvals.
   */
  signedInSession?: true;
  kind?: "chat";
  /** Server-authored first Query, admitted atomically with a person’s choice. */
  choiceCall?: import("./choices").AiChoiceCall;
  /** First app call from an issued form, committed with its human submission. Uses normal Action approval. */
  formCall?: import("./forms").AiFormCall;
  input: Input;
  /** Stable public ID exposed as runtime context, not instructions. */
  chatId?: string;
  actor?: RequestActor;
  /** Browser preferences retained for managed HTML self-tests. */
  theme?: "light" | "dark";
  timeZone?: string;
  /** Request locale persisted with the turn so async execution keeps the caller preference. */
  locale?: string;
  modelPolicy?: AiModelPolicy;
  model?: AiModelRequest;
  modelResolved?: AiResolvedModelRef;
  modelLabel?: string;
  modelReplacement?: { kind: "model_replaced"; previousLabel: string; nextLabel: string };
  /** Optional instructions that apply only to this turn. */
  systemPrompt?: string;
  files?: AiConversationFileSnapshot;
  /** Whether this turn's materialized tools can inspect referenced images. */
  canInspectAttachedImages?: boolean;
  clientToolIds?: AiClientToolId[];
  client?: AiLocalClient;
  localContext?: AiLocalContext;
  toolSource?: AiTurnToolSource;
  toolApprovalContext?: {
    actorUserId: string;
  };
  /** Historical routine binding; rejected for new execution. */
  mandate?: {
    id: string;
    revision: number;
  };
};

export type AiCompactionTurnRunConfig = {
  kind: "compact";
  actor?: RequestActor;
  modelPolicy?: AiModelPolicy;
  model?: AiModelRequest;
  modelResolved?: AiResolvedModelRef;
};

export type AiTurnRunConfig = AiChatTurnRunConfig | AiCompactionTurnRunConfig;

export type AiTurnClaim = {
  turn: AiTurn;
  runConfig: AiTurnRunConfig | null;
  /** Live blocks persisted by a previous attempt (continuation base), if any. */
  liveBlocks: AiTurnBlock[] | null;
  /** Highest wire seq of the previous attempt; the new attempt continues from here. */
  liveSeq: number;
};

export type AiTurnSweepAction = { conversationId: string; turnId: string };
/** A turn finalized by the sweep, with the wire coordinates for its turn_finished event. */
export type AiTurnFinalizedAction = AiTurnSweepAction & { attempt: number; seq: number };

export type AiTurnSweepResult = {
  /** Lease-expired or stale-queued turns that need (re-)enqueueing. */
  requeued: AiTurnSweepAction[];
  /** Turns finalized as failed (deadline exceeded); turn_finished must be published. */
  failed: (AiTurnFinalizedAction & { error: string })[];
  /** Turns finalized as aborted (cancel requested or waiting deadline); turn_finished must be published. */
  aborted: AiTurnFinalizedAction[];
};

/** A person without a request, for work that starts later or that continues after the request has ended. */
export type AiStoredPerson = { storedPersonId: string };

/**
 * Who asks for a chat: the authority of the request at hand, or a stored person. The one rule for chats
 * (`agents/chat-access.ts`) decides what they may do there.
 *
 * With a request, always pass its authority. Only the authority says whether the person acts themselves or a program acts for
 * them, and a service account asks only this way. A stored person gets what a program of this person gets.
 */
export type AiChatAsker = RequestAuthority | AiStoredPerson;

/** Who asks is never left out: without an asker nothing may mean "every chat". */
export type AiChatAskerInput = { asker: AiChatAsker };

/** A chat by its internal ID or by the short one that people see. */
export type AiChatReference = { conversationId: string; shortId?: never } | { conversationId?: never; shortId: string };

/**
 * The chat, or why there is none for the asker. `not_found` is the answer for a chat of somebody else and for one that does not
 * exist. `only_in_person`: it is their own private chat, which a program of theirs may only read.
 */
export type AiUsableConversation = { ok: true; conversation: AiConversation } | { ok: false; reason: "not_found" | "only_in_person" };

/**
 * The chats and what is in them.
 *
 * A function with an `asker` asks the one rule for chats itself. The comment beside it names the level that it needs: `read`,
 * `use` or `manage`. The caller never passes a level. For somebody below it the chat does not exist.
 *
 * All other functions ask nothing. Give them only the ID of a chat that one of the functions with an `asker` has returned for
 * the same asker: `getConversation()` before something is read, `getConversationToUse()` before something is written, answered,
 * started or stopped.
 */
export type AiConversationService = {
  /**
   * A new thread of an agent that the asker may use. An agent with private chats has one chat for each person: it is created
   * here or found. A service account has no chats. Refusals are `AiConversationCreationError`. Only Core can create an agent
   * for somebody who has none yet, so only Core calls this.
   */
  createConversation(
    input: AiChatAskerInput & {
      /** The public ID of the agent. Without it, the chat belongs to the default agent of the person for whom the request runs. */
      agentShortId?: string;
      /** Stable identity for one logical creation; replay never creates a replacement. */
      requestId?: string;
      /** An explicit user-owned title, preserved by first-message naming and enrichment. */
      title?: string;
      /** The title without `title`, such as the default in the request locale; a replay may differ in it. */
      defaultTitle?: string;
      description?: string;
      /** The first text in the input of the person who creates the chat; only somebody who acts themselves has one. */
      draft?: { authority: RequestAuthority | null; content: AiDraftContentPart[] };
      preloadTools?: string[];
      allowedTools?: string[];
      launchedByAppId?: string;
    },
  ): Promise<AiConversation>;
  /** `read`. Opening a place never creates a chat. */
  findPlaceConversation(input: AiChatAskerInput & { ref: CloudResourceRef }): Promise<AiConversation | null>;
  /**
   * A thread of the default agent of the person for whom the request runs. Called only for the first sent message; concurrent
   * calls reuse the active chat.
   */
  createPlaceConversation(
    input: AiChatAskerInput & {
      requestId?: string;
      place: AiConversationPlace;
    },
  ): Promise<AiConversation>;
  /** `use` */
  archivePlaceConversation(input: AiChatAskerInput & { conversationId: string; ref: CloudResourceRef }): Promise<boolean>;
  /** `use` at the source. The copy is a thread of the same agent. A private chat cannot be copied. */
  forkConversation(
    input: AiChatAskerInput & {
      sourceConversationId: string;
      throughSeq: number;
      title?: string;
      /** The person who copies the chat and acts themselves: their draft goes along. */
      draftOf?: RequestAuthority;
    },
  ): Promise<AiConversation>;
  /** `read`, and only the threads of the person's default agent, as in every list here. */
  listConversations(
    input: AiChatAskerInput & {
      search?: string;
      place?: AiConversationPlaceFilter;
      refs?: CloudResourceRef[];
      archived?: boolean;
      done?: boolean;
      status?: AiConversationStatusFilter;
      limit?: number;
    },
  ): Promise<AiConversation[]>;
  /** `read`. The open chats of the sidebar, pinned first, then the newest; at most `limit`, `AI_SIDEBAR_CONVERSATIONS_MAX` when not set. */
  listSidebarConversations(input: AiChatAskerInput & { place?: AiConversationPlaceFilter; limit?: number }): Promise<AiConversation[]>;
  /** `read` */
  listConversationsPage(
    input: AiChatAskerInput & {
      place?: AiConversationPlaceFilter;
      search?: string;
      archived?: boolean;
      done?: boolean;
      status?: AiConversationStatusFilter;
      page: number;
      perPage: number;
    },
  ): Promise<AiConversationPage>;
  /** `read`. The numbers of exactly the chats that the lists show. */
  getConversationCounts(input: AiChatAskerInput): Promise<AiConversationCounts>;
  /** `read` */
  getConversation(input: AiChatAskerInput & { conversationId: string }): Promise<AiConversation | null>;
  /** `read` */
  getConversationByShortId(input: AiChatAskerInput & { shortId: string; archived?: boolean }): Promise<AiConversation | null>;
  /** `use`. Ask this before something is written, answered, started or stopped in the chat. */
  getConversationToUse(input: AiChatAskerInput & AiChatReference & { archived?: boolean }): Promise<AiUsableConversation>;
  /**
   * Nobody asks here, so it returns every chat. Only for work of Cloud itself on a chat that it already holds, such as the
   * queue and a running turn. Never pass an ID that came with a request.
   */
  getConversationUnchecked(input: { conversationId: string }): Promise<AiConversation | null>;
  getLoadedTools(input: { conversationId: string }): Promise<string[]>;
  loadTools(input: {
    conversationId: string;
    names: string[];
    maxLoadedTools?: number;
  }): Promise<{ loaded: string[]; alreadyLoaded: string[]; evicted: string[] }>;
  indexConversationResources(input: {
    conversationId: string;
    turnId?: string;
    callId?: string;
    resources: AiConversationResourceObservation[];
  }): Promise<void>;
  listConversationResources(input: {
    conversationId: string;
    search?: string;
    before?: string;
    limit?: number;
  }): Promise<{ resources: AiConversationResourceRef[]; nextCursor?: string }>;
  /** `read` */
  listRecentSentResourceRefs(input: AiChatAskerInput): Promise<AiRecentSentResourceRef[]>;
  /** `read` */
  listUserConversationResources(
    input: AiChatAskerInput & {
      place?: AiConversationPlaceFilter;
      search?: string;
      before?: string;
      limit?: number;
    },
  ): Promise<{ resources: AiConversationResourceOccurrence[]; nextCursor?: string }>;
  indexConversationSource(input: {
    conversationId: string;
    turnId?: string;
    callId?: string;
    source: AiConversationSourceObservation;
  }): Promise<void>;
  listConversationSources(input: {
    conversationId: string;
    search?: string;
    before?: string;
    limit?: number;
    /** Only these kinds; all kinds when omitted. */
    kinds?: readonly AiConversationSourceKind[];
    /** Only resources a tool call read; leaves out resources indexed without a call. */
    observed?: boolean;
  }): Promise<{ sources: AiConversationSource[]; nextCursor?: string; total: number }>;
  /** `use` */
  updateConversationMetadata(
    input: AiChatAskerInput & {
      conversationId: string;
      title: string;
      description?: string;
      pinned?: boolean;
    },
  ): Promise<AiConversation | null>;
  /** `use` */
  setConversationPinned(input: AiChatAskerInput & { conversationId: string; pinned: boolean }): Promise<AiConversation | null>;
  /** `use` */
  setConversationDone(
    input: AiChatAskerInput & {
      conversationId: string;
      done: boolean | null;
    },
  ): Promise<{ ok: true; conversation: AiConversation } | { ok: false; reason: "not_found" | "active_turn" }>;
  /** `use`. Archiving only puts a chat away; its messages and files stay. A main chat cannot be put away (`AiMainChatKept`). */
  archiveConversation(input: AiChatAskerInput & { conversationId: string }): Promise<false | { discardedQueuedMessages: number }>;
  /** `use` */
  restoreConversation(input: AiChatAskerInput & { conversationId: string }): Promise<AiConversation | null>;
  /** `use`: a program that only reads a private chat does not mark it as seen for its person. */
  markConversationViewed(input: AiChatAskerInput & { conversationId: string }): Promise<boolean>;
  /**
   * Conversations whose content changed since the last enrichment (no active
   * turn, has messages, failure backoff elapsed). Oldest first. With
   * `conversationId` (manual reindex) the dirty and backoff checks are skipped.
   */
  listEnrichmentCandidates(input: { limit: number; conversationId?: string }): Promise<AiEnrichmentCandidate[]>;
  /**
   * Store enrichment results and clear the failure backoff. `dirtyAsOf` is the
   * candidate's exact scan-time updated_at (microsecond precision) — enriched_at
   * is set to it, so activity during the run keeps the chat dirty while an
   * unchanged chat becomes exactly clean (updated_at = enriched_at).
   * `description`/`title` are omitted when the current value is user-authored.
   */
  applyEnrichment(input: {
    conversationId: string;
    /** Internal rolling search projection; never replaces the user-visible description. */
    searchSummary: string;
    description?: string;
    keywords: string[];
    title?: string;
    dirtyAsOf: string;
  }): Promise<void>;
  /** Record a failed enrichment attempt — the candidate query backs the chat off exponentially. */
  markEnrichmentFailed(input: { conversationId: string }): Promise<void>;
  /** Append one run to the user-visible enrichment history (keeps the newest 20 per conversation). */
  recordEnrichmentRun(input: {
    conversationId: string;
    status: AiEnrichmentRunStatus;
    trigger: AiEnrichmentTrigger;
    modelId?: string;
    mode?: string;
    durationMs?: number;
    titleUpdated?: boolean;
    keywordsCount?: number;
    error?: string;
  }): Promise<void>;
  listEnrichmentRuns(input: { conversationId: string; limit?: number }): Promise<AiEnrichmentRun[]>;
  getEnrichmentStatus(input: { conversationId: string }): Promise<AiEnrichmentStatus | null>;
  getEnrichmentOverview(): Promise<AiEnrichmentOverview>;
  /** Chat history for humans: includes compacted messages, hides superseded summaries. */
  listMessages(input: { conversationId: string }): Promise<AiStoredMessage[]>;
  /** Minimal full-history context for issued Choices and Forms, independent of pagination and compaction. */
  listChoiceMessages(input: { conversationId: string; fromSeq?: number }): Promise<AiStoredMessage[]>;
  /**
   * Newest window of the human view for infinite scroll. `beforeSeq` pages
   * older history (exclusive). Whole seq groups are always returned together
   * (compaction can put several rows on one seq), so the cursor
   * `min(seq) of the page` never skips rows.
   */
  listMessagesPage(input: { conversationId: string; beforeSeq?: number; limit?: number }): Promise<{
    messages: AiStoredMessage[];
    hasMore: boolean;
  }>;
  searchConversationMessages(input: {
    conversationId: string;
    query: string;
    beforeSeq?: number;
    limit?: number;
  }): Promise<{ messages: AiStoredMessage[]; nextCursor?: string }>;
  /** Compact full-conversation index used by the long-chat turn navigator. */
  listConversationTimeline(input: { conversationId: string }): Promise<AiConversationTimelineEntry[]>;
  /** Model context: only active (non-compacted) messages — what the LLM sees. */
  listContextMessages(input: { conversationId: string }): Promise<AiStoredMessage[]>;
  copyMessages(input: { sourceConversationId: string; targetConversationId: string; throughSeq: number }): Promise<void>;
  truncateMessagesFrom(input: { conversationId: string; fromSeq: number }): Promise<void>;
  setLatestAssistantLoopAggregate(input: {
    conversationId: string;
    loopId?: string | null;
    aggregate: LoopAggregate;
    doneReason: DoneReason;
  }): Promise<void>;
  compactMessages(input: {
    conversationId: string;
    turnId?: string;
    checkpointSeq: number;
    leaseOwner?: string;
    retainedSeqs?: number[];
    summary: Message;
    modelId?: string | null;
  }): Promise<void>;
  /**
   * What quotes need of the messages they name: a quoted user message whole (bounded like any message), a quoted
   * answer as the text parts of its turn's messages when the answer stays within `AI_MESSAGE_SEARCH_TEXT_MAX_CHARS`.
   */
  listQuoteSources(input: { conversationId: string; messageIds: readonly string[] }): Promise<AiQuoteSourceRow[]>;
  listTurnMessages(input: {
    conversationId: string;
    loopId: string;
    includeCompacted?: boolean;
    limit?: number;
  }): Promise<AiStoredMessage[]>;
  /**
   * Rates an answer, or takes the rating back with `null`. An answer has one rating, which counts as the one of the person for
   * whom the answer ran. So nobody else may change it, also where several people use the chat.
   */
  setMessageFeedback(input: {
    conversationId: string;
    messageShortId: string;
    /** Who rates. */
    userId: string | null;
    feedback: Omit<AiMessageFeedback, "updatedAt"> | null;
  }): Promise<{ ok: true; feedback: AiMessageFeedback | null } | { ok: false; reason: "not_found" | "forbidden" }>;
  /**
   * Create a queued compaction turn. Chat turns must use submitChatTurn. Needs `use`, asked while the chat is locked, and throws
   * `AiChatGone` when the asker may not use it any more.
   */
  createCompactionTurn(
    input: AiChatAskerInput & { conversationId: string; modelId: string; runConfig: AiCompactionTurnRunConfig },
  ): Promise<AiTurn>;
  /** Persist the user message and create its turn in one transaction. */
  submitChatTurn(
    input: {
      /**
       * `use`, asked while the chat is locked: who sends. Throws `AiChatGone` when they may not use the chat any more. Without
       * it the chat is not asked about here, so the caller has to; a choice and a form are then refused.
       */
      asker?: AiChatAsker;
      choice?: import("./choices").AiChoiceSubmission;
      form?: import("./forms").AiFormSubmission;
      queuedMessageId?: string;
      /** Revision observed under the conversation lock by the queue dispatcher. */
      queuedMessageRevision?: string;
      conversationId: string;
      modelId: string;
      runConfig: AiChatTurnRunConfig;
      userMessage: Message;
      /** The message is the text in the input of this person: exactly this version leaves the draft with it. */
      draft?: AiSubmittedDraft;
      /**
       * Files of a draft that come into the chat with this message. The message names them by `aiUploadPath()` until then.
       * `authority` is the person whose draft it is; a message that waited carries its files itself and names nobody.
       */
      uploads?: { files: AiDraftUpload[]; authority?: RequestAuthority };
      /** The key the sender chose. A known one throws `AiMessageAlreadySent` and changes nothing. */
      sendKey?: import("./message-sends").AiMessageSend;
      /** Delete active messages with seq >= truncateFromSeq first (retry-in-place). */
      truncateFromSeq?: number;
      /**
       * The newest message that the retry knew. If the chat has gone on since, nothing is deleted: `chat_changed`. The
       * rest of the same answer and notes that another chat is done do not count.
       */
      newestSeenMessageId?: string;
      /** Resources introduced by this user message, indexed in the same transaction. */
      resources?: AiConversationResourceObservation[];
      /** Retry source whose immutable turn-file bytes are copied into the new turn. */
      retrySourceTurnId?: string;
      /** The person changed the retried text: the writer becomes the person. */
      retryEdited?: true;
    },
    db?: SQL,
  ): Promise<{ turn: AiTurn; message: AiStoredMessage }>;
  getTurnRunConfig(input: { conversationId: string; turnId: string }): Promise<AiTurnRunConfig | null>;
  getLatestTurn(input: { conversationId: string; kind?: AiTurnRunConfig["kind"] }): Promise<AiTurn | null>;
  getTurn(input: { conversationId: string; turnId: string }): Promise<AiTurn | null>;
  getTurnByShortId(input: { conversationId: string; shortId: string }): Promise<AiTurn | null>;
  getActiveTurn(input: { conversationId: string }): Promise<{
    turn: AiTurn;
    liveBlocks: AiTurnBlock[];
    liveSeq: number;
    /** Time spent waiting for answered user actions. */
    actionWaitMs: number;
    /** Start of the oldest unanswered user action, if the turn waits now. */
    waitingSince: string | null;
  } | null>;
  /**
   * Claim a turn attempt. Increments attempt and takes the lease atomically.
   * `from: "queue"` claims queued or lease-expired running turns; `from: "waiting"`
   * claims a suspended turn only when its currently awaiting action was resolved.
   * Normal action continuations do not consume the recovery-attempt budget.
   */
  claimTurn(input: {
    conversationId: string;
    turnId: string;
    leaseOwner: string;
    leaseMs: number;
    from: "queue" | "waiting";
    maxAttempts: number;
    runBudgetMs: number;
  }): Promise<AiTurnClaim | null>;
  heartbeatTurn(input: {
    conversationId: string;
    turnId: string;
    leaseOwner: string;
    leaseMs: number;
    drainingInterruption?: boolean;
  }): Promise<boolean>;
  /** Release the worker: persist live state, drop the lease, park the turn until its actions resolve. */
  suspendTurn(input: {
    conversationId: string;
    turnId: string;
    leaseOwner: string;
    blocks: AiTurnBlock[];
    seq: number;
    waitingBudgetMs: number;
  }): Promise<boolean>;
  saveTurnLiveState(input: {
    conversationId: string;
    turnId: string;
    leaseOwner: string;
    blocks: AiTurnBlock[];
    seq: number;
  }): Promise<boolean>;
  /** Record an abort wish. The caller finalizes ownerless turns itself. */
  requestTurnAbort(
    input: { conversationId: string; turnId: string; reason?: string },
    options?: { db: import("bun").SQL },
  ): Promise<AiTurnAbortRequest>;
  completeTurn(input: {
    conversationId: string;
    turnId: string;
    status: "completed" | "failed" | "aborted";
    /** The reason a person reads, such as in `runError`; never raw provider text. */
    error?: string | null;
    /** Recorded on the turn's last message so its history shows why it failed. */
    turnError?: AiTurnError | null;
    /** When set, only the lease owner may finalize; otherwise only ownerless turns are finalized. */
    leaseOwner?: string;
  }): Promise<AiTurnCompletionResult>;
  /** Periodic maintenance: requeue lost turns, fail exhausted/over-budget turns, abort stale waits. */
  sweepTurns(input?: { limit?: number; maxAttempts?: number }): Promise<AiTurnSweepResult>;
  savePendingTurnAction(input: AiPendingTurnActionRecord): Promise<boolean>;
  listPendingTurnActions(input: { conversationId: string; turnId: string }): Promise<AiPendingTurnAction[]>;
  getPendingTurnAction(input: { conversationId: string; turnId: string; callId: string }): Promise<AiPendingTurnActionRecord | null>;
  /** `use`, and the asker is the person whom the approval asks. */
  findPendingTurnActionByApproval(input: AiChatAskerInput & { approvalId: string }): Promise<AiPendingTurnActionRecord | null>;
  listPendingActionRecords(input: { conversationId: string; turnId: string }): Promise<AiPendingTurnActionRecord[]>;
  /** The reviews Cloud stored with a turn's tool calls, keyed by call ID; the newest message wins. */
  listTurnToolReviews(input: { conversationId: string; turnId: string }): Promise<Map<string, AiStoredActionReview>>;
  listResolvedPendingActions(input: { conversationId: string; turnId: string }): Promise<AiPendingTurnActionRecord[]>;
  resolvePendingTurnAction(input: {
    conversationId: string;
    turnId: string;
    callId: string;
    event: InboundEvent;
    /** Whether the answer comes from a person's signed-in session; otherwise a tool result restricts the turn. */
    signedInSession: boolean;
  }): Promise<AiPendingTurnActionRecord | null>;
  markPendingTurnActionConsumedInline(input: { conversationId: string; turnId: string; callId: string }): Promise<void>;
  clearPendingTurnActions(input: { conversationId: string; turnId: string }): Promise<void>;
  enqueueTurnSteer(input: {
    conversationId: string;
    turnId: string;
    clientRequestId: string;
    text: string;
    /** Whether the text comes from a person's signed-in session; otherwise it restricts the turn. */
    signedInSession: boolean;
    /** Who adds the text; the steer runs with the turn's own actor. */
    actor: RequestActor;
  }): Promise<AiTurnSteerEnqueueResult>;
  listTurnSteers(input: { conversationId: string; turnId: string }): Promise<AiTurnSteer[]>;
  /** Atomically make pending steers visible to the model and return them in order. */
  takePendingTurnSteers(input: { conversationId: string; turnId: string; leaseOwner: string }): Promise<AiTurnSteer[]>;
  createSessionStore(input: {
    /** Called after a durable append, for incremental usage/history projection. */
    onMessage?: (message: AiStoredMessage) => Promise<void>;
    conversationId: string;
    modelId?: string | null;
    turnId?: string | null;
    leaseOwner?: string | null;
    /** Read only for the terminal assistant append, persisted with the message. */
    codeAuthoringStop?: () => AiCodeAuthoringStop | null;
    automationTurnStop?: () => AiAutomationTurnStop | null;
    /** Ephemeral provider input for this turn; user-message persistence remains reference-only. */
    turnInput?: Input;
    /** Mutable snapshot map read only when an assistant tool-call message is persisted. */
    toolPresentations?: ReadonlyMap<string, AiToolPresentation>;
    /** Mutable call-id set read only when a rejected tool result is persisted. */
    rejectedToolCallIds?: ReadonlySet<string>;
    /** Mutable call-id set read only when the result of a call the user approved is persisted. */
    approvedToolCallIds?: ReadonlySet<string>;
  }): SessionStore;
};

export type AiAccessResult<TAccess = unknown> = {
  allowed: boolean;
  data?: TAccess;
  reason?: string;
};

export type AiToolApprovalPolicy = "never" | "once" | "always" | { kind: "user-configurable"; default: "once" | "always"; scope?: string };

/**
 * What a server tool asks a person to approve when the approval can be remembered: a website or an Action, not the
 * tool itself. A target can always be remembered for its chat.
 */
export type AiApprovalTarget = {
  toolName: string;
  approvalScope: string;
  /** Whether the person may also remember it everywhere. */
  always: boolean;
};

/**
 * A request a remembered website approval let through without asking. The chat shows it with its full URL and a revoke
 * action; `index` orders the receipts of one tool call, and a receipt reported again with the same index replaces it.
 */
export type AiWebsiteReceipt = { index: number; method: string; url: string };

export type AiFrontendToolMode = "client" | "client_view" | "client_interaction";

/** What load_tools reports; `call` is the name to call a loaded tool by. */
export type AiLoadToolsResult = {
  loaded: { name: string; call: string }[];
  alreadyLoaded: { name: string; call: string }[];
  unavailable: { name: string; reason: AiToolUnavailableReason }[];
  evicted: string[];
};

export type AiCapabilityToolPresentation = {
  kind: "capability";
  appId: string;
  appName: string;
  appIcon: string;
  appAccent?: string;
  title: string;
  capabilityKind: "query" | "action";
  /** Trusted historical place binding used to reject a revoked pending call on resume. */
  place?: CloudResourceRef;
  /** Queries: what a finished call did, in the locale of the turn, when the app gives a past form. */
  doneTitle?: string;
  /** Actions: the app's sentences in the locale of the turn, worded for each call by the chat. */
  sentences?: CapabilityActionSentences;
  /** Actions: field formats for the sentences and labelled fields for the generic sentence, in schema order. */
  fields?: CapabilitySentenceField[];
  /** Actions: Cloud offered the model `approvalReason` for this call, so the chat may show it as the model's reason. */
  approvalReason?: true;
};

export type AiToolPresentation = AiCapabilityToolPresentation;

export type AiToolDefinition<TInput extends z.ZodType = z.ZodType, TOutput extends z.ZodType = z.ZodType> = {
  name: string;
  /** Stable identity when the callable name is provider-encoded. */
  canonicalName?: string;
  description: string;
  inputSchema: TInput;
  outputSchema: TOutput;
  approval: AiToolApprovalPolicy;
  /** Per-tool execution timeout enforced by nessi. */
  timeoutMs?: number;
  /** The tool only reads, so nessi may run its calls together with the neighbouring read calls of one answer. */
  readOnly?: true;
  /** One-line "when to use" hint listed in the system prompt's Tools section. Tools without a hint are not listed. */
  promptHint?: string;
  /** Optional compact representation sent to providers in later loops. The full result remains persisted and visible. */
  toHistoricalResult?: (context: { input: z.infer<TInput>; output: z.infer<TOutput>; callId: string }) => unknown | Promise<unknown>;
  /**
   * Top-level string arguments the chat shows while the model still writes them, such as a file's path and content.
   * The step receives them a few times per second, each cut to its last few kilobytes; the complete arguments replace
   * them when the call is written out, and a call that is cut off disappears. Never list arguments that can hold secrets.
   */
  streamArgs?: readonly string[];
};

export type AiToolRuntime<TInput extends z.ZodType = z.ZodType, TOutput extends z.ZodType = z.ZodType> =
  | {
      location: "server";
      def: AiToolDefinition<TInput, TOutput>;
      run(
        input: z.infer<TInput>,
        ctx: ToolContext & {
          actor: RequestActor;
          /** Current verified turn authority; absent callers cannot read app resources. */
          authority?: RequestAuthority;
          conversationId?: string;
          turnId?: string;
          attachedFilePaths?: ReadonlySet<string>;
          localToolsEnabled?: boolean;
          allowedDataBoundaries?: AiDataBoundary[];
          skillFiles?: AiSkillFileToolSource;
          selectedModel?: AiResolvedModel;
          locale?: string;
          timeZone?: string;
          /** Localized short status; never include payloads or secrets. */
          reportProgress?: (message: string) => Promise<void>;
          /** A validated result snapshot while a server tool is still running. */
          reportResult?: (result: z.infer<TOutput>) => Promise<void>;
          /** Asks like `requestApproval`, and lets the person remember the approval of `target`. */
          requestApprovalFor?: (message: string, target: AiApprovalTarget, review?: CapabilityActionCallReview) => Promise<boolean>;
          /** Relays a decision for an effect another platform component consumes and executes. */
          requestRelayedApproval?: (message: string, options: { approvalId?: string; target?: AiApprovalTarget }) => Promise<boolean>;
          /** Shows requests a website approval let through as they go out, so the chat keeps them whatever the outcome. */
          reportWebsiteReceipts?: (receipts: AiWebsiteReceipt[]) => Promise<void>;
          /** Loads tools for the next model turn under the same rules as load_tools; absent where a turn has no tool discovery. */
          loadTools?: (names: readonly string[]) => Promise<AiLoadToolsResult>;
        },
      ): Promise<z.infer<TOutput>>;
    }
  | {
      location: AiFrontendToolMode;
      def: AiToolDefinition<TInput, TOutput>;
    };

export type AiRuntimeTool = Tool | AiToolRuntime;
