import { sql } from "@k2b/cloud";
import { z } from "zod";
import { conversationVisibleTo, type MailboxAccess } from "./access";
import { eligibleAssignment, listLapsedAssignees } from "./collaborators";
import { submissionNeedsAttention } from "./conversation-timeline";
import { loadAggregatedViewScope, staysInAggregatedViewsAggregate } from "./folder-display";
import { isFollowUpMessage } from "./follow-up-scope";
import type { ConversationViewCounts } from "./messages";

const doneByFolderSchema = z.preprocess(
  (value) => (typeof value === "string" ? JSON.parse(value) : value),
  z.record(z.uuid(), z.number().int().nonnegative()),
);

/**
 * The view counts, the conversations assigned to the reader that wait for a reply (Assigned to me's second group),
 * and, per folder, the done conversations its list leaves out.
 */
export type MailboxConversationCounts = { views: ConversationViewCounts; mineWaiting: number; doneByFolder: Record<string, number> };

/** The authoritative query, also used to measure the prepared statement on a fixture transaction. */
export const queryConversationViewCounts = async (
  params: {
    mailboxId: string;
    currentUserId: string;
    visibility: MailboxAccess;
  },
  db: typeof sql,
): Promise<MailboxConversationCounts> => {
  const [lapsedAssignees, aggregatedScope] = await Promise.all([
    listLapsedAssignees({ mailboxIds: [params.mailboxId], db }),
    loadAggregatedViewScope([params.mailboxId], db),
  ]);
  const [row] = await db<
    {
      needs_action: number;
      mine: number;
      mine_waiting: number;
      unassigned: number;
      waiting: number;
      done: number;
      snoozed: number;
      send_problems: number;
      recently_active: number;
      kept: number;
      done_by_folder: unknown;
    }[]
  >`
      WITH scope AS MATERIALIZED (
        SELECT
          c.id,
          c.work_status,
          c.snoozed_until,
          bool_or(${isFollowUpMessage(sql`placement`, sql`outbox.id IS NOT NULL`, params.mailboxId)}) AS follow_up,
          bool_or(${submissionNeedsAttention(sql`outbox`)}) AS send_problem,
          ${staysInAggregatedViewsAggregate(sql`placement.folder_id`, aggregatedScope)} AS aggregated,
          -- The folders a done conversation lies in: their lists leave it out and count it in their footer.
          -- Only done conversations collect them, so the open ones add no work.
          array_agg(placement.folder_id) FILTER (WHERE c.work_status = 'done' AND placement.folder_id IS NOT NULL) AS done_folder_ids
        FROM mail.conversations c
        JOIN mail.conversation_messages link ON link.conversation_id = c.id
        LEFT JOIN mail.message_placements placement
          ON placement.message_id = link.message_id
         AND placement.deleted_at IS NULL
        LEFT JOIN mail.outbox_submissions outbox
          ON outbox.message_id = link.message_id
         AND outbox.state <> 'cancelled'
        WHERE c.mailbox_id = ${params.mailboxId}::uuid
          AND ${conversationVisibleTo(params.visibility, sql`c.id`)}
        GROUP BY c.id
        -- A conversation counts while one of its messages is filed somewhere or on its way out.
        HAVING bool_or(placement.message_id IS NOT NULL OR outbox.id IS NOT NULL)
      ), assignments AS (
        -- Reduce once per visible conversation. Repeating correlated EXISTS in the count filters
        -- would probe the assignment index three times for every open conversation, even in an empty queue.
        SELECT scope.id,
          bool_or(a.principal_id = ${params.currentUserId}::uuid) AS mine,
          bool_or(${eligibleAssignment(lapsedAssignees, sql`${params.mailboxId}::uuid`)}) AS assigned
        FROM scope
        JOIN mail.conversation_assignees a ON a.conversation_id = scope.id
        WHERE scope.follow_up AND scope.work_status <> 'done'
          AND (scope.snoozed_until IS NULL OR scope.snoozed_until <= now())
        GROUP BY scope.id
      )
      SELECT
        COUNT(*) FILTER (
          WHERE scope.aggregated
            AND scope.follow_up
            AND scope.work_status = 'needs_action'
            AND (scope.snoozed_until IS NULL OR scope.snoozed_until <= now())
        )::int AS needs_action,
        COUNT(*) FILTER (
          WHERE scope.follow_up
            AND assignments.mine
            AND scope.work_status <> 'done'
            AND (scope.snoozed_until IS NULL OR scope.snoozed_until <= now())
        )::int AS mine,
        COUNT(*) FILTER (
          WHERE scope.follow_up
            AND assignments.mine
            AND scope.work_status = 'waiting'
            AND (scope.snoozed_until IS NULL OR scope.snoozed_until <= now())
        )::int AS mine_waiting,
        COUNT(*) FILTER (
          WHERE scope.aggregated
            AND scope.follow_up
            AND assignments.assigned IS NOT TRUE
            AND scope.work_status <> 'done'
            AND (scope.snoozed_until IS NULL OR scope.snoozed_until <= now())
        )::int AS unassigned,
        COUNT(*) FILTER (
          WHERE scope.aggregated
            AND scope.follow_up
            AND scope.work_status = 'waiting'
            AND (scope.snoozed_until IS NULL OR scope.snoozed_until <= now())
        )::int AS waiting,
        COUNT(*) FILTER (WHERE scope.aggregated AND scope.work_status = 'done')::int AS done,
        COUNT(*) FILTER (WHERE scope.aggregated AND scope.follow_up AND scope.snoozed_until > now())::int AS snoozed,
        COUNT(*) FILTER (WHERE scope.send_problem)::int AS send_problems,
        COUNT(*) FILTER (WHERE scope.aggregated)::int AS recently_active,
        (SELECT COUNT(*)::int FROM mail.conversation_keeps keep
          WHERE keep.mailbox_id = ${params.mailboxId}::uuid AND ${conversationVisibleTo(params.visibility, sql`keep.conversation_id`)}) AS kept,
        (SELECT jsonb_object_agg(by_folder.folder_id, by_folder.conversations)
          FROM (
            SELECT folder_id, COUNT(*)::int AS conversations
            FROM (
              -- Multiple messages of a conversation can share a folder.
              SELECT DISTINCT id, unnest(done_folder_ids) AS folder_id
              FROM scope WHERE work_status = 'done'
            ) done
            GROUP BY folder_id
          ) by_folder) AS done_by_folder
      FROM scope
      LEFT JOIN assignments ON assignments.id = scope.id
    `;
  const views = {
    needs_action: row?.needs_action ?? 0,
    mine: row?.mine ?? 0,
    unassigned: row?.unassigned ?? 0,
    waiting: row?.waiting ?? 0,
    done: row?.done ?? 0,
    snoozed: row?.snoozed ?? 0,
    send_problems: row?.send_problems ?? 0,
    recently_active: row?.recently_active ?? 0,
    kept: row?.kept ?? 0,
  };
  return { views, mineWaiting: row?.mine_waiting ?? 0, doneByFolder: doneByFolderSchema.parse(row?.done_by_folder ?? {}) };
};
