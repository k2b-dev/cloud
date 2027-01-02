import { lazySync, sql } from "@k2b/cloud";
import { createAccess } from "@k2b/cloud/server";
import { audit, logger, trace } from "@k2b/cloud/services";
import {
  type ConversationRow,
  canHoldConversation,
  changeLevel,
  conversationMemberAccess,
  conversationObject,
  holdsConversation,
  memberServices,
  memberUsers,
} from "./access";
import { chatLive } from "./live";
import { appendMessage, personSnapshots } from "./message-store";

const BATCH_SIZE = 100;
export const ORPHAN_CLEANUP_BATCH = BATCH_SIZE;
export const cleanupAttachments = async (db: typeof sql = sql, now = new Date()) => {
  const before = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const rows = await db<{ id: string }[]>`DELETE FROM chat.attachments WHERE id IN (
    SELECT id FROM chat.attachments WHERE message_id IS NULL AND created_at < ${before}
    ORDER BY created_at, id LIMIT ${ORPHAN_CLEANUP_BATCH} FOR UPDATE SKIP LOCKED
  ) RETURNING id`;
  return rows.length;
};
/** A retry key is replayable for 24 hours; expired receipts are pruned in bounded maintenance batches. */
export const cleanupMessageMutations = async (db: typeof sql = sql, now = new Date()) => {
  const before = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const rows = await db`DELETE FROM chat.message_mutations WHERE (conversation_id, principal_type, principal_id, client_id) IN (
    SELECT conversation_id, principal_type, principal_id, client_id FROM chat.message_mutations WHERE created_at < ${before}
    ORDER BY created_at LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
  ) RETURNING client_id`;
  return rows.length;
};
const log = logger("chat:maintenance");
export type ReconcileResult = {
  conversations: number;
  participantsRemoved: number;
  countsFixed: number;
  managersAssigned: number;
  failed: number;
  attachmentsRemoved: number;
};
export const reconcile = async (run: { signal: AbortSignal; heartbeat: () => unknown }): Promise<ReconcileResult> => {
  const result: ReconcileResult = {
    conversations: 0,
    participantsRemoved: 0,
    countsFixed: 0,
    managersAssigned: 0,
    failed: 0,
    attachmentsRemoved: 0,
  };
  if (!run.signal.aborted) result.attachmentsRemoved = await cleanupAttachments();
  let cursor: string | null = null;
  while (!run.signal.aborted) {
    const rows: { id: string }[] = await sql<{ id: string }[]>`SELECT id FROM chat.conversations
      WHERE kind = 'chat' AND ${cursor ? sql`id > ${cursor}::uuid` : sql`true`} ORDER BY id LIMIT ${BATCH_SIZE}`;
    if (!rows.length) break;
    for (const entry of rows) {
      if (run.signal.aborted) break;
      try {
        const changed = await sql.begin(async (db) => {
          const [row] = await db<ConversationRow[]>`SELECT * FROM chat.conversations WHERE id = ${entry.id}::uuid FOR UPDATE`;
          if (!row || row.kind === "system") return null;
          // Deleted direct members stay as markers for Former account in derived titles.
          // Participant readers must check access or join the matching identity table.
          const removed = await db<{ principal_id: string }[]>`DELETE FROM chat.participants p WHERE p.conversation_id = ${row.id}::uuid
          AND NOT (p.origin = 'direct' AND (
            (p.principal_type = 'user' AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p.principal_id))
            OR (p.principal_type = 'service_account' AND NOT EXISTS (SELECT 1 FROM auth.service_accounts sa WHERE sa.id = p.principal_id))))
          AND NOT (
            (p.principal_type = 'user' AND EXISTS (SELECT 1 FROM (${memberUsers(row.id, db)}) members WHERE members.id = p.principal_id))
            OR (p.principal_type = 'service_account' AND EXISTS (SELECT 1 FROM (${memberServices(row.id, db)}) members WHERE members.id = p.principal_id)))
          RETURNING principal_id`;
          const fixed = await db<{ id: string }[]>`WITH counted AS (
            SELECT (SELECT COUNT(*)::int FROM (${memberUsers(row.id, db)}) members)
              + (SELECT COUNT(*)::int FROM (${memberServices(row.id, db)}) members) AS count)
          UPDATE chat.conversations SET member_count = counted.count FROM counted
          WHERE id = ${row.id}::uuid AND member_count <> counted.count RETURNING id`;
          const [manager] = await db<
            { id: string }[]
          >`SELECT a.id FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
          LEFT JOIN auth.users u ON u.id = a.user_id LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
          WHERE ca.conversation_id = ${row.id}::uuid AND ca.role = 'member' AND a.permission = 'admin'
            AND ${canHoldConversation(db)} LIMIT 1`;
          let assigned = false;
          if (!manager) {
            const [successor] = await db<{ id: string; principal_type: "user" | "service_account"; access_id: string | null }[]>`
            WITH candidates AS (
              SELECT everyone.id, everyone.principal_type FROM (
                SELECT id, 'user' AS principal_type FROM (${memberUsers(row.id, db)}) people
                UNION ALL SELECT id, 'service_account' FROM (${memberServices(row.id, db)}) services
              ) everyone
              LEFT JOIN auth.users u ON everyone.principal_type = 'user' AND u.id = everyone.id
              LEFT JOIN auth.service_accounts sa ON everyone.principal_type = 'service_account' AND sa.id = everyone.id
              WHERE ${holdsConversation(db)}
            )
            SELECT members.id, members.principal_type,
              (SELECT ca.access_id FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
              WHERE ca.conversation_id = ${row.id}::uuid AND ca.role = 'member'
                AND ((members.principal_type = 'user' AND a.user_id = members.id)
                  OR (members.principal_type = 'service_account' AND a.service_account_id = members.id))
              ORDER BY ca.access_id LIMIT 1) AS access_id
            FROM candidates members LEFT JOIN chat.participants p ON p.conversation_id = ${row.id}::uuid
              AND p.principal_type = members.principal_type AND p.principal_id = members.id
            ORDER BY (p.joined_seq IS NULL), p.joined_seq, members.id, members.principal_type LIMIT 1`;
            if (successor) {
              const subject =
                successor.principal_type === "user"
                  ? { type: "user" as const, userId: successor.id }
                  : { type: "service_account" as const, serviceAccountId: successor.id };
              let returned: string[] = [];
              if (successor.access_id) {
                const updated = await changeLevel(db, row, successor.access_id, "admin");
                if (!updated.ok) throw new Error(updated.error.message);
                returned = updated.data;
              } else {
                const access = await createAccess(
                  {
                    principal: subject,
                    permission: "admin",
                    resourceAccess: conversationMemberAccess(row, db),
                    // Nobody asks. `holdsConversation()` never chooses the account of a person.
                    requestedBy: null,
                    object: conversationObject(row),
                  },
                  db,
                );
                if (!access.ok) throw new Error(access.error.message);
                await db`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
                VALUES (${row.id}::uuid, ${access.data.id}::uuid, 'member', ${successor.principal_type}, ${successor.id}::uuid)`;
              }
              await db`INSERT INTO chat.participants (principal_type, principal_id, conversation_id, origin, joined_seq)
              SELECT ${successor.principal_type}, ${successor.id}::uuid, id, 'direct', seq_head FROM chat.conversations WHERE id = ${row.id}::uuid
              ON CONFLICT (principal_type, principal_id, conversation_id) DO UPDATE SET origin = 'direct'`;
              const [member] = await personSnapshots(db, [successor.id], successor.principal_type);
              await appendMessage(
                db,
                row,
                { accessSubject: subject },
                { kind: "system", system: { code: "manager_assigned", params: { member: member! } } },
                [successor.principal_type === "user" ? successor.id : `service_account:${successor.id}`, ...returned],
              );
              await audit.record(
                {
                  action: "chat.member.succession",
                  outcome: "allowed",
                  actor: { uid: "chat-maintenance" },
                  target: { type: "chat_conversation", id: row.short_id },
                },
                db,
              );
              assigned = true;
            }
          }
          return { removed: removed.length, fixed: fixed.length, assigned };
        });
        if (changed) {
          result.conversations++;
          result.participantsRemoved += changed.removed;
          result.countsFixed += changed.fixed;
          result.managersAssigned += Number(changed.assigned);
          if (changed.assigned) chatLive.wake();
        }
      } catch (error) {
        result.failed++;
        log.error("Chat membership reconciliation failed", {
          conversationId: entry.id,
          error,
        });
      }
      await run.heartbeat();
    }
    cursor = rows.at(-1)!.id;
    if (rows.length < BATCH_SIZE) break;
  }
  while (!run.signal.aborted) {
    const removed = await cleanupMessageMutations();
    if (removed > 0) await run.heartbeat();
    if (removed < BATCH_SIZE) break;
  }
  return result;
};

const ID = "chat-maintenance";
const scheduler = lazySync((sync) =>
  sync.scheduler({ id: ID, delivery: { ackWaitMs: 60_000, maxAttempts: 3, backoffMs: [5_000, 15_000] } }),
);
let worker: Awaited<ReturnType<ReturnType<typeof scheduler>["process"]>> | undefined;
export const maintenanceLifecycle = {
  async start() {
    await scheduler().create({
      id: ID,
      cron: "*/15 * * * *",
      timezone: "UTC",
      misfire: "latest",
      meta: { appId: "chat", family: "chat:maintenance", source: ID, label: "Chat membership maintenance" },
      async process(context) {
        await trace.withSpan(
          {
            spanKey: trace.syncSpanKey("scheduler", ID, context.runId),
            name: "Chat membership maintenance",
            source: ID,
            appId: "chat",
            category: "schedule",
          },
          () => reconcile({ signal: context.signal, heartbeat: () => context.heartbeat() }),
          { summarize: (result) => result },
        );
      },
    });
    worker ??= await scheduler().process();
  },
  async stop() {
    const current = worker;
    worker = undefined;
    current?.stop();
    await current?.drain();
  },
};
