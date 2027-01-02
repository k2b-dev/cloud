import type {
  AiConversation,
  AiConversationPage,
  AiConversationResourceOccurrence,
  AiConversationResourceRef,
  AiConversationSource,
  AiConversationStatusFilter,
  AiEnrichmentRun,
  AiEnrichmentStatus,
  AiFileStat,
  AiMemory,
  AiMemoryKind,
  AiMemoryLearningRunPage,
  AiMemoryPriority,
  AiRecentResource,
  AiRoutes,
  AiSkill,
  AiSkillAccess,
  AiSkillExtraFrontmatter,
  AiSkillReferenceInput,
  AiSkillSummary,
  AiSkillsRoutes,
  AiUserPrefs,
} from "@k2b/cloud/ai";
import { coreClient } from "@k2b/cloud/clients/core";
import { AuthenticatedPrincipalSchema } from "@k2b/cloud/contracts";
import type { AssistantSidebarPreview } from "../sidebar-preview";

type AiEditableMemoryKind = Exclude<AiMemoryKind, "workflow">;

import { api } from "@k2b/cloud/browser";
import type { AssistantChatContextSnapshot } from "../chat-context";
import type { ChatWorkspaceSnapshot, SaveChatWorkspaceInput, SaveChatWorkspaceResult } from "../chat-workspace";
import type { AssistantProjectContextSnapshot } from "../project-context";
import type { AssistantSidebarSnapshot } from "../sidebar";
import type { ApiType } from ".";

const client = api.create<AiRoutes>({ baseUrl: "/api/ai" });
const assistantClient = api.create<ApiType>({ baseUrl: "/api/assistant" });
const skillsClient = api.create<AiSkillsRoutes>({ baseUrl: "/api/ai/skills" });

export type AssistantSkillFields = {
  name: string;
  description: string;
  instructions: string;
  extraFrontmatter?: AiSkillExtraFrontmatter;
  references?: AiSkillReferenceInput[];
};

const readError = async (response: Pick<Response, "json">, fallback: string): Promise<string> => {
  const body = await response.json().catch(() => null);
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : fallback;
};

/** A refused request with the server's stable code, so a page can say why in its own words and language. */
export class AssistantApiError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
  }
}

const readFailure = async (response: Pick<Response, "json">, fallback: string) => {
  const body: unknown = await response.json().catch(() => null);
  const field = (name: "message" | "code") => {
    const value: unknown = body && typeof body === "object" ? Reflect.get(body, name) : null;
    return typeof value === "string" ? value : null;
  };
  return new AssistantApiError(field("message") ?? fallback, field("code"));
};

/** Typed conversation-management facade used by the Assistant UI. */
export const assistantApi = {
  /** What Gustav may do without asking again (Core's remembered approvals). */
  listApprovalPreferences: async () => {
    const response = await coreClient.ai["approval-preferences"].$get({ query: {} });
    if (!response.ok) throw new Error(await readError(response, "Failed to load remembered approvals"));
    return (await response.json()).approvals;
  },
  revokeApprovalPreference: async (preferenceId: string): Promise<void> => {
    const response = await coreClient.ai["approval-preferences"][":preferenceId"].$delete({ param: { preferenceId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to revoke approval"));
  },
  /** Core's AI status: the models the person may use and whether the OpenAI-compatible API is on; null when unread. */
  getAiStatus: async () => {
    const response = await coreClient.ai.status.$get();
    return response.ok ? response.json() : null;
  },
  /** The person's service accounts that may use their AI models through the gateway. */
  listGatewayAccess: async (signal?: AbortSignal) => {
    const response = await client.gateway.access.$get({}, { init: { signal } });
    if (!response.ok) throw await readFailure(response, "Failed to load the AI gateway");
    return (await response.json()).access;
  },
  grantGatewayAccess: async (serviceAccountId: string) => {
    const response = await client.gateway.access.$post({
      json: { principal: { type: "service_account", serviceAccountId }, permission: "read" },
    });
    if (!response.ok) throw await readFailure(response, "Failed to add the service account");
    return (await response.json()).access;
  },
  revokeGatewayAccess: async (accessId: string): Promise<void> => {
    const response = await client.gateway.access[":accessId"].$delete({ param: { accessId } });
    if (!response.ok) throw await readFailure(response, "Failed to remove the service account");
  },
  listChatFiles: async (conversationId: string, signal?: AbortSignal) => {
    const response = await client.conversations[":conversationId"].files.$get(
      { param: { conversationId }, query: {} },
      { init: { signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load files"));
    return (await response.json()).files;
  },
  assignProject: async (conversationId: string, projectId: string) => {
    const response = await client.conversations[":conversationId"].project.$put({
      param: { conversationId },
      json: { projectId, onlyUnassigned: true },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to assign Project"));
    return response.json();
  },
  quotas: async (signal?: AbortSignal): Promise<import("@k2b/cloud/shared").AiChatQuotaSnapshot> => {
    const response = await client.quotas.$get({}, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load allowances"));
    return response.json();
  },
  projectSkills: async (projectId: string, page = 1, q = "", available = false, signal?: AbortSignal) => {
    const response = await skillsClient["project-links"][":projectId"].$get(
      { param: { projectId }, query: { page: String(page), q, available: available ? "true" : "false" } },
      { init: { signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Could not load Skills."));
    return response.json();
  },
  linkedSkillProjects: async (skillId: string) => {
    const response = await skillsClient[":skillId"].projects.$get({ param: { skillId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load skill access"));
    return (await response.json()).projects;
  },
  linkSkillProject: async (skillId: string, projectId: string, linked: boolean) => {
    const response = await skillsClient[":skillId"].projects[":projectId"].$put({ param: { skillId, projectId }, json: { linked } });
    if (!response.ok) throw new Error(await readError(response, "Could not update Project skills."));
    return response.json();
  },
  listSkills: async (signal?: AbortSignal, query?: string): Promise<AiSkillSummary[]> => {
    const response = await skillsClient.index.$get({ query: query === undefined ? {} : { q: query } }, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load skills"));
    return (await response.json()).skills;
  },

  findSkillsByName: async (name: string, signal?: AbortSignal): Promise<AiSkillSummary[]> => {
    const response = await skillsClient.index.$get({ query: { name } }, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load skills"));
    return (await response.json()).skills;
  },

  getSkill: async (skillId: string): Promise<AiSkill> => {
    const response = await skillsClient[":skillId"].$get({ param: { skillId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load skill"));
    return (await response.json()).skill;
  },

  createSkill: async (input: AssistantSkillFields): Promise<AiSkill> => {
    const response = await skillsClient.index.$post({
      json: { ...input, extraFrontmatter: input.extraFrontmatter ?? {}, references: input.references ?? [] },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to create skill"));
    return (await response.json()).skill;
  },

  updateSkill: async (skillId: string, expectedRevision: number, input: AssistantSkillFields): Promise<AiSkill> => {
    const response = await skillsClient[":skillId"].$put({
      param: { skillId },
      json: { ...input, expectedRevision, extraFrontmatter: input.extraFrontmatter ?? {}, references: input.references ?? [] },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to save skill"));
    return (await response.json()).skill;
  },

  deleteSkill: async (skillId: string): Promise<void> => {
    const response = await skillsClient[":skillId"].$delete({ param: { skillId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to delete skill"));
  },

  setSkillEnabled: async (skillId: string, enabled: boolean): Promise<void> => {
    const response = await skillsClient[":skillId"].enabled.$put({ param: { skillId }, json: { enabled } });
    if (!response.ok) throw new Error(await readError(response, "Failed to update skill preference"));
  },

  listSkillAccess: async (skillId: string): Promise<AiSkillAccess[]> => {
    const response = await skillsClient[":skillId"].access.$get({ param: { skillId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load skill access"));
    return (await response.json()).access;
  },

  grantSkillAccess: async (
    skillId: string,
    principal: AiSkillAccess["principal"],
    permission: AiSkillAccess["permission"],
  ): Promise<AiSkillAccess> => {
    const response = await skillsClient[":skillId"].access.$post({
      param: { skillId },
      json: { principal: AuthenticatedPrincipalSchema.parse(principal), permission },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to share skill"));
    return (await response.json()).access;
  },

  updateSkillAccess: async (skillId: string, accessId: string, permission: AiSkillAccess["permission"]): Promise<void> => {
    const response = await skillsClient[":skillId"].access[":accessId"].$patch({
      param: { skillId, accessId },
      json: { permission },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to update skill access"));
  },

  revokeSkillAccess: async (skillId: string, accessId: string): Promise<void> => {
    const response = await skillsClient[":skillId"].access[":accessId"].$delete({ param: { skillId, accessId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to revoke skill access"));
  },

  loadQueuedMessages: async (conversationId: string, signal?: AbortSignal) => {
    const response = await client.conversations[":conversationId"].queue.$get({ param: { conversationId } }, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load queued messages"));
    return response.json();
  },
  /**
   * For "Edit", Cloud moves the message into the draft of this revision and answers with that draft. It keeps both as
   * they are if the draft has changed since, or a file of the message.
   */
  cancelQueuedMessage: async (conversationId: string, messageId: string, edit?: { draftRevision: number }) => {
    const response = await client.conversations[":conversationId"].queue[":messageId"].$delete({
      param: { conversationId, messageId },
      query: edit ? { for: "edit", draftRevision: String(edit.draftRevision) } : {},
    });
    if (response.ok) return (await response.json()).draft;
    // Only a refusal carries words for the person; a gateway that lost the answer says nothing about the entry.
    if (response.status < 500) throw await readFailure(response, "Failed to remove queued message");
    throw new Error("Failed to remove queued message");
  },
  /**
   * Stops the running turn and starts one with this queued message. The entry ID keeps a repeated press from sending
   * twice; an uncertain outcome is reconciled by reading the queue again.
   */
  sendQueuedMessageNow: async (conversationId: string, messageId: string) => {
    const response = await client.conversations[":conversationId"].queue[":messageId"]["send-now"].$post({
      param: { conversationId, messageId },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to send queued message"));
    return response.json();
  },
  /** What became of an entry whose "Send now" or removal got no clear answer; `null` when Cloud does not know it. */
  queuedMessageSendReceipt: async (conversationId: string, messageId: string) => {
    const response = await client.conversations[":conversationId"].queue[":messageId"]["send-now"].$get({
      param: { conversationId, messageId },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(await readError(response, "Failed to check queued message"));
    return response.json();
  },
  loadSidebar: async (signal?: AbortSignal): Promise<AssistantSidebarSnapshot> => {
    const response = await assistantClient.workspace.sidebar.$get({}, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load Assistant navigation"));
    return (await response.json()) as AssistantSidebarSnapshot;
  },

  loadSidebarPreview: async (conversationId: string, signal?: AbortSignal): Promise<AssistantSidebarPreview> => {
    const response = await assistantClient.workspace.conversations[":conversationId"].preview.$get(
      { param: { conversationId } },
      { init: { signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat details"));
    return response.json();
  },

  /** `null` when the chat no longer exists for the viewer: it has no context, and its chat shows why. */
  loadChatContext: async (conversationId: string, signal?: AbortSignal): Promise<AssistantChatContextSnapshot | null> => {
    const response = await assistantClient.workspace.conversations[":conversationId"].context.$get(
      { param: { conversationId } },
      { init: { signal } },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat context"));
    return (await response.json()) as AssistantChatContextSnapshot;
  },

  loadProjectContext: async (projectId: string, signal?: AbortSignal): Promise<AssistantProjectContextSnapshot> => {
    const response = await assistantClient.workspace.projects[":projectId"].context.$get({ param: { projectId } }, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load Project context"));
    return (await response.json()) as AssistantProjectContextSnapshot;
  },

  getConversationCounts: async (signal?: AbortSignal): Promise<import("@k2b/cloud/ai").AiConversationCounts> => {
    const response = await client.conversations.counts.$get({}, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat counts"));
    return response.json();
  },

  listConversations: async (input: {
    q?: string;
    place?: import("@k2b/cloud/ai").AiConversationPlaceFilter;
    limit?: number;
    archived?: boolean;
    done?: boolean;
    status?: AiConversationStatusFilter;
    projectId?: string;
    unassigned?: boolean;
    signal?: AbortSignal;
  }): Promise<AiConversation[]> => {
    const response = await client.conversations.$get(
      {
        query: {
          q: input.q,
          place: input.place,
          limit: input.limit ? String(input.limit) : undefined,
          archived: input.archived ? "true" : undefined,
          done: input.done === undefined ? undefined : input.done ? "true" : "false",
          status: input.status,
          projectId: input.projectId,
          unassigned: input.unassigned ? "true" : undefined,
        },
      },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to search chats"));
    return response.json();
  },

  listConversationsPage: async (input: {
    q?: string;
    place?: import("@k2b/cloud/ai").AiConversationPlaceFilter;
    page: number;
    perPage?: number;
    archived?: boolean;
    done?: boolean;
    status?: AiConversationStatusFilter;
    projectId?: string;
    unassigned?: boolean;
    signal?: AbortSignal;
  }): Promise<AiConversationPage> => {
    const response = await client.conversations.page.$get(
      {
        query: {
          q: input.q,
          place: input.place,
          page: String(input.page),
          perPage: String(input.perPage ?? 20),
          archived: input.archived ? "true" : undefined,
          done: input.done === undefined ? undefined : input.done ? "true" : "false",
          status: input.status,
          projectId: input.projectId,
          unassigned: input.unassigned ? "true" : undefined,
        },
      },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load chats"));
    return response.json();
  },

  listRecentResources: async (signal?: AbortSignal): Promise<AiRecentResource[]> => {
    const response = await client.resources.recent.$get({}, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load recent resources"));
    return (await response.json()).resources;
  },

  listConversationResources: async (input: {
    conversationId: string;
    q?: string;
    cursor?: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<{ resources: AiConversationResourceRef[]; nextCursor?: string }> => {
    const response = await client.conversations[":conversationId"].resources.$get(
      {
        param: { conversationId: input.conversationId },
        query: { q: input.q, cursor: input.cursor, limit: input.limit ? String(input.limit) : undefined },
      },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat resources"));
    return response.json();
  },

  getChatTabs: async (conversationId: string): Promise<ChatWorkspaceSnapshot> => {
    const response = await assistantClient.workspace.conversations[":conversationId"].tabs.$get({ param: { conversationId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat tabs"));
    return response.json();
  },

  saveChatTabs: async (conversationId: string, body: SaveChatWorkspaceInput): Promise<SaveChatWorkspaceResult> => {
    const response = await assistantClient.workspace.conversations[":conversationId"].tabs.$put({
      param: { conversationId },
      json: body,
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to save chat tabs"));
    return response.json();
  },

  /** One page of a chat's sources, with apps as the viewer may see them: unreadable apps left out, current titles. */
  listConversationSources: async (input: {
    conversationId: string;
    q?: string;
    cursor?: string;
    limit?: number;
    /** Only these kinds; all kinds when omitted. */
    kinds?: readonly AiConversationSource["kind"][];
    /** Leave out resources indexed as Project context without a tool call. */
    observed?: boolean;
    signal?: AbortSignal;
  }): Promise<{ sources: AiConversationSource[]; nextCursor?: string; total: number }> => {
    const response = await assistantClient.workspace.conversations[":conversationId"].sources.$get(
      {
        param: { conversationId: input.conversationId },
        query: {
          q: input.q,
          cursor: input.cursor,
          limit: input.limit ? String(input.limit) : undefined,
          kind: input.kinds?.length ? input.kinds.join(",") : undefined,
          observed: input.observed ? "true" : undefined,
        },
      },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat sources"));
    return (await response.json()) as { sources: AiConversationSource[]; nextCursor?: string; total: number };
  },

  getWebReader: async (): Promise<{ available: boolean }> => {
    const response = await assistantClient.workspace["web-reader"].$get();
    if (!response.ok) throw new Error(await readError(response, "Failed to check web reading availability"));
    return response.json();
  },

  listConversationFiles: async (input: { conversationId: string; signal?: AbortSignal }): Promise<AiFileStat[]> => {
    const response = await client.conversations[":conversationId"].files.$get(
      { param: { conversationId: input.conversationId }, query: {} },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load chat files"));
    return (await response.json()).files;
  },

  listResources: async (
    input: { q?: string; cursor?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<{
    resources: AiConversationResourceOccurrence[];
    nextCursor?: string;
  }> => {
    const response = await client.resources.$get(
      { query: { q: input.q, cursor: input.cursor, limit: input.limit ? String(input.limit) : undefined } },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load Assistant resources"));
    return response.json();
  },

  createConversation: async (input: { title?: string; projectId?: string } = {}): Promise<AiConversation> => {
    const response = await client.conversations.$post({ json: input });
    if (!response.ok) throw new Error(await readError(response, "Failed to create chat"));
    return response.json();
  },

  updateConversation: async (
    conversationId: string,
    input: { title: string; description?: string; pinned?: boolean },
  ): Promise<AiConversation> => {
    const response = await client.conversations[":conversationId"].$patch({ param: { conversationId }, json: input });
    if (!response.ok) throw await readFailure(response, "Failed to save chat");
    return response.json();
  },

  updateConversationProject: async (conversationId: string, projectId: string | null): Promise<AiConversation> => {
    const response = await client.conversations[":conversationId"].project.$put({
      param: { conversationId },
      json: { projectId },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to choose Project"));
    return response.json();
  },

  getSystemPromptPreview: async (): Promise<{ prompt: string; renderedAt: string }> => {
    const response = await client.prefs["system-prompt"].$get();
    if (!response.ok) throw new Error(await readError(response, "Failed to load system prompt"));
    return response.json();
  },

  /** Escape on a suggested next message: it stays dismissed for this answer, also after a reload. */
  dismissNextMessage: async (conversationId: string, messageId: string): Promise<void> => {
    const response = await client.conversations[":conversationId"].messages[":messageId"]["suggested-next-message"].$delete({
      param: { conversationId, messageId },
    });
    if (!response.ok) throw new Error(await readError(response, "Failed to dismiss the suggestion"));
  },

  getPrefs: async (): Promise<AiUserPrefs> => {
    const response = await client.prefs.$get();
    if (!response.ok) throw new Error(await readError(response, "Failed to load AI preferences"));
    return response.json();
  },

  updatePrefs: async (input: {
    suggestNextMessage?: boolean;
    memoryEnabled?: boolean;
    memoryLearningEnabled?: boolean;
    about?: Partial<AiUserPrefs["about"]>;
  }): Promise<AiUserPrefs> => {
    const response = await client.prefs.$put({ json: input });
    if (!response.ok) throw new Error(await readError(response, "Failed to save AI preferences"));
    return response.json();
  },

  listMemories: async (input: { q?: string; limit?: number; offset?: number; signal?: AbortSignal } = {}): Promise<AiMemory[]> => {
    const response = await client.memories.$get(
      { query: { q: input.q, offset: input.offset?.toString(), limit: input.limit ? String(input.limit) : undefined } },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load memories"));
    return response.json();
  },

  createMemory: async (input: { kind: AiEditableMemoryKind; content: string; priority?: AiMemoryPriority }): Promise<AiMemory> => {
    const response = await client.memories.$post({ json: input });
    if (!response.ok) throw new Error(await readError(response, "Failed to create memory"));
    return response.json();
  },

  updateMemory: async (
    memoryId: string,
    input: { kind?: AiEditableMemoryKind; content?: string; priority?: AiMemoryPriority },
  ): Promise<AiMemory> => {
    const response = await client.memories[":memoryId"].$patch({ param: { memoryId }, json: input });
    if (!response.ok) throw new Error(await readError(response, "Failed to update memory"));
    return response.json();
  },

  deleteMemory: async (memoryId: string): Promise<void> => {
    const response = await client.memories[":memoryId"].$delete({ param: { memoryId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to delete memory"));
  },

  listMemoryLearningRuns: async (
    input: { before?: string; perPage?: number; signal?: AbortSignal } = {},
  ): Promise<AiMemoryLearningRunPage> => {
    const response = await client["memory-learning-runs"].$get(
      { query: { ...(input.before ? { before: input.before } : {}), perPage: String(input.perPage ?? 20) } },
      { init: { signal: input.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, "Failed to load personalization learning activity"));
    return response.json();
  },

  setConversationPinned: async (conversationId: string, pinned: boolean): Promise<AiConversation> => {
    const endpoint = client.conversations[":conversationId"].pin;
    const response = pinned ? await endpoint.$post({ param: { conversationId } }) : await endpoint.$delete({ param: { conversationId } });
    if (!response.ok) throw new Error(await readError(response, pinned ? "Failed to pin chat" : "Failed to unpin chat"));
    return response.json();
  },

  setConversationDone: async (conversationId: string, done: boolean | null): Promise<AiConversation> => {
    const response = await client.conversations[":conversationId"].done.$put({ param: { conversationId }, json: { done } });
    if (!response.ok) throw new Error(await readError(response, "Failed to update chat completion"));
    return response.json();
  },

  archiveConversation: async (conversationId: string): Promise<void> => {
    const response = await client.conversations[":conversationId"].archive.$post({ param: { conversationId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to archive chat"));
  },

  restoreConversation: async (conversationId: string): Promise<AiConversation> => {
    const response = await client.conversations[":conversationId"].restore.$post({ param: { conversationId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to restore chat"));
    return response.json();
  },

  getEnrichment: async (conversationId: string): Promise<{ status: AiEnrichmentStatus | null; runs: AiEnrichmentRun[] }> => {
    const response = await client.conversations[":conversationId"].enrichment.$get({ param: { conversationId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to load index status"));
    return response.json();
  },

  reindexConversation: async (conversationId: string): Promise<void> => {
    const response = await client.conversations[":conversationId"].reindex.$post({ param: { conversationId } });
    if (!response.ok) throw new Error(await readError(response, "Failed to queue reindex"));
  },
};
