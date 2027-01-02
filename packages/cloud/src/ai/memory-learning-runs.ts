import type { CloudResourceRef } from "../contracts/capabilities";
import { sql } from "../runtime/clients";
import { storedPersonChatAccessSql } from "./agents/chat-access";
import { type AiMemoryOwner, type AiMemoryOwnerOrNewPerson, chatMemoryOwnerSql } from "./agents/chat-memory-owner";
import type { AgentLabel } from "./agents/contracts";
import type { AiMemoryKind } from "./memories";
import { withAiShortId } from "./short-id";

export type AiMemoryLearningRunStatus = "running" | "ok" | "skipped" | "failed";
export type AiMemoryLearningRunKind = "turn" | "workflow";
export type AiMemoryLearningChangeAction = "added" | "updated" | "merged" | "retired";

export type AiMemoryLearningChange = {
  action: AiMemoryLearningChangeAction;
  kind: AiMemoryKind;
  content: string;
  previousContent?: string;
  resourceRef?: CloudResourceRef;
};

export type AiMemoryLearningRun = {
  id: string;
  conversationId: string | null;
  conversationTitle: string;
  kind: AiMemoryLearningRunKind;
  status: AiMemoryLearningRunStatus;
  modelId: string | null;
  durationMs: number | null;
  addedCount: number;
  updatedCount: number;
  mergedCount: number;
  retiredCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  accountedTokens: number;
  changes: AiMemoryLearningChange[];
  error: string | null;
  createdAt: string;
};

/**
 * One page of learning runs, newest first. `nextCursor` is the last run's id while older runs follow: pass it as
 * `before` for the next page, which new runs arriving meanwhile never shift. `page` is the page number when the page
 * was asked for by number (then a new run moves every later page by one entry).
 */
export type AiMemoryLearningRunPage = {
  runs: AiMemoryLearningRun[];
  page?: number;
  perPage: number;
  total: number;
  nextCursor: string | null;
};

/** A page as `/api/ai/memory-learning-runs` gives it: with the agent who learned, or `null` while the person has none. */
export type AiMemoryLearningRunPageView = AiMemoryLearningRunPage & { agent: AgentLabel | null };

type RunRow = {
  id: string;
  short_id: string;
  conversation_short_id: string | null;
  conversation_title: string;
  run_kind: AiMemoryLearningRunKind;
  status: AiMemoryLearningRunStatus;
  model_profile_id: string | null;
  duration_ms: number | null;
  added_count: number;
  updated_count: number;
  merged_count: number;
  retired_count: number;
  input_tokens: number | null;
  output_tokens: number | null;
  accounted_tokens: number;
  changes: AiMemoryLearningChange[] | string;
  error: string | null;
  created_at: string | Date;
};

const parseChanges = (value: RunRow["changes"]): AiMemoryLearningChange[] => {
  if (Array.isArray(value)) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as AiMemoryLearningChange[]) : [];
  } catch {
    return [];
  }
};

const toRun = (row: RunRow): AiMemoryLearningRun => ({
  id: row.short_id,
  conversationId: row.conversation_short_id,
  conversationTitle: row.conversation_title,
  kind: row.run_kind,
  status: row.status,
  modelId: row.model_profile_id,
  durationMs: row.duration_ms,
  addedCount: row.added_count,
  updatedCount: row.updated_count,
  mergedCount: row.merged_count,
  retiredCount: row.retired_count,
  inputTokens: row.input_tokens,
  outputTokens: row.output_tokens,
  accountedTokens: row.accounted_tokens,
  changes: parseChanges(row.changes),
  error: row.error,
  createdAt: new Date(row.created_at).toISOString(),
});

const counts = (changes: AiMemoryLearningChange[]) => ({
  added: changes.filter((change) => change.action === "added").length,
  updated: changes.filter((change) => change.action === "updated").length,
  merged: changes.filter((change) => change.action === "merged").length,
  retired: changes.filter((change) => change.action === "retired").length,
});

/**
 * What a run cost, for the budget of its person. It stands apart from the run, because the run ends with its agent and a
 * chat must not give its budget back when somebody deletes it. A run that starts again keeps its one booking.
 */
const bookStartedRun = () => sql`INSERT INTO ai.memory_learning_bookings (run_id, user_id, tokens, booked_at)
  SELECT id, user_id, accounted_tokens, created_at FROM started
  ON CONFLICT (run_id) DO UPDATE SET tokens = EXCLUDED.tokens, booked_at = EXCLUDED.booked_at`;

/** A run that failed or got stuck starts again, and only for its own agent and person: a run never changes to whom it belongs. */
const mayStartAgain = () => sql`ai.memory_learning_runs.agent_id = EXCLUDED.agent_id AND ai.memory_learning_runs.user_id = EXCLUDED.user_id
  AND (ai.memory_learning_runs.status = 'failed'
    OR (ai.memory_learning_runs.status = 'running' AND ai.memory_learning_runs.created_at < now() - interval '30 minutes'))`;

export const aiMemoryLearningRuns = {
  /** Claims the run of a turn or a pattern. `null`: it is done, somebody else works on it, or it belongs to another agent or person. */
  async start(
    input: AiMemoryOwner & {
      conversationId: string;
      turnId: string;
      runKind: AiMemoryLearningRunKind;
      evidenceKey?: string;
      modelId: string;
      accountedTokens: number;
    },
  ): Promise<string | null> {
    if ((input.runKind === "workflow") !== Boolean(input.evidenceKey)) {
      throw new Error("Workflow learning runs require one evidence key.");
    }
    const rows = await withAiShortId("idx_ai_memory_learning_runs_short_id", (shortId) =>
      input.runKind === "turn"
        ? sql<{ id: string }[]>`
        WITH started AS (INSERT INTO ai.memory_learning_runs (
          short_id, agent_id, user_id, conversation_id, turn_id, conversation_title, run_kind, model_profile_id, accounted_tokens
        )
        SELECT ${shortId}, ${input.agentId}::uuid, ${input.userId}::uuid, c.id, turn.id, c.title, ${input.runKind}, ${input.modelId}, ${input.accountedTokens}
        FROM ai.conversations c
        JOIN ai.turns turn ON turn.conversation_id = c.id AND turn.id = ${input.turnId}::uuid
        WHERE c.id = ${input.conversationId}::uuid AND (${input.userId}::uuid, ${input.agentId}::uuid) IN ${chatMemoryOwnerSql("c")}
        ON CONFLICT (turn_id) WHERE turn_id IS NOT NULL AND run_kind = 'turn'
        DO UPDATE SET
          status = 'running', model_profile_id = EXCLUDED.model_profile_id, duration_ms = NULL,
          accounted_tokens = EXCLUDED.accounted_tokens, error = NULL, completed_at = NULL, created_at = now()
        WHERE ${mayStartAgain()}
        RETURNING id, user_id, accounted_tokens, created_at), booked AS (${bookStartedRun()})
        SELECT id FROM started
      `
        : sql<{ id: string }[]>`
        WITH started AS (INSERT INTO ai.memory_learning_runs (
          short_id, agent_id, user_id, conversation_id, turn_id, conversation_title, run_kind, evidence_key, model_profile_id, accounted_tokens
        )
        SELECT ${shortId}, ${input.agentId}::uuid, ${input.userId}::uuid, c.id, turn.id, c.title, 'workflow', ${input.evidenceKey!},
               ${input.modelId}, ${input.accountedTokens}
        FROM ai.conversations c
        JOIN ai.turns turn ON turn.conversation_id = c.id AND turn.id = ${input.turnId}::uuid
        WHERE c.id = ${input.conversationId}::uuid AND (${input.userId}::uuid, ${input.agentId}::uuid) IN ${chatMemoryOwnerSql("c")}
        ON CONFLICT (evidence_key) WHERE evidence_key IS NOT NULL AND run_kind = 'workflow'
        DO UPDATE SET
          status = 'running', model_profile_id = EXCLUDED.model_profile_id, duration_ms = NULL,
          accounted_tokens = EXCLUDED.accounted_tokens, error = NULL, completed_at = NULL, created_at = now()
        WHERE ${mayStartAgain()}
        RETURNING id, user_id, accounted_tokens, created_at), booked AS (${bookStartedRun()})
        SELECT id FROM started
      `,
    );
    return rows[0]?.id ?? null;
  },

  /** The run of this turn is done, or it belongs to another agent or person. `start()` never gives it out again. */
  async isOver({ agentId, userId, turnId }: AiMemoryOwner & { turnId: string }): Promise<boolean> {
    const rows = await sql`SELECT 1 FROM ai.memory_learning_runs WHERE turn_id = ${turnId}::uuid AND run_kind = 'turn'
      AND (status IN ('ok', 'skipped') OR (agent_id, user_id) IS DISTINCT FROM (${agentId}::uuid, ${userId}::uuid))`;
    return rows.length > 0;
  },

  async finish(input: {
    runId: string;
    status: "ok" | "skipped";
    durationMs: number;
    changes: AiMemoryLearningChange[];
    inputTokens?: number;
    outputTokens?: number;
    accountedTokens: number;
  }): Promise<void> {
    const changeCounts = counts(input.changes);
    // The booking is corrected also when the run is gone with its agent meanwhile.
    await sql`
      WITH booked AS (
        UPDATE ai.memory_learning_bookings SET tokens = ${input.accountedTokens} WHERE run_id = ${input.runId}::uuid
      )
      UPDATE ai.memory_learning_runs
      SET status = ${input.status},
          duration_ms = ${input.durationMs},
          added_count = ${changeCounts.added},
          updated_count = ${changeCounts.updated},
          merged_count = ${changeCounts.merged},
          retired_count = ${changeCounts.retired},
          input_tokens = ${input.inputTokens ?? null},
          output_tokens = ${input.outputTokens ?? null},
          accounted_tokens = ${input.accountedTokens},
          changes = (${JSON.stringify(input.changes)}::text)::jsonb,
          completed_at = now()
      WHERE id = ${input.runId}::uuid
    `;
  },

  async fail(input: { runId: string; durationMs: number; error: string; changes: AiMemoryLearningChange[] }): Promise<void> {
    const changeCounts = counts(input.changes);
    await sql`
      UPDATE ai.memory_learning_runs
      SET status = 'failed',
          duration_ms = ${input.durationMs},
          added_count = ${changeCounts.added},
          updated_count = ${changeCounts.updated},
          merged_count = ${changeCounts.merged},
          retired_count = ${changeCounts.retired},
          changes = (${JSON.stringify(input.changes)}::text)::jsonb,
          error = ${input.error.slice(0, 1_000)},
          completed_at = now()
      WHERE id = ${input.runId}::uuid
    `;
  },

  /**
   * What this agent learned about the person, newest run first: the runs after `before` (a run's public id, the `nextCursor` of the page before),
   * or page `page` (1 by default). `before` is a keyset over `(created_at, id)` on the index
   * `idx_ai_memory_learning_runs_agent_created`: a page costs the same at any depth, and new runs never shift it; a
   * `before` that is not one of these runs gives an empty page. A run that starts again takes `created_at = now()`
   * and moves to the top, as it runs again. `page` counts from the newest run, so a new run
   * moves every later page by one entry. Give one of the two. Somebody who has no agent yet has no runs.
   */
  async list(input: AiMemoryOwnerOrNewPerson & { before?: string; page?: number; perPage?: number }): Promise<AiMemoryLearningRunPage> {
    const perPage = Math.min(50, Math.max(1, input.perPage ?? 20));
    const page = input.before ? undefined : Math.max(1, input.page ?? 1);
    const after = input.before
      ? sql`AND (r.created_at, r.id) < (
          SELECT b.created_at, b.id FROM ai.memory_learning_runs b WHERE b.short_id = ${input.before}
            AND b.agent_id = ${input.agentId}::uuid AND b.user_id = ${input.userId}::uuid
        )`
      : sql``;
    const offset = page ? sql`OFFSET ${(page - 1) * perPage}` : sql``;
    const [rows, [count]] = await Promise.all([
      sql<RunRow[]>`
        SELECT
          r.id, r.short_id, c.short_id AS conversation_short_id, r.conversation_title,
          r.run_kind, r.status, r.model_profile_id, r.duration_ms, r.added_count, r.updated_count,
          r.merged_count, r.retired_count, r.input_tokens, r.output_tokens, r.accounted_tokens,
          r.changes, r.error, r.created_at
        FROM ai.memory_learning_runs r
        LEFT JOIN ai.conversations c ON c.id = r.conversation_id AND ${storedPersonChatAccessSql(input.userId, { atLeast: "read", alias: "c" })}
        WHERE r.agent_id = ${input.agentId}::uuid AND r.user_id = ${input.userId}::uuid ${after}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${perPage + 1} ${offset}
      `,
      sql<{ total: number }[]>`
        SELECT COUNT(*)::int AS total FROM ai.memory_learning_runs
        WHERE agent_id = ${input.agentId}::uuid AND user_id = ${input.userId}::uuid
      `,
    ]);
    // one row more than the page tells whether older runs follow
    const runs = rows.slice(0, perPage).map(toRun);
    const nextCursor = rows.length > perPage ? (runs.at(-1)?.id ?? null) : null;
    return { runs, ...(page ? { page } : {}), perPage, total: count?.total ?? 0, nextCursor };
  },
};
