import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { ActorRef, UpdateConversationSummary } from "../contracts";
import { withShortIdDb } from "../lib/short-id";
import { requireMailboxAccess, requireVisibleConversation } from "./access";
import { type MailRequestContext, userBackedActor } from "./auth";
import { insertActivity, requireConversationCollaborationPermission } from "./collaboration";
import { getConversationSummaryAiAvailability } from "./conversation-summary-ai";
import { isUnsentOutboundMessage } from "./conversation-timeline";
import { type MailActivityChange, mailLive } from "./live";

type SqlClient = typeof sql;

/** Who wrote the current summary text. */
export type ConversationSummaryAuthor = { kind: "user" | "workflow"; id: string; name: string };
export type ConversationSummaryStatus = "idle" | "pending" | "writing" | "failed" | "limited";
export type ConversationSummaryFailureCode = "timeout" | "provider_unavailable" | "input_too_large" | "allowance_exhausted" | "internal";

export type ConversationContentSummary = {
  summary: string | null;
  summaryRevision: number;
  conversationRevision: number;
  /** `person` = a person wrote or edited the text; `workflow` = a rule's AI step; `manual_ai` = AI on a person's request; `automation` = prepared capability output. */
  source: "person" | "workflow" | "manual_ai" | "automation" | null;
  author: ConversationSummaryAuthor | null;
  /** The current text was written by AI. */
  ai: boolean;
  generatedAt: string | null;
  coveredMessageCount: number | null;
  /** The AI saw only the newest messages that fit its input budget. */
  truncated: boolean;
  nextStep: { text: string; due: string | null } | null;
  /** Messages that arrived after the current text was written. */
  newMessagesSince: number;
  /** `pending` = bundled and waiting for its quiet period; `writing` = the AI call runs. */
  status: ConversationSummaryStatus;
  failure: {
    code: ConversationSummaryFailureCode;
    attempts: number;
    lastAttemptAt: string;
    workflow: { id: string; name: string } | null;
  } | null;
  /** Only while a rule wanted to summarize today and its daily limit stopped it. */
  limit: { scope: "rule" | "mailbox"; workflow: { id: string; name: string } | null; limit: number; resetsAt: string } | null;
  /** The viewing person's own AI allowance for a summary on request; amounts stay hidden. */
  allowance: { unlimited: boolean; usedPercent: number | null; resetsAt: string | null } | null;
  /** The viewing person may ask the AI for a summary now. */
  canGenerate: boolean;
};

export type SummaryMetadata = {
  source: ConversationContentSummary["source"];
  author: ConversationSummaryAuthor | null;
  ai: boolean;
  generatedAt: string | null;
  coveredMessageCount: number | null;
  coveredThrough: string | null;
  /** Eligible messages at capture, including those omitted by the source budget. */
  snapshotMessageCount?: number;
  truncated: boolean;
  nextStep: ConversationContentSummary["nextStep"];
};

export type SummaryRow = {
  summary: string | null;
  summary_revision: string | number;
  revision: string | number;
  summary_metadata: Partial<SummaryMetadata>;
  message_count: number;
  last_message_seq: string | null;
  new_message_count: number;
  generation_status: ConversationContentSummary["status"] | null;
  generation_failure: ConversationContentSummary["failure"];
  generation_limit: ConversationContentSummary["limit"];
};

export type ConversationSummaryMutation = {
  value: ConversationContentSummary;
  event: MailActivityChange | null;
  skipped?: "edited_by_person";
};

export const mapConversationSummary = (row: SummaryRow): ConversationContentSummary => ({
  summary: row.summary,
  summaryRevision: Number(row.summary_revision),
  conversationRevision: Number(row.revision),
  source: row.summary_metadata.source ?? null,
  author: row.summary_metadata.author ?? null,
  ai: row.summary_metadata.ai ?? false,
  generatedAt: row.summary_metadata.generatedAt ?? null,
  coveredMessageCount: row.summary_metadata.coveredMessageCount ?? null,
  truncated: row.summary_metadata.truncated ?? false,
  nextStep: row.summary_metadata.nextStep ?? null,
  newMessagesSince:
    row.summary === null || !("coveredThrough" in row.summary_metadata)
      ? 0
      : Math.max(row.new_message_count, row.message_count - (row.summary_metadata.snapshotMessageCount ?? row.message_count)),
  status:
    row.generation_status === "limited" && row.generation_limit && Date.parse(row.generation_limit.resetsAt) <= Date.now()
      ? "idle"
      : (row.generation_status ?? "idle"),
  failure: row.generation_status === "failed" ? row.generation_failure : null,
  limit:
    row.generation_status === "limited" && row.generation_limit && Date.parse(row.generation_limit.resetsAt) > Date.now()
      ? row.generation_limit
      : null,
  allowance: null,
  canGenerate: false,
});

export const loadConversationSummary = async (params: {
  db: SqlClient;
  mailboxId: string;
  conversationId: string;
  lock?: boolean;
}): Promise<SummaryRow | null> => {
  // Lock only the conversation: request-row changes use the same lock order.
  if (params.lock)
    await params.db`SELECT id FROM mail.conversations
    WHERE id = ${params.conversationId}::uuid AND mailbox_id = ${params.mailboxId}::uuid FOR NO KEY UPDATE`;
  const [row] = await params.db<SummaryRow[]>`
    SELECT entry.body_markdown AS summary, c.summary_revision, c.revision,
      COALESCE(entry.summary_metadata,c.summary_metadata) AS summary_metadata,
      (SELECT count(*)::int FROM mail.conversation_messages m WHERE m.conversation_id = c.id AND NOT ${isUnsentOutboundMessage(sql`m.message_id`)}) AS message_count,
      (SELECT max(link_seq)::text FROM mail.conversation_messages m WHERE m.conversation_id = c.id AND NOT ${isUnsentOutboundMessage(sql`m.message_id`)}) AS last_message_seq,
      (SELECT count(*)::int FROM mail.conversation_messages m WHERE m.conversation_id = c.id
        AND NOT ${isUnsentOutboundMessage(sql`m.message_id`)}
        AND m.link_seq > COALESCE((entry.summary_metadata->>'coveredThrough')::bigint, 0)) AS new_message_count,
      r.status AS generation_status, r.failure AS generation_failure, r.limit_info AS generation_limit
    FROM mail.conversations c
    LEFT JOIN mail.conversation_comments entry ON entry.id=c.summary_entry_id AND entry.conversation_id=c.id
    LEFT JOIN mail.conversation_summary_requests r ON r.conversation_id = c.id
    WHERE c.id = ${params.conversationId}::uuid AND c.mailbox_id = ${params.mailboxId}::uuid
  `;
  return row ?? null;
};

export const getConversationSummary = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  db?: SqlClient;
}): Promise<Result<ConversationContentSummary>> => {
  const db = params.db ?? sql;
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read", db);
  if (!allowed.ok) return allowed;
  const visible = await requireVisibleConversation(allowed.data, params.conversationId, db);
  if (!visible.ok) return visible;
  const summary = await loadConversationSummary({ ...params, db });
  if (!summary) return fail(err.notFound("Conversation"));
  const value = mapConversationSummary(summary);
  const writer = await requireConversationCollaborationPermission(params.context, params.mailboxId, params.conversationId, "write", db);
  const person = userBackedActor(params.context);
  if (person) {
    const availability = await getConversationSummaryAiAvailability({ type: "user", userId: person.id });
    value.allowance = availability.allowance;
    value.canGenerate = writer.ok && availability.canGenerate;
  }
  return ok(value);
};

/** All writers hold the conversation lock and have checked its revision. An entry
 * never changes in place. A clear leaves the person's decision on the conversation. */
export const appendSummaryEntry = async (
  db: SqlClient,
  scope: { mailboxId: string; conversationId: string },
  body: string | null,
  metadata: SummaryMetadata,
): Promise<void> => {
  if (body === null) {
    // A clear removes only the selected entry. Previous summaries remain in history.
    await db`DELETE FROM mail.conversation_comments entry USING mail.conversations c
      WHERE c.id=${scope.conversationId}::uuid AND c.mailbox_id=${scope.mailboxId}::uuid
        AND entry.id=c.summary_entry_id AND entry.conversation_id=c.id AND entry.summary_metadata IS NOT NULL`;
    await db`UPDATE mail.conversations SET summary_entry_id=NULL, summary_metadata=${metadata}::jsonb,
      summary_revision=summary_revision+1, revision=revision+1
      WHERE id=${scope.conversationId}::uuid AND mailbox_id=${scope.mailboxId}::uuid`;
    return;
  }
  await withShortIdDb(
    db,
    "comment",
    (tx, shortId) => tx`
    WITH entry AS (
      INSERT INTO mail.conversation_comments(short_id,conversation_id,body_markdown,revision,summary_metadata,created_at)
      SELECT ${shortId},id,${body},summary_revision+1,${metadata}::jsonb,clock_timestamp()
      FROM mail.conversations WHERE id=${scope.conversationId}::uuid AND mailbox_id=${scope.mailboxId}::uuid
      RETURNING id,conversation_id,revision
    ) UPDATE mail.conversations c SET summary_entry_id=entry.id, summary_metadata='{}'::jsonb,
      summary_revision=entry.revision,revision=c.revision+1 FROM entry WHERE c.id=entry.conversation_id
  `,
  );
};

const applyConversationSummaryInTransaction = async (params: {
  context: MailRequestContext | null;
  actorOverride?: ActorRef;
  mailboxId: string;
  conversationId: string;
  input: UpdateConversationSummary;
  db: SqlClient;
  activityMetadata?: Record<string, unknown>;
  automated?: boolean;
  expectedRevision?: number;
}): Promise<Result<ConversationSummaryMutation>> => {
  const current = await loadConversationSummary({ ...params, lock: true });
  if (!current) return fail(err.notFound("Conversation"));
  if (params.expectedRevision !== undefined && Number(current.revision) !== params.expectedRevision)
    return fail(err.conflict("Conversation was changed by another collaborator"));
  if (Number(current.summary_revision) !== params.input.expectedSummaryRevision) {
    return fail(err.conflict("Conversation summary was changed by another collaborator"));
  }
  // Even clearing a summary or accepting unchanged AI text is a person's decision.
  if ((params.context === null || params.automated) && current.summary_metadata.source === "person") {
    return ok({ value: mapConversationSummary(current), event: null, skipped: "edited_by_person" });
  }
  const person = params.context ? userBackedActor(params.context) : null;
  const workflowVersionId = params.actorOverride?.kind === "workflow" ? params.actorOverride.workflowVersionId : null;
  const [workflow] = workflowVersionId
    ? await params.db<
        { id: string; name: string }[]
      >`SELECT workflow_id AS id, name FROM mail.workflow_source_names WHERE version_id = ${workflowVersionId}::uuid`
    : [];
  // Sync may link envelopes before hydration advances the conversation revision.
  // Automated text must not claim to cover messages whose body is still unavailable.
  const [coverage] = params.automated
    ? await params.db<{ message_count: number; last_message_seq: string | null }[]>`
        SELECT count(*)::int AS message_count, max(m.link_seq)::text AS last_message_seq
        FROM mail.conversation_messages m
        JOIN mail.message_contents content ON content.id = m.message_id
        WHERE m.conversation_id = ${params.conversationId}::uuid
          AND content.hydration_status = 'complete'
          AND NOT ${isUnsentOutboundMessage(sql`m.message_id`)}
      `
    : [current];
  if (!coverage) return fail(err.internal("Conversation summary coverage could not be loaded"));
  const metadata: SummaryMetadata = {
    source: params.automated ? "automation" : params.context ? "person" : "workflow",
    author: person ? { kind: "user", id: person.id, name: person.displayName } : workflow ? { kind: "workflow", ...workflow } : null,
    ai: false,
    generatedAt: new Date().toISOString(),
    coveredMessageCount: coverage.message_count,
    coveredThrough: coverage.last_message_seq,
    snapshotMessageCount: coverage.message_count,
    truncated: false,
    nextStep: null,
  };
  if (current.summary === params.input.summary && current.summary_metadata.source === metadata.source)
    return ok({ value: mapConversationSummary(current), event: null });

  await appendSummaryEntry(params.db, params, params.input.summary, metadata);
  // In-flight output is fenced by summary_revision; pending work can finish as skipped.
  await params.db`UPDATE mail.conversation_summary_requests SET status = 'idle', failure = NULL, limit_info = NULL
    WHERE conversation_id = ${params.conversationId}::uuid AND status IN ('failed','limited')`;
  const updated = await loadConversationSummary({ ...params });
  if (!updated) return fail(err.internal("Updated conversation summary could not be loaded"));
  const value = mapConversationSummary(updated);
  const activityId = await insertActivity({
    db: params.db,
    mailboxId: params.mailboxId,
    conversationId: params.conversationId,
    context: params.context,
    actorOverride: params.actorOverride,
    action: "conversation.summary_updated",
    targetType: "conversation",
    targetId: params.conversationId,
    metadata: {
      ...params.activityMetadata,
      before: {
        present: current.summary !== null,
        length: current.summary?.length ?? 0,
        summaryRevision: Number(current.summary_revision),
      },
      after: {
        present: value.summary !== null,
        length: value.summary?.length ?? 0,
        summaryRevision: value.summaryRevision,
        conversationRevision: value.conversationRevision,
      },
    },
  });
  return ok({
    value,
    event: {
      mailboxId: params.mailboxId,
      conversationId: params.conversationId,
      reason: "summary",
      targetId: params.conversationId,
      activityId,
    },
  });
};

export const updateConversationSummaryInTransaction = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  input: UpdateConversationSummary;
  db: SqlClient;
  actorOverride?: ActorRef;
  activityMetadata?: Record<string, unknown>;
  automated?: boolean;
  expectedRevision?: number;
}): Promise<Result<ConversationSummaryMutation>> => {
  const allowed = await requireConversationCollaborationPermission(
    params.context,
    params.mailboxId,
    params.conversationId,
    "write",
    params.db,
  );
  return allowed.ok ? applyConversationSummaryInTransaction(params) : allowed;
};

export const updateConversationSummary = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  input: UpdateConversationSummary;
}): Promise<Result<ConversationContentSummary>> => {
  try {
    const result = await sql.begin((db) => updateConversationSummaryInTransaction({ ...params, db }));
    if (!result.ok) return result;
    if (result.data.event) mailLive.wake();
    return getConversationSummary(params);
  } catch {
    return fail(err.internal("Failed to update conversation summary"));
  }
};

/** Writes caller-supplied automation output without replacing a person's text, including a cleared summary. */
export const writeAutomatedConversationSummary = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  input: UpdateConversationSummary & { expectedRevision: number };
}): Promise<Result<{ value: ConversationContentSummary; skipped: "edited_by_person" | null }>> => {
  try {
    const result = await sql.begin((db) =>
      updateConversationSummaryInTransaction({
        ...params,
        db,
        automated: true,
        expectedRevision: params.input.expectedRevision,
      }),
    );
    if (!result.ok) return result;
    if (result.data.event) mailLive.wake();
    return ok({ value: result.data.value, skipped: result.data.skipped ?? null });
  } catch {
    return fail(err.internal("Failed to update conversation summary"));
  }
};
