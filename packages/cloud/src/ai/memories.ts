import { type CloudResourceRef, CloudResourceRefSchema } from "../contracts/capabilities";
import { sql } from "../runtime/clients";
import { withoutRequestSql } from "../runtime/request-sql";
import { logger } from "../services/logging";
import { storedPersonChatAccessSql } from "./agents/chat-access";
import { type AiMemoryOwner, chatMemoryOwnerSql } from "./agents/chat-memory-owner";
import type { AgentLabel } from "./agents/contracts";
import { withAiShortId } from "./short-id";

export const AI_MEMORY_CONTENT_MAX_CHARS = 500;
export const AI_MEMORY_HOT_MAX_ITEMS = 20;
export const AI_MEMORY_HOT_MAX_CHARS = 6_000;

// PostgreSQL stores at most 16,383 word positions per tsvector; a parsed token takes at least
// one character. 12,000 characters keep every position distinct for the stop-word pairing below.
const AI_MEMORY_RELEVANCE_MAX_CHARS = 12_000;

export type AiMemoryKind = "fact" | "preference" | "workflow";
export type AiMemoryPriority = "normal" | "pinned";
export type AiMemorySource = "user" | "agent" | "background";

export type AiBackgroundMemoryProposal = {
  action: "add" | "replace" | "merge" | "retire";
  kind: AiMemoryKind;
  content: string;
  memoryIds: string[];
  resourceRef: CloudResourceRef | null;
};

export type AiBackgroundMemoryChange = {
  action: "added" | "updated" | "merged" | "retired";
  kind: AiMemoryKind;
  content: string;
  previousContent?: string;
  resourceRef?: CloudResourceRef;
};

export type AiMemory = {
  id: string;
  shortId: string;
  /** The agent that knows it, and the person whom it is about. */
  agentId: string;
  userId: string;
  kind: AiMemoryKind;
  content: string;
  priority: AiMemoryPriority;
  source: AiMemorySource;
  sourceConversationId: string | null;
  sourceMessageId: string | null;
  resourceRef: CloudResourceRef | null;
  createdAt: string;
  updatedAt: string;
};

/** An entry as the routes of `/api/ai` give it: with its public id and the name of its agent. */
export type AiMemoryView = Omit<AiMemory, "agentId"> & { agent: AgentLabel };

type MemoryRow = {
  id: string;
  short_id: string;
  agent_id: string;
  user_id: string;
  kind: AiMemoryKind;
  content: string;
  priority: AiMemoryPriority;
  source: AiMemorySource;
  source_conversation_id: string | null;
  source_message_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type SearchBackend = "native" | "bm25";

const BM25_INDEX = "ai.memories_search_bm25_idx";
const BM25_CAPABILITY_ERROR_CODES = new Set(["0A000", "42704", "42883", "55000"]);
const log = logger("ai:memories");

let backendPromise: Promise<SearchBackend> | null = null;

const toMemory = (row: MemoryRow): AiMemory => ({
  id: row.id,
  shortId: row.short_id,
  agentId: row.agent_id,
  userId: row.user_id,
  kind: row.kind,
  content: row.content,
  priority: row.priority,
  source: row.source,
  sourceConversationId: row.source_conversation_id,
  sourceMessageId: row.source_message_id,
  resourceRef: row.resource_type && row.resource_id ? { type: row.resource_type, id: row.resource_id } : null,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

/** Every query about entries names both, so that no agent sees or changes what another one has learned. */
const ownedBy = ({ agentId, userId }: AiMemoryOwner) => sql`agent_id = ${agentId}::uuid AND user_id = ${userId}::uuid`;
/** The chat `c` stands for this agent and this person, so an entry of both can come from it. */
const chatOf = ({ agentId, userId }: AiMemoryOwner) => sql`(${userId}::uuid, ${agentId}::uuid) IN ${chatMemoryOwnerSql("c")}`;

const normalizeContent = (content: string): string => content.replace(/\s+/g, " ").trim().slice(0, AI_MEMORY_CONTENT_MAX_CHARS);

const detectSearchBackend = async (): Promise<SearchBackend> => {
  const [row] = await sql<{ available: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_textsearch')
      AND EXISTS (
        SELECT 1
        FROM pg_class index_class
        JOIN pg_am access_method ON access_method.oid = index_class.relam
        WHERE index_class.oid = to_regclass(${BM25_INDEX})
          AND access_method.amname = 'bm25'
      ) AS available
  `;
  const backend = row?.available ? "bm25" : "native";
  log.info("Memory search backend active", { backend });
  return backend;
};

export const getAiMemorySearchBackend = (): Promise<SearchBackend> => {
  backendPromise ??= withoutRequestSql(detectSearchBackend).catch((error) => {
    log.warn("Memory search backend detection failed; using native PostgreSQL FTS", {
      error,
    });
    return "native";
  });
  return backendPromise;
};

/** Test and migration hook. Runtime callers should use getAiMemorySearchBackend(). */
export const resetAiMemorySearchBackend = (): void => {
  backendPromise = null;
};

export const isAiMemoryBm25CapabilityError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return BM25_CAPABILITY_ERROR_CODES.has(String(error.code));
};

const listActive = async (owner: AiMemoryOwner, limit: number, offset = 0): Promise<AiMemory[]> => {
  const rows = await sql<MemoryRow[]>`
    SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
           resource_type, resource_id, created_at, updated_at
    FROM ai.memories
    WHERE ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
    ORDER BY (priority = 'pinned') DESC, updated_at DESC, id ASC
    LIMIT ${limit} OFFSET ${offset}
  `;
  return rows.map(toMemory);
};

const selectRelevant = async (input: { owner: AiMemoryOwner; text: string; total: number; limit: number }): Promise<AiMemory[]> => {
  const text = (
    input.text.length > AI_MEMORY_RELEVANCE_MAX_CHARS
      ? `${input.text.slice(0, AI_MEMORY_RELEVANCE_MAX_CHARS / 2)}\n${input.text.slice(-AI_MEMORY_RELEVANCE_MAX_CHARS / 2)}`
      : input.text
  ).trim();
  if (!text) return [];

  const rows = await sql<MemoryRow[]>`
    WITH english AS (
      SELECT position, token.lexeme
      FROM unnest(to_tsvector('english', ${text}::text)) AS token, unnest(token.positions) AS position
    ), german AS (
      SELECT position, token.lexeme
      FROM unnest(to_tsvector('german', ${text}::text)) AS token, unnest(token.positions) AS position
    ), words AS (
      -- Both configurations parse the same tokens, so a position missing in one holds that language's stop word.
      SELECT row_number() OVER () AS word, english, german
      FROM (SELECT DISTINCT english.lexeme AS english, german.lexeme AS german FROM english JOIN german USING (position)) AS pairs
    ), lexemes AS (
      SELECT DISTINCT words.word, lexeme FROM words, unnest(ARRAY[words.english, words.german]) AS lexeme
    ), matches AS (
      SELECT DISTINCT memory.id, lexemes.word
      FROM ai.memories AS memory
      CROSS JOIN LATERAL unnest(tsvector_to_array(memory.stem_document)) AS document(lexeme)
      JOIN lexemes ON lexemes.lexeme = document.lexeme
      WHERE memory.agent_id = ${input.owner.agentId}::uuid AND memory.user_id = ${input.owner.userId}::uuid AND memory.deleted_at IS NULL AND memory.superseded_by_id IS NULL
    ), scores AS (
      -- A word found in fewer of these memories says more about relevance.
      SELECT id, sum(ln((${input.total} + 1)::float8 / matching)) AS score
      FROM (SELECT id, count(*) OVER (PARTITION BY word) AS matching FROM matches) AS weighted
      GROUP BY id
    )
    SELECT memory.id, memory.short_id, memory.agent_id, memory.user_id, memory.kind, memory.content, memory.priority, memory.source,
           memory.source_conversation_id, memory.source_message_id, memory.resource_type, memory.resource_id,
           memory.created_at, memory.updated_at
    FROM ai.memories AS memory JOIN scores ON scores.id = memory.id
    ORDER BY scores.score DESC, memory.updated_at DESC, memory.id ASC
    LIMIT ${input.limit}
  `;
  return rows.map(toMemory);
};

const searchRows = async (input: {
  owner: AiMemoryOwner;
  query: string;
  limit: number;
  offset: number;
  backend: SearchBackend;
}): Promise<AiMemory[]> => {
  const query = input.query.trim();
  if (!query) return listActive(input.owner, input.limit, input.offset);

  const rows =
    input.backend === "bm25"
      ? await sql<MemoryRow[]>`
          SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
                 resource_type, resource_id, created_at, updated_at
          FROM ai.memories
          WHERE ${ownedBy(input.owner)}
            AND deleted_at IS NULL AND superseded_by_id IS NULL
            AND search_document @@ websearch_to_tsquery('simple', ${query})
          ORDER BY
            (priority = 'pinned') DESC,
            content <@> to_bm25query(${query}, ${BM25_INDEX}),
            updated_at DESC,
            id ASC
          LIMIT ${input.limit} OFFSET ${input.offset}
        `
      : await sql<MemoryRow[]>`
          SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
                 resource_type, resource_id, created_at, updated_at
          FROM ai.memories
          WHERE ${ownedBy(input.owner)}
            AND deleted_at IS NULL AND superseded_by_id IS NULL
            AND search_document @@ websearch_to_tsquery('simple', ${query})
          ORDER BY
            (priority = 'pinned') DESC,
            ts_rank_cd(search_document, websearch_to_tsquery('simple', ${query})) DESC,
            updated_at DESC,
            id ASC
          LIMIT ${input.limit} OFFSET ${input.offset}
        `;
  return rows.map(toMemory);
};

const search = async (input: AiMemoryOwner & { query?: string; limit?: number; offset?: number }): Promise<AiMemory[]> => {
  const query = input.query?.trim() ?? "";
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  const offset = input.offset ?? 0;
  // HTTP validates the offset; a direct caller gets the same rule before any backend is chosen or SQL runs.
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("Memory offset must be a nonnegative integer.");
  const backend = query ? await getAiMemorySearchBackend() : "native";
  try {
    return await searchRows({ owner: input, query, limit, offset, backend });
  } catch (error) {
    if (backend !== "bm25" || !isAiMemoryBm25CapabilityError(error)) throw error;
    log.warn("Memory BM25 query failed; falling back to native PostgreSQL FTS", {
      error,
    });
    backendPromise = Promise.resolve("native");
    return searchRows({ owner: input, query, limit, offset, backend: "native" });
  }
};

export const formatAiMemories = (
  memories: AiMemory[],
  maxChars = AI_MEMORY_HOT_MAX_CHARS,
): { text: string; included: AiMemory[]; truncated: boolean } => {
  const lines: string[] = [];
  const included: AiMemory[] = [];
  let used = 0;
  for (const memory of memories) {
    const date = memory.updatedAt.slice(0, 10);
    const resource = memory.resourceRef ? ` [Cloud resource ${memory.resourceRef.type}:${memory.resourceRef.id}]` : "";
    const line = `- [${date}] ${memory.kind}: ${memory.content}${resource}`;
    if (used + line.length + (lines.length > 0 ? 1 : 0) > maxChars) break;
    lines.push(line);
    included.push(memory);
    used += line.length + (lines.length > 1 ? 1 : 0);
  }
  return { text: lines.join("\n"), included, truncated: included.length < memories.length };
};

export const aiMemories = {
  list: search,

  /**
   * Active memories saved from one chat, newest first: what the agent of this chat knows about its person. Nothing for the
   * chat of a team. Whether somebody may open the chat is decided before.
   */
  async listFromConversation(conversationId: string, limit = 50): Promise<AiMemory[]> {
    const rows = await sql<MemoryRow[]>`
      SELECT memory.id, memory.short_id, memory.agent_id, memory.user_id, memory.kind, memory.content, memory.priority, memory.source,
             memory.source_conversation_id, memory.source_message_id, memory.resource_type, memory.resource_id,
             memory.created_at, memory.updated_at
      FROM ai.conversations c
      JOIN LATERAL ${chatMemoryOwnerSql("c")} owner ON true
      JOIN ai.memories memory ON memory.agent_id = owner.agent_id AND memory.user_id = owner.user_id
      WHERE c.id = ${conversationId}::uuid AND memory.source_conversation_id = c.id
        AND memory.deleted_at IS NULL AND memory.superseded_by_id IS NULL
      ORDER BY memory.updated_at DESC, memory.id ASC
      LIMIT ${Math.min(Math.max(Math.floor(limit), 1), 100)}
    `;
    return rows.map(toMemory);
  },

  /** The public ids of the chats that entries came from, as far as the person may open them. */
  async resolveSourceConversationShortIds(userId: string, conversationIds: string[]): Promise<Map<string, string>> {
    if (conversationIds.length === 0) return new Map();
    const rows = await sql<{ id: string; short_id: string }[]>`
      SELECT c.id, c.short_id
      FROM ai.conversations c
      WHERE ${storedPersonChatAccessSql(userId, { atLeast: "read", alias: "c" })} AND c.id IN ${sql(conversationIds)}
    `;
    return new Map(rows.map((row) => [row.id, row.short_id]));
  },

  async wasDeleted(owner: AiMemoryOwner, content: string): Promise<boolean> {
    const normalized = normalizeContent(content);
    if (!normalized) return false;
    const [row] = await sql<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM ai.memories
        WHERE ${ownedBy(owner)} AND lower(content) = lower(${normalized}) AND deleted_at IS NOT NULL
      ) AS exists
    `;
    return Boolean(row?.exists);
  },

  async get(owner: AiMemoryOwner, memoryId: string): Promise<AiMemory | null> {
    const rows = await sql<MemoryRow[]>`
      SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
             resource_type, resource_id, created_at, updated_at
      FROM ai.memories
      WHERE id = ${memoryId}::uuid AND ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
    `;
    return rows[0] ? toMemory(rows[0]) : null;
  },

  async getByShortId(owner: AiMemoryOwner, shortId: string): Promise<AiMemory | null> {
    const rows = await sql<MemoryRow[]>`
      SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
             resource_type, resource_id, created_at, updated_at
      FROM ai.memories
      WHERE short_id = ${shortId} AND ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
    `;
    return rows[0] ? toMemory(rows[0]) : null;
  },

  async create(
    input: AiMemoryOwner & {
      kind: AiMemoryKind;
      content: string;
      priority?: AiMemoryPriority;
      source?: AiMemorySource;
      sourceConversationId?: string;
      sourceMessageId?: string;
      resourceRef?: CloudResourceRef;
    },
  ): Promise<AiMemory> {
    const content = normalizeContent(input.content);
    if (!content) throw new Error("Memory content is required.");
    if (input.sourceMessageId && !input.sourceConversationId) {
      throw new Error("A memory source message requires its source conversation.");
    }
    const resourceRef = input.resourceRef ? CloudResourceRefSchema.parse(input.resourceRef) : null;
    if ((input.kind === "workflow") !== Boolean(resourceRef)) throw new Error("Workflow memories require exactly one Cloud resource.");
    const rows = await withAiShortId(
      "idx_ai_memories_short_id",
      (shortId) => sql<MemoryRow[]>`
      INSERT INTO ai.memories (
        short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id, resource_type, resource_id
      )
      SELECT
        ${shortId},
        ${input.agentId}::uuid,
        ${input.userId}::uuid,
        ${input.kind},
        ${content},
        ${input.priority ?? "normal"},
        ${input.source ?? "user"},
        ${input.sourceConversationId ?? null}::uuid,
        ${input.sourceMessageId ?? null}::uuid,
        ${resourceRef?.type ?? null},
        ${resourceRef?.id ?? null}
      WHERE ${input.sourceConversationId ?? null}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM ai.conversations c
        WHERE c.id = ${input.sourceConversationId ?? null}::uuid AND ${chatOf(input)}
          AND (${input.sourceMessageId ?? null}::uuid IS NULL OR EXISTS (
            SELECT 1 FROM ai.messages m
            WHERE m.id = ${input.sourceMessageId ?? null}::uuid AND m.conversation_id = c.id
          ))
      )
      ON CONFLICT (agent_id, user_id, lower(content)) WHERE deleted_at IS NULL AND superseded_by_id IS NULL
      DO UPDATE SET updated_at = ai.memories.updated_at
      RETURNING id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
                resource_type, resource_id, created_at, updated_at
    `,
    );
    if (!rows[0]) throw new Error("Memory source conversation is unavailable.");
    return toMemory(rows[0]!);
  },

  async update(
    owner: AiMemoryOwner,
    memoryId: string,
    patch: {
      kind?: AiMemoryKind;
      content?: string;
      priority?: AiMemoryPriority;
      source?: AiMemorySource;
      sourceConversationId?: string;
      resourceRef?: CloudResourceRef | null;
    },
  ): Promise<AiMemory | null> {
    const content = patch.content === undefined ? null : normalizeContent(patch.content);
    if (patch.content !== undefined && !content) throw new Error("Memory content is required.");
    const resourceRef = patch.resourceRef ? CloudResourceRefSchema.parse(patch.resourceRef) : null;
    const rows = await sql<MemoryRow[]>`
      UPDATE ai.memories
      SET kind = COALESCE(${patch.kind ?? null}, kind),
          content = COALESCE(${content}, content),
          priority = COALESCE(${patch.priority ?? null}, priority),
          source = COALESCE(${patch.source ?? null}, source),
          source_conversation_id = COALESCE(${patch.sourceConversationId ?? null}::uuid, source_conversation_id),
          resource_type = CASE WHEN ${patch.resourceRef === undefined} THEN resource_type ELSE ${resourceRef?.type ?? null} END,
          resource_id = CASE WHEN ${patch.resourceRef === undefined} THEN resource_id ELSE ${resourceRef?.id ?? null} END,
          updated_at = now()
      WHERE id = ${memoryId}::uuid AND ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
        AND (${patch.sourceConversationId ?? null}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM ai.conversations c
          WHERE c.id = ${patch.sourceConversationId ?? null}::uuid AND ${chatOf(owner)}
        ))
      RETURNING id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
                resource_type, resource_id, created_at, updated_at
    `;
    return rows[0] ? toMemory(rows[0]) : null;
  },

  async updateByShortId(
    owner: AiMemoryOwner,
    shortId: string,
    patch: {
      kind?: AiMemoryKind;
      content?: string;
      priority?: AiMemoryPriority;
      source?: AiMemorySource;
      sourceConversationId?: string;
      resourceRef?: CloudResourceRef | null;
    },
  ): Promise<AiMemory | null> {
    const memory = await this.getByShortId(owner, shortId);
    return memory ? this.update(owner, memory.id, patch) : null;
  },

  async delete(owner: AiMemoryOwner, memoryId: string): Promise<boolean> {
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.memories SET deleted_at = now(), updated_at = now()
      WHERE id = ${memoryId}::uuid AND ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  async deleteByShortId(owner: AiMemoryOwner, shortId: string): Promise<boolean> {
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.memories SET deleted_at = now(), updated_at = now()
      WHERE short_id = ${shortId} AND ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  async supersede(owner: AiMemoryOwner, memoryId: string, supersededById: string, sourceConversationId?: string): Promise<boolean> {
    if (memoryId === supersededById) return false;
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.memories old
      SET superseded_by_id = newer.id,
          source = 'background',
          source_conversation_id = COALESCE(${sourceConversationId ?? null}::uuid, old.source_conversation_id),
          updated_at = now()
      FROM ai.memories newer
      WHERE old.id = ${memoryId}::uuid
        AND old.agent_id = ${owner.agentId}::uuid AND old.user_id = ${owner.userId}::uuid
        AND old.deleted_at IS NULL AND old.superseded_by_id IS NULL
        AND newer.id = ${supersededById}::uuid
        AND newer.agent_id = old.agent_id AND newer.user_id = old.user_id
        AND newer.deleted_at IS NULL AND newer.superseded_by_id IS NULL
        AND (${sourceConversationId ?? null}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM ai.conversations c
          WHERE c.id = ${sourceConversationId ?? null}::uuid AND ${chatOf(owner)}
        ))
      RETURNING old.id
    `;
    return Boolean(rows[0]);
  },

  /**
   * Apply one model proposal as an ownership-checked transaction. Background
   * learning may only mutate normal background memories; user, agent, and
   * pinned entries remain authoritative.
   * The source chat must still stand for this agent and this person and be active; the row lock makes this atomic with archiving.
   */
  async applyBackgroundProposal(
    input: AiMemoryOwner & {
      sourceConversationId: string;
      sourceMessageId?: string;
      proposal: AiBackgroundMemoryProposal;
    },
  ): Promise<AiBackgroundMemoryChange[]> {
    const proposal = input.proposal;
    const content = normalizeContent(proposal.content);
    const memoryIds = [...new Set(proposal.memoryIds.map((id) => id.trim()).filter(Boolean))].slice(0, 5);
    const resourceRef = proposal.resourceRef ? CloudResourceRefSchema.parse(proposal.resourceRef) : null;
    const needsContent = proposal.action !== "retire";
    if (needsContent && !content) return [];
    if ((proposal.kind === "workflow") !== Boolean(resourceRef)) return [];
    if (proposal.action === "add" && memoryIds.length > 0) return [];
    if (proposal.action === "replace" && memoryIds.length !== 1) return [];
    if (proposal.action === "merge" && memoryIds.length < 2) return [];
    if (proposal.action === "retire" && memoryIds.length < 1) return [];

    return sql.begin(async (tx) => {
      const [source] = await tx<{ id: string }[]>`
        SELECT c.id
        FROM ai.conversations c
        WHERE c.id = ${input.sourceConversationId}::uuid
          AND ${chatOf(input)}
          AND c.archived_at IS NULL
          AND (${input.sourceMessageId ?? null}::uuid IS NULL OR EXISTS (
            SELECT 1 FROM ai.messages m
            WHERE m.id = ${input.sourceMessageId ?? null}::uuid AND m.conversation_id = c.id
          ))
        FOR UPDATE OF c
      `;
      if (!source) return [];

      const targets = memoryIds.length
        ? await tx<MemoryRow[]>`
            SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
                   resource_type, resource_id, created_at, updated_at
            FROM ai.memories
            WHERE ${ownedBy(input)}
              AND short_id IN ${tx(memoryIds)}
              AND deleted_at IS NULL AND superseded_by_id IS NULL
            FOR UPDATE
          `
        : [];
      if (targets.length !== memoryIds.length || targets.some((memory) => memory.source !== "background" || memory.priority !== "normal")) {
        return [];
      }
      if (targets.some((memory) => memory.kind !== proposal.kind)) return [];

      if (proposal.action === "retire") {
        await tx`
          UPDATE ai.memories
          SET deleted_at = now(), source_conversation_id = ${input.sourceConversationId}::uuid, updated_at = now()
          WHERE ${ownedBy(input)} AND id IN ${tx(targets.map((memory) => memory.id))}
            AND source = 'background' AND priority = 'normal'
            AND deleted_at IS NULL AND superseded_by_id IS NULL
        `;
        return targets.map((memory) => ({
          action: "retired" as const,
          kind: memory.kind,
          content: memory.content,
          ...(memory.resource_type && memory.resource_id ? { resourceRef: { type: memory.resource_type, id: memory.resource_id } } : {}),
        }));
      }

      const [duplicate] = await tx<MemoryRow[]>`
        SELECT id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
               resource_type, resource_id, created_at, updated_at
        FROM ai.memories
        WHERE ${ownedBy(input)} AND lower(content) = lower(${content})
          AND deleted_at IS NULL AND superseded_by_id IS NULL
        FOR UPDATE
      `;
      // A text that was deleted never comes back by learning, whatever the proposal calls its change. It may stand here again
      // because the person wrote it themselves. Then nothing comes back.
      if (!duplicate) {
        const [deleted] = await tx<{ exists: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM ai.memories
            WHERE ${ownedBy(input)} AND lower(content) = lower(${content}) AND deleted_at IS NOT NULL
          ) AS exists
        `;
        if (deleted?.exists) return [];
      }

      if (proposal.action === "add") {
        if (duplicate) {
          if (duplicate.source === "background" && duplicate.priority === "normal") {
            await tx`
              UPDATE ai.memories
              SET updated_at = now()
              WHERE id = ${duplicate.id}::uuid AND ${ownedBy(input)}
            `;
          }
          return [];
        }
        const rows = await withAiShortId(
          "idx_ai_memories_short_id",
          (shortId) => tx<MemoryRow[]>`
            INSERT INTO ai.memories (
              short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
              resource_type, resource_id
            ) VALUES (
              ${shortId}, ${input.agentId}::uuid, ${input.userId}::uuid, ${proposal.kind}, ${content}, 'normal', 'background',
              ${input.sourceConversationId}::uuid, ${input.sourceMessageId ?? null}::uuid,
              ${resourceRef?.type ?? null}, ${resourceRef?.id ?? null}
            )
            RETURNING id, short_id, agent_id, user_id, kind, content, priority, source, source_conversation_id, source_message_id,
                      resource_type, resource_id, created_at, updated_at
          `,
        );
        const created = rows[0];
        return created
          ? [
              {
                action: "added",
                kind: created.kind,
                content: created.content,
                ...(resourceRef ? { resourceRef } : {}),
              },
            ]
          : [];
      }

      if (duplicate && !targets.some((memory) => memory.id === duplicate.id)) {
        const duplicateResourceMatches =
          proposal.kind !== "workflow" || (duplicate.resource_type === resourceRef?.type && duplicate.resource_id === resourceRef?.id);
        if (duplicate.kind !== proposal.kind || !duplicateResourceMatches) return [];
        await tx`
          UPDATE ai.memories old
          SET superseded_by_id = ${duplicate.id}::uuid,
              source_conversation_id = ${input.sourceConversationId}::uuid,
              updated_at = now()
          WHERE old.agent_id = ${input.agentId}::uuid AND old.user_id = ${input.userId}::uuid AND old.id IN ${tx(targets.map((memory) => memory.id))}
            AND old.source = 'background' AND old.priority = 'normal'
            AND old.deleted_at IS NULL AND old.superseded_by_id IS NULL
        `;
        return [
          {
            action: "merged",
            kind: duplicate.kind,
            content: duplicate.content,
            previousContent: targets.map((memory) => memory.content).join(" · "),
            ...(duplicate.resource_type && duplicate.resource_id
              ? { resourceRef: { type: duplicate.resource_type, id: duplicate.resource_id } }
              : {}),
          },
        ];
      }

      const destination = targets[0]!;
      await tx`
        UPDATE ai.memories
        SET kind = ${proposal.kind}, content = ${content}, resource_type = ${resourceRef?.type ?? null},
            resource_id = ${resourceRef?.id ?? null}, source_conversation_id = ${input.sourceConversationId}::uuid,
            source_message_id = COALESCE(${input.sourceMessageId ?? null}::uuid, source_message_id),
            updated_at = now()
        WHERE id = ${destination.id}::uuid AND ${ownedBy(input)}
          AND source = 'background' AND priority = 'normal'
      `;
      const superseded = targets.slice(1);
      if (superseded.length > 0) {
        await tx`
          UPDATE ai.memories
          SET superseded_by_id = ${destination.id}::uuid,
              source_conversation_id = ${input.sourceConversationId}::uuid,
              updated_at = now()
          WHERE ${ownedBy(input)} AND id IN ${tx(superseded.map((memory) => memory.id))}
            AND source = 'background' AND priority = 'normal'
            AND deleted_at IS NULL AND superseded_by_id IS NULL
        `;
      }
      return [
        {
          action: proposal.action === "merge" ? "merged" : "updated",
          kind: proposal.kind,
          content,
          previousContent: targets.map((memory) => memory.content).join(" · "),
          ...(resourceRef ? { resourceRef } : {}),
        },
      ];
    });
  },

  async selectHot(owner: AiMemoryOwner, query: string): Promise<{ text: string; memories: AiMemory[]; truncated: boolean }> {
    const [countRow] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM ai.memories
      WHERE ${ownedBy(owner)} AND deleted_at IS NULL AND superseded_by_id IS NULL
    `;
    const count = countRow?.count ?? 0;
    if (count <= AI_MEMORY_HOT_MAX_ITEMS) {
      const memories = await listActive(owner, AI_MEMORY_HOT_MAX_ITEMS);
      const formatted = formatAiMemories(memories);
      return { text: formatted.text, memories: formatted.included, truncated: formatted.truncated };
    }

    const [pinned, relevant, recent] = await Promise.all([
      listActive(owner, 50).then((items) => items.filter((item) => item.priority === "pinned")),
      selectRelevant({ owner, text: query, total: count, limit: 40 }),
      listActive(owner, 40),
    ]);
    const seen = new Set<string>();
    const ranked = [...pinned, ...relevant, ...recent].filter((memory) => {
      if (seen.has(memory.id)) return false;
      seen.add(memory.id);
      return true;
    });
    const formatted = formatAiMemories(ranked.slice(0, AI_MEMORY_HOT_MAX_ITEMS));
    return { text: formatted.text, memories: formatted.included, truncated: count > formatted.included.length };
  },
};
