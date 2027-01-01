import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { ErrorResponseSchema } from "../contracts";
import { type AuthContext, err, fail, jsonResponse, ok, requiresAuth, respond, v } from "../server";
import type { Agent } from "./agents/contracts";
import { agentLabel, defaultAgentOf, ensureDefaultAgent } from "./agents/personal-agents";
import { AI_MEMORY_CONTENT_MAX_CHARS, type AiMemory, type AiMemoryView, aiMemories } from "./memories";
import { aiMemoryLearningRuns } from "./memory-learning-runs";
import { aiPrefsUserId } from "./prefs";
import { AI_SHORT_ID_PATTERN } from "./short-id";

const MemoryListQuerySchema = z.object({
  offset: z.coerce.number().int().nonnegative().optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
const MemoryLearningChangeSchema = z.object({
  action: z.enum(["added", "updated", "merged", "retired"]),
  kind: z.string(),
  content: z.string(),
  previousContent: z.string().optional(),
  resourceRef: z.object({ type: z.string(), id: z.string() }).optional(),
});
const MemoryLearningRunPageSchema = z.object({
  agent: z
    .object({ id: z.string(), name: z.string() })
    .nullable()
    .describe("The agent who learned in these runs: the person's default agent, or null while they have none."),
  runs: z.array(
    z.object({
      id: z.string(),
      conversationId: z.string().nullable(),
      conversationTitle: z.string(),
      kind: z.enum(["turn", "workflow"]),
      status: z.enum(["running", "ok", "skipped", "failed"]),
      modelId: z.string().nullable(),
      durationMs: z.number().int().nullable(),
      addedCount: z.number().int(),
      updatedCount: z.number().int(),
      mergedCount: z.number().int(),
      retiredCount: z.number().int(),
      inputTokens: z.number().int().nullable(),
      outputTokens: z.number().int().nullable(),
      accountedTokens: z.number().int(),
      changes: z.array(MemoryLearningChangeSchema),
      error: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  page: z.number().int().min(1).optional().describe("The page number, when the page was asked for by number."),
  perPage: z.number().int(),
  total: z.number().int(),
  nextCursor: z.string().nullable().describe("The last run's id while older runs follow (pass it as `before`), else null."),
});
const MemoryLearningRunsQuerySchema = z
  .object({
    before: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe("The runs after this one: the `nextCursor` of the page before. New runs never shift these pages."),
    page: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Page number from the newest run. A new run moves every later page by one entry; `before` is the stable way."),
    perPage: z.coerce.number().int().min(1).max(50).optional(),
  })
  .refine((query) => query.before === undefined || query.page === undefined, {
    message: "Give either before or page, not both.",
  });
const MemoryCreateSchema = z.object({
  kind: z.enum(["fact", "preference"]),
  content: z.string().trim().min(1).max(AI_MEMORY_CONTENT_MAX_CHARS),
  priority: z.enum(["normal", "pinned"]).optional(),
});
const MemoryUpdateSchema = MemoryCreateSchema.partial().refine((value) => Object.keys(value).length > 0, "Pass a changed field.");
const MemoryIdSchema = z.string().regex(AI_SHORT_ID_PATTERN);

const noPerson = (c: Context<AuthContext>) => respond(c, fail(err.forbidden("AI memories require a user context.")));

const views = async (userId: string, agent: Agent, memories: AiMemory[]): Promise<AiMemoryView[]> => {
  const sourceIds = memories.flatMap((memory) => (memory.sourceConversationId ? [memory.sourceConversationId] : []));
  const sourceShortIds = await aiMemories.resolveSourceConversationShortIds(userId, sourceIds);
  return memories.map(({ agentId: _, ...memory }) => ({
    ...memory,
    id: memory.shortId,
    agent: agentLabel(agent),
    sourceConversationId: memory.sourceConversationId ? (sourceShortIds.get(memory.sourceConversationId) ?? null) : null,
  }));
};

/** What the default agent of the person who asks knows about them, under `/api/ai`. Reading gives nobody an agent. */
export const aiMemoryRoutes = new Hono<AuthContext>()
  .get(
    "/memories",
    describeRoute({
      tags: ["AI"],
      summary: "List or search personal memories",
      description:
        "What the current user's default agent knows about them, pinned first and then newest first, or by relevance when `q` is set. Every entry names its `agent`. `limit` sets the page size (default 20, maximum 50). `offset` skips that many entries of the ordered results as they are at the time of each request: a memory that is added, changed or removed between two requests shifts the later pages, so restart at `offset=0` after such a change.",
      ...requiresAuth,
    }),
    v("query", MemoryListQuerySchema),
    async (c) => {
      const userId = aiPrefsUserId(c.get("actor"));
      if (!userId) return noPerson(c);
      const agent = await defaultAgentOf(userId);
      const { q, limit, offset } = c.req.valid("query");
      const memories = agent ? await aiMemories.list({ agentId: agent.id, userId, query: q, limit, offset }) : [];
      return respond(c, ok(agent ? await views(userId, agent, memories) : []));
    },
  )
  .get(
    "/memory-learning-runs",
    describeRoute({
      tags: ["AI"],
      summary: "List personalization learning runs",
      description:
        "The learning runs of the current user's default agent, newest first. Page with `before` (the `nextCursor` of the page before): new runs never shift those pages. `page` counts from the newest run, so a new run moves every later page by one entry. Give one of the two; both answer 400.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MemoryLearningRunPageSchema, "One page of learning runs"),
        400: jsonResponse(ErrorResponseSchema, "Both `before` and `page`, or an invalid value"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "No user context"),
      },
    }),
    v("query", MemoryLearningRunsQuerySchema),
    async (c) => {
      const userId = aiPrefsUserId(c.get("actor"));
      if (!userId) return respond(c, fail(err.forbidden("AI personalization activity requires a user context.")));
      const agent = await defaultAgentOf(userId);
      const page = await aiMemoryLearningRuns.list({ agentId: agent?.id ?? null, userId, ...c.req.valid("query") });
      return respond(c, ok({ agent: agent && agentLabel(agent), ...page }));
    },
  )
  .post("/memories", v("json", MemoryCreateSchema), async (c) => {
    const userId = aiPrefsUserId(c.get("actor"));
    if (!userId) return noPerson(c);
    const agent = await ensureDefaultAgent({ userId });
    if (!agent.ok) return respond(c, agent);
    const body = c.req.valid("json");
    const memory = await aiMemories.create({
      agentId: agent.data.id,
      userId,
      ...body,
      priority: body.priority ?? "pinned",
      source: "user",
    });
    return respond(c, ok((await views(userId, agent.data, [memory]))[0]!));
  })
  .patch("/memories/:memoryId", v("json", MemoryUpdateSchema), async (c) => {
    const userId = aiPrefsUserId(c.get("actor"));
    if (!userId) return noPerson(c);
    const memoryId = MemoryIdSchema.safeParse(c.req.param("memoryId"));
    if (!memoryId.success) return respond(c, fail(err.badInput("Invalid memory id.")));
    const agent = await defaultAgentOf(userId);
    const changes = { ...c.req.valid("json"), source: "user" as const };
    const memory = agent && (await aiMemories.updateByShortId({ agentId: agent.id, userId }, memoryId.data, changes));
    return memory ? respond(c, ok((await views(userId, agent, [memory]))[0]!)) : respond(c, fail(err.notFound("Memory")));
  })
  .delete("/memories/:memoryId", async (c) => {
    const userId = aiPrefsUserId(c.get("actor"));
    if (!userId) return noPerson(c);
    const memoryId = MemoryIdSchema.safeParse(c.req.param("memoryId"));
    if (!memoryId.success) return respond(c, fail(err.badInput("Invalid memory id.")));
    const agent = await defaultAgentOf(userId);
    return agent && (await aiMemories.deleteByShortId({ agentId: agent.id, userId }, memoryId.data))
      ? respond(c, ok({ deleted: true }))
      : respond(c, fail(err.notFound("Memory")));
  });
