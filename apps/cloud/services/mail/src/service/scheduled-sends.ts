import { sql } from "@k2b/cloud";
import { audit, logger } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import type {
  CancelScheduledSendInput,
  CancelScheduledSendResult,
  DraftIntent,
  MailAddress,
  ScheduledSend,
  ScheduledSendPage,
} from "../contracts";
import { draftVisibleTo, type MailboxAccess, messageVisibleTo, requireMailboxAccess } from "./access";
import { actingAccount, auditActorFromRequest, type MailRequestContext } from "./auth";
import { commandVisibleTo } from "./command-authorization";
import { enqueueDraftProjectionSnapshot, queueDraftProjectionInTransaction } from "./draft-provider-projection";
import { nameHistoryAccounts } from "./history-names";
import { mailLive } from "./live";
import { OUTBOX_MAILBOX_AUTH_REQUIRED } from "./outbound-delivery";
import { removeUnsentOutboundMessage } from "./outbound-message-projection";

type ScheduledCursor = { version: 1; scheduledAt: string; id: string };
type SqlClient = typeof sql;
const log = logger("mail:scheduled-sends");
type ScheduledSnapshot = {
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  body: string;
  renderedText: string;
};
type ScheduledRow = {
  id: string;
  command_id: string;
  draft_id: string;
  conversation_id: string | null;
  intent: DraftIntent;
  draft_snapshot: unknown;
  requested_at: Date | string;
  scheduled_at: Date | string;
  state: ScheduledSend["state"];
  attempt: number;
  last_error_code: string | null;
  last_error_message: string | null;
  actor_kind: ScheduledSend["scheduledBy"]["kind"];
  actor_id: string | null;
  actor_display_name: string;
  created_at: Date | string;
};

const cursorSchema = z
  .object({
    version: z.literal(1),
    scheduledAt: z.string().datetime(),
    id: z.string().uuid(),
  })
  .strict();
const snapshotSchema = z
  .object({
    to: z.array(z.object({ name: z.string().nullable().optional(), address: z.string() })),
    cc: z.array(z.object({ name: z.string().nullable().optional(), address: z.string() })),
    bcc: z.array(z.object({ name: z.string().nullable().optional(), address: z.string() })),
    subject: z.string(),
    body: z.string(),
    renderedText: z.string(),
  })
  .passthrough();

const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();
const encodeCursor = (cursor: ScheduledCursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const decodeCursor = (value?: string): Result<ScheduledCursor | null> => {
  if (!value) return ok(null);
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    return parsed.success ? ok(parsed.data) : fail(err.badInput("Invalid pagination cursor"));
  } catch {
    return fail(err.badInput("Invalid pagination cursor"));
  }
};
const bodyPreview = (snapshot: ScheduledSnapshot): string =>
  (snapshot.renderedText || snapshot.body).replace(/\s+/gu, " ").trim().slice(0, 280);

/** The names of the accounts take a query of their own, so call it outside the transaction. */
const mapRows = async (
  rows: ScheduledRow[],
  viewer: { mailboxId: string; access: MailboxAccess; locale?: string },
): Promise<ScheduledSend[]> => {
  const orderedBy = await nameHistoryAccounts(
    rows.map((row) => ({ kind: row.actor_kind, id: row.actor_id, displayName: row.actor_display_name })),
    { locale: viewer.locale, managedMailboxId: viewer.access.permission === "admin" ? viewer.mailboxId : null },
  );
  return rows.map((row, index) => {
    const parsed = snapshotSchema.safeParse(row.draft_snapshot);
    if (!parsed.success) throw new Error(`Invalid scheduled-send snapshot for ${row.id}`);
    return {
      id: row.id,
      commandId: row.command_id,
      draftId: row.draft_id,
      conversationId: row.conversation_id,
      intent: row.intent,
      to: parsed.data.to.map((address) => ({ name: address.name ?? null, address: address.address })),
      cc: parsed.data.cc.map((address) => ({ name: address.name ?? null, address: address.address })),
      bcc: parsed.data.bcc.map((address) => ({ name: address.name ?? null, address: address.address })),
      subject: parsed.data.subject,
      bodyPreview: bodyPreview(parsed.data),
      scheduledAt: toIso(row.requested_at),
      // A send that waits for its mailbox's next login has no next attempt time: it goes out once the login comes.
      nextAttemptAt:
        row.last_error_code === OUTBOX_MAILBOX_AUTH_REQUIRED || toIso(row.scheduled_at) === toIso(row.requested_at)
          ? null
          : toIso(row.scheduled_at),
      state: row.state,
      attempt: Number(row.attempt),
      lastErrorCode: row.last_error_code,
      lastError: row.last_error_message,
      scheduledBy: { kind: row.actor_kind, displayName: orderedBy[index]?.displayName ?? row.actor_display_name },
      createdAt: toIso(row.created_at),
    };
  });
};

/**
 * Whether the scheduled send `outbox` of draft `draft` is visible: its draft, and the outgoing message
 * it already placed in a conversation. Cancellation and the queued send check the same.
 */
const scheduledSendVisibleTo = (access: MailboxAccess) =>
  sql`(${draftVisibleTo(access, sql`draft`)} AND (outbox.message_id IS NULL OR ${messageVisibleTo(access, sql`outbox.message_id`)}))`;

/** Resource visibility is independent of the delivery state and the requested operation. */
export const requireVisibleScheduledSend = async (
  access: MailboxAccess,
  mailboxId: string,
  scheduledSendId: string,
): Promise<Result<void>> => {
  const [row] = await sql<{ visible: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM mail.outbox_submissions outbox
      JOIN mail.drafts draft ON draft.id = outbox.draft_id
      WHERE outbox.mailbox_id = ${mailboxId}::uuid
        AND outbox.id = ${scheduledSendId}::uuid
        AND ${scheduledSendVisibleTo(access)}
    ) AS visible
  `;
  return row?.visible === true ? ok() : fail(err.notFound("Scheduled delivery"));
};

const scheduledCount = async (mailboxId: string, access: MailboxAccess, db: SqlClient = sql): Promise<number> => {
  const [row] = await db<{ total: number | string }[]>`
    SELECT COUNT(*)::int AS total
    FROM mail.outbox_submissions outbox
    JOIN mail.commands command ON command.id = outbox.command_id
    JOIN mail.drafts draft ON draft.id = outbox.draft_id
    WHERE ${scheduledSendVisibleTo(access)}
      AND outbox.mailbox_id = ${mailboxId}::uuid
      AND outbox.state IN ('scheduled', 'undo_window')
      AND command.kind = 'send'
      AND (command.payload ->> 'scheduledAt' IS NOT NULL
        OR (outbox.state = 'scheduled' AND (outbox.undo_until IS NULL OR outbox.undo_until <= now()))
        OR (outbox.state = 'undo_window' AND GREATEST(outbox.scheduled_at, COALESCE(outbox.undo_until, outbox.scheduled_at)) <= now()))
  `;
  return Number(row?.total ?? 0);
};

export const listScheduledSends = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  cursor?: string;
  limit?: number;
}): Promise<Result<ScheduledSendPage>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const cursor = decodeCursor(params.cursor);
  if (!cursor.ok) return cursor;
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 100);
  try {
    const page = await sql.begin(async (tx) => {
      const currentPermission = await requireMailboxAccess(params.context, params.mailboxId, "read", tx);
      if (!currentPermission.ok) return currentPermission;
      const rows = await tx<(ScheduledRow & { cursor_requested_at: string })[]>`
        SELECT
          outbox.id,
          outbox.command_id,
          outbox.draft_id,
          draft.conversation_id,
          draft.intent,
          outbox.draft_snapshot,
          outbox.requested_at,
          to_char(outbox.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_requested_at,
          outbox.scheduled_at,
          outbox.state,
          outbox.attempt,
          outbox.last_error_code,
          outbox.last_error_message,
          command.actor_kind,
          command.actor_id,
          COALESCE(
            NULLIF(actor_user.display_name, ''),
            actor_user.uid,
            CASE command.actor_kind
              WHEN 'workflow' THEN 'Workflow'
              WHEN 'system' THEN 'System'
              WHEN 'user' THEN 'Former user'
              ELSE 'Former service account'
            END
          ) AS actor_display_name,
          outbox.created_at
        FROM mail.outbox_submissions outbox
        JOIN mail.commands command ON command.id = outbox.command_id
        JOIN mail.drafts draft ON draft.id = outbox.draft_id
        LEFT JOIN auth.users actor_user ON command.actor_kind = 'user' AND actor_user.id = command.actor_id
        WHERE ${scheduledSendVisibleTo(currentPermission.data)}
          AND outbox.mailbox_id = ${params.mailboxId}::uuid
          AND outbox.state IN ('scheduled', 'undo_window')
          AND command.kind = 'send'
          AND (command.payload ->> 'scheduledAt' IS NOT NULL
            OR (outbox.state = 'scheduled' AND (outbox.undo_until IS NULL OR outbox.undo_until <= now()))
            OR (outbox.state = 'undo_window' AND GREATEST(outbox.scheduled_at, COALESCE(outbox.undo_until, outbox.scheduled_at)) <= now()))
          AND (
            ${cursor.data?.scheduledAt ?? null}::timestamptz IS NULL
            OR (outbox.requested_at, outbox.id) > (${cursor.data?.scheduledAt ?? null}::timestamptz, ${cursor.data?.id ?? null}::uuid)
          )
        ORDER BY outbox.requested_at ASC, outbox.id ASC
        LIMIT ${limit + 1}
      `;
      const total = await scheduledCount(params.mailboxId, currentPermission.data, tx);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const last = pageRows.at(-1);
      return ok({
        pageRows,
        access: currentPermission.data,
        nextCursor: hasMore && last ? encodeCursor({ version: 1, scheduledAt: last.cursor_requested_at, id: last.id }) : null,
        total,
      });
    });
    if (!page.ok) return page;
    const { pageRows, access, nextCursor, total } = page.data;
    return ok({ items: await mapRows(pageRows, { ...params, access, locale: params.context.locale }), nextCursor, total });
  } catch {
    return fail(err.internal("Failed to list scheduled messages"));
  }
};

export const getScheduledSend = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  scheduledSendId: string;
}): Promise<Result<ScheduledSend>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  try {
    const found = await sql.begin(async (tx) => {
      const currentPermission = await requireMailboxAccess(params.context, params.mailboxId, "read", tx);
      if (!currentPermission.ok) return currentPermission;
      const [row] = await tx<ScheduledRow[]>`
        SELECT
          outbox.id,
          outbox.command_id,
          outbox.draft_id,
          draft.conversation_id,
          draft.intent,
          outbox.draft_snapshot,
          outbox.requested_at,
          outbox.scheduled_at,
          outbox.state,
          outbox.attempt,
          outbox.last_error_code,
          outbox.last_error_message,
          command.actor_kind,
          command.actor_id,
          COALESCE(
            NULLIF(actor_user.display_name, ''),
            actor_user.uid,
            CASE command.actor_kind
              WHEN 'workflow' THEN 'Workflow'
              WHEN 'system' THEN 'System'
              WHEN 'user' THEN 'Former user'
              ELSE 'Former service account'
            END
          ) AS actor_display_name,
          outbox.created_at
        FROM mail.outbox_submissions outbox
        JOIN mail.commands command ON command.id = outbox.command_id
        JOIN mail.drafts draft ON draft.id = outbox.draft_id
        LEFT JOIN auth.users actor_user ON command.actor_kind = 'user' AND actor_user.id = command.actor_id
        WHERE ${scheduledSendVisibleTo(currentPermission.data)}
          AND outbox.mailbox_id = ${params.mailboxId}::uuid
          AND outbox.id = ${params.scheduledSendId}::uuid
          AND outbox.state IN ('scheduled', 'undo_window')
          AND command.kind = 'send'
          AND (command.payload ->> 'scheduledAt' IS NOT NULL
            OR (outbox.state = 'scheduled' AND (outbox.undo_until IS NULL OR outbox.undo_until <= now()))
            OR (outbox.state = 'undo_window' AND GREATEST(outbox.scheduled_at, COALESCE(outbox.undo_until, outbox.scheduled_at)) <= now()))
      `;
      return row ? ok({ row, access: currentPermission.data }) : fail(err.notFound("Scheduled message not found"));
    });
    if (!found.ok) return found;
    const [item] = await mapRows([found.data.row], { ...params, access: found.data.access, locale: params.context.locale });
    return item ? ok(item) : fail(err.notFound("Scheduled message not found"));
  } catch {
    return fail(err.internal("Failed to load scheduled message"));
  }
};

/**
 * A draft's newest delivery as the draft's own page shows it after a send. `undoUntil` is the deadline Undo keeps;
 * `scheduledAt` is the planned time of an explicitly scheduled send. `waiting` says the send can still be called back.
 * A newest send that stopped (failed, cancelled, unknown or in need of attention) is none: the draft has no delivery.
 */
export type DraftDelivery = { submissionId: string; scheduledAt: string | null; undoUntil: string | null; waiting: boolean };

export const getDraftDelivery = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<DraftDelivery | null>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  try {
    const [row] = await sql<
      { id: string; planned_at: Date | string | null; undo_until: Date | string | null; waiting: boolean; stopped: boolean }[]
    >`
      SELECT
        outbox.id,
        CASE WHEN command.payload ->> 'scheduledAt' IS NOT NULL THEN outbox.requested_at END AS planned_at,
        outbox.undo_until,
        (outbox.state IN ('scheduled', 'undo_window') AND command.state = 'queued') AS waiting,
        outbox.state IN ('failed', 'cancelled', 'unknown', 'reconciled_unsent', 'needs_attention') AS stopped
      FROM mail.outbox_submissions outbox
      JOIN mail.commands command ON command.id = outbox.command_id
      JOIN mail.drafts draft ON draft.id = outbox.draft_id
      WHERE outbox.mailbox_id = ${params.mailboxId}::uuid
        AND outbox.draft_id = ${params.draftId}::uuid
        AND ${scheduledSendVisibleTo(allowed.data)}
      ORDER BY outbox.created_at DESC, outbox.id DESC
      LIMIT 1
    `;
    if (!row || row.stopped) return ok(null);
    return ok({
      submissionId: row.id,
      scheduledAt: row.planned_at === null ? null : toIso(row.planned_at),
      undoUntil: row.undo_until === null ? null : toIso(row.undo_until),
      waiting: row.waiting === true,
    });
  } catch {
    return fail(err.internal("Failed to load the draft's delivery"));
  }
};

export const countScheduledSends = async (params: { context: MailRequestContext; mailboxId: string }): Promise<Result<number>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  try {
    return await sql.begin(async (tx) => {
      const currentPermission = await requireMailboxAccess(params.context, params.mailboxId, "read", tx);
      if (!currentPermission.ok) return currentPermission;
      return ok(await scheduledCount(params.mailboxId, currentPermission.data, tx));
    });
  } catch {
    return fail(err.internal("Failed to count scheduled messages"));
  }
};

const cancelScheduledSendBy = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  scheduledSendId?: string;
  commandId?: string;
  input: CancelScheduledSendInput;
}): Promise<Result<CancelScheduledSendResult>> => {
  if (!params.scheduledSendId && !params.commandId) return fail(err.badInput("Scheduled send id is required"));
  const permission = await requireMailboxAccess(params.context, params.mailboxId, "write");
  if (!permission.ok) return permission;
  try {
    const result = await sql.begin(async (tx) => {
      // Keep/command creation lock the mailbox before any conversation, draft or outbox row.
      await tx`SELECT id FROM mail.mailboxes WHERE id = ${params.mailboxId}::uuid FOR UPDATE`;
      const allowed = await requireMailboxAccess(params.context, params.mailboxId, "write", tx);
      if (!allowed.ok) return allowed;
      // Owner cleanup and summary requests lock the mailbox before outbox or conversation rows.
      await tx`SELECT id FROM mail.mailboxes WHERE id = ${params.mailboxId}::uuid FOR NO KEY UPDATE`;
      const [outbox] = await tx<
        {
          id: string;
          command_id: string;
          draft_id: string;
          conversation_id: string | null;
          requested_at: Date | string;
          scheduled_at: Date | string;
          state: string;
          command_state: string;
        }[]
      >`
        SELECT
          outbox.id,
          outbox.command_id,
          outbox.draft_id,
          draft.conversation_id,
          outbox.requested_at,
          outbox.scheduled_at,
          outbox.state,
          c.state AS command_state
        FROM mail.outbox_submissions outbox
        JOIN mail.commands c ON c.id = outbox.command_id
        JOIN mail.drafts draft ON draft.id = outbox.draft_id
        WHERE outbox.mailbox_id = ${params.mailboxId}::uuid
          AND (${params.scheduledSendId ?? null}::uuid IS NULL OR outbox.id = ${params.scheduledSendId ?? null}::uuid)
          AND (${params.commandId ?? null}::uuid IS NULL OR outbox.command_id = ${params.commandId ?? null}::uuid)
          AND ${scheduledSendVisibleTo(allowed.data)}
          AND ${commandVisibleTo(allowed.data, params.mailboxId)}
        FOR UPDATE OF outbox, c, draft
      `;
      if (!outbox) return fail(err.notFound("Scheduled send"));
      if (!["scheduled", "undo_window"].includes(outbox.state) || outbox.command_state !== "queued") {
        return fail(err.conflict("The message is already being processed and can no longer be cancelled"));
      }
      const actor = actingAccount(params.context);
      const draftState = params.input.disposition === "draft" ? "draft" : "discarded";
      await tx`
        UPDATE mail.outbox_submissions
        SET state = 'cancelled', last_error_code = NULL, last_error_message = NULL
        WHERE id = ${outbox.id}::uuid
      `;
      await tx`
        UPDATE mail.commands
        SET state = 'cancelled', finished_at = now(), last_error_code = NULL, last_error_message = NULL
        WHERE id = ${outbox.command_id}::uuid
      `;
      await tx`
        UPDATE mail.drafts
        SET
          state = ${draftState},
          -- Undo continues the same shared document; no content or Yjs lineage is replaced.
          doc_frozen_cursor = NULL, doc_frozen_state = NULL, doc_frozen_generation = NULL, doc_frozen_revision = NULL,
          revision = revision + ${params.input.disposition === "draft" ? 1 : 0}
        WHERE id = ${outbox.draft_id}::uuid
      `;
      await tx`
        INSERT INTO mail.draft_document_revisions (draft_id, generation, revision, state, cursor)
        SELECT id, doc_generation, revision, doc_state, doc_cursor FROM mail.drafts
        WHERE id = ${outbox.draft_id}::uuid AND edit_mode = 'shared' AND state = 'draft' AND doc_state IS NOT NULL
        ON CONFLICT DO NOTHING
      `;
      await removeUnsentOutboundMessage(tx, outbox.id);
      const projectionSnapshotId =
        params.input.disposition === "draft" ? await queueDraftProjectionInTransaction({ db: tx, draftId: outbox.draft_id }) : null;
      await tx`
        INSERT INTO mail.activity_events (
          mailbox_id, conversation_id, command_id, actor_kind, actor_id, action, outcome, target_type, target_id, metadata
        ) VALUES (
          ${params.mailboxId}::uuid,
          ${outbox.conversation_id}::uuid,
          ${outbox.command_id}::uuid,
          ${actor.kind},
          ${actor.id}::uuid,
          'command.send.cancelled',
          'confirmed',
          'outbox_submission',
          ${outbox.id}::uuid,
          ${{
            disposition: params.input.disposition,
            scheduledAt: toIso(outbox.requested_at),
            nextAttemptAt: toIso(outbox.scheduled_at),
          }}::jsonb
        )
      `;
      await audit.record(
        {
          action: "mail.scheduled_send.cancel",
          outcome: "allowed",
          actor: auditActorFromRequest(params.context),
          target: { type: "mailbox", id: params.mailboxId },
          requestId: params.context.requestId ?? `mail-scheduled-send:${outbox.id}`,
          metadata: {
            scheduledSendId: outbox.id,
            commandId: outbox.command_id,
            draftId: outbox.draft_id,
            disposition: params.input.disposition,
            scheduledAt: toIso(outbox.requested_at),
            nextAttemptAt: toIso(outbox.scheduled_at),
          },
        },
        tx,
      );
      return ok({ disposition: params.input.disposition, draftId: outbox.draft_id, projectionSnapshotId });
    });
    if (!result.ok) return result;
    if (result.data.projectionSnapshotId) {
      try {
        await enqueueDraftProjectionSnapshot(result.data.projectionSnapshotId);
      } catch (error) {
        log.warn("Immediate restored-draft projection enqueue failed; the reconciliation sweep will retry it", {
          draftId: result.data.draftId,
          error,
        });
      }
    }
    mailLive.wake();
    return ok({ disposition: result.data.disposition, draftId: result.data.draftId });
  } catch {
    return fail(err.internal("Failed to cancel scheduled message"));
  }
};

export const cancelScheduledSend = (params: {
  context: MailRequestContext;
  mailboxId: string;
  scheduledSendId: string;
  input: CancelScheduledSendInput;
}): Promise<Result<CancelScheduledSendResult>> => cancelScheduledSendBy(params);

export const cancelSendCommand = (params: { context: MailRequestContext; mailboxId: string; commandId: string }): Promise<Result<void>> =>
  cancelScheduledSendBy({ ...params, input: { disposition: "draft" } }).then((result) => (result.ok ? ok() : result));
