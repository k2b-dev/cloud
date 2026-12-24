import { sql } from "@k2b/cloud";
import { err, fail, ok } from "@k2b/cloud/server";
import {
  boundConversation,
  type ChatContext,
  type ConversationContext,
  capPermission,
  conversationAccess,
  isMember,
  messages,
  personalChannelKey,
  subjectPrincipal,
} from "./access";
import { PersonalConversationSchema, SidebarPreferencesSchema } from "./contracts";
import { projectConversation } from "./conversations";
import { chatLive } from "./live";

// Every personal mutation uses the same account lock, including a first pin with no participant row yet.
const lock = async (context: ChatContext, db: typeof sql) => {
  const self = subjectPrincipal(context.accessSubject);
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${`chat.personal:${self.type}:${self.id}`}, 0))`;
  return self;
};
const publish = async (context: ChatContext, db: typeof sql) => {
  await chatLive.publish(db, { key: personalChannelKey(context.accessSubject), data: { type: "personal" } });
};
export const allowedPersonal = (context: ChatContext) => {
  const bound = boundConversation(context.actor);
  return bound.ok && bound.data === null && capPermission("read", context.actor) !== "none";
};
const preferences = async (context: ChatContext, db: typeof sql = sql) => {
  if (!allowedPersonal(context)) return fail(err.forbidden(messages(context).forbidden));
  const self = subjectPrincipal(context.accessSubject);
  const [row] = await db<{ collapsed_sections: unknown }[]>`SELECT collapsed_sections FROM chat.account_prefs
    WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid`;
  return ok(SidebarPreferencesSchema.parse({ collapsed: row?.collapsed_sections ?? [] }));
};
const savePreferences = async (input: ChatContext & { input: unknown }) => {
  if (!allowedPersonal(input)) return fail(err.forbidden(messages(input).forbidden));
  const parsed = SidebarPreferencesSchema.safeParse(input.input);
  if (!parsed.success) return fail(err.badInput(messages(input).invalidInput));
  const result = await sql.begin(async (db) => {
    const self = await lock(input, db);
    await db`INSERT INTO chat.account_prefs (principal_type, principal_id, collapsed_sections)
      VALUES (${self.type}, ${self.id}::uuid, ${JSON.stringify(parsed.data.collapsed)}::text::jsonb)
      ON CONFLICT (principal_type, principal_id) DO UPDATE SET collapsed_sections = EXCLUDED.collapsed_sections`;
    await chatLive.publish(db, { key: personalChannelKey(input.accessSubject), data: { type: "preferences", ...parsed.data } });
    return preferences(input, db);
  });
  chatLive.wake();
  return result;
};
const update = async (input: ConversationContext & { input: unknown }) => {
  if (!allowedPersonal(input)) return fail(err.forbidden(messages(input).forbidden));
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  if (!(await isMember({ ...input, conversationId: admission.data.id }))) return fail(err.forbidden(messages(input).forbidden));
  const parsed = PersonalConversationSchema.safeParse(input.input);
  if (!parsed.success) return fail(err.badInput(messages(input).invalidInput));
  const data = parsed.data;
  const result = await sql.begin(async (db) => {
    const self = await lock(input, db);
    const allowed = await admission.data.current(db);
    if (!allowed.ok) return allowed;
    const row = allowed.data;
    if (row.kind === "system" || !(await isMember({ ...input, conversationId: row.short_id, permissions: allowed.data.permissions })))
      return fail(err.forbidden(messages(input).forbidden));
    // Validate the relative target before making any write. Archived pins keep their position in this same order.
    const target = data.before ?? data.after;
    const [neighbor] = target
      ? await db<
          { pinned_rank: number }[]
        >`SELECT p.pinned_rank FROM chat.participants p JOIN chat.conversations c ON c.id = p.conversation_id
        WHERE p.principal_type = ${self.type} AND p.principal_id = ${self.id}::uuid AND p.pinned_rank IS NOT NULL AND c.short_id = ${target}`
      : [];
    if (target && (target === admission.data.id || !neighbor)) return fail(err.badInput(messages(input).invalidInput));
    // Match readAll's global participant lock order before a pin mutation touches multiple rows.
    if (data.pinned === true)
      await db`SELECT conversation_id FROM chat.participants
      WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid
        AND (pinned_rank IS NOT NULL OR conversation_id = ${row.id}::uuid)
      ORDER BY conversation_id FOR UPDATE`;
    await db`INSERT INTO chat.participants (principal_type, principal_id, conversation_id, origin, joined_seq)
      VALUES (${self.type}, ${self.id}::uuid, ${row.id}::uuid, 'ondemand', ${row.seq_head}) ON CONFLICT DO NOTHING`;
    if (data.archived !== undefined)
      await db`UPDATE chat.participants SET archived_at = ${data.archived ? db`COALESCE(archived_at, now())` : db`NULL`}
        WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid AND conversation_id = ${row.id}::uuid`;
    if (data.pinned === false)
      await db`UPDATE chat.participants SET pinned_rank = NULL
        WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid AND conversation_id = ${row.id}::uuid`;
    if (data.pinned === true) {
      // Re-rank in SQL without loading every pin or accepting an unbounded order array.
      // An omitted neighbor keeps an existing pin in place; null deliberately moves it to the end.
      await db`WITH target AS (
        SELECT COALESCE(${neighbor?.pinned_rank ?? null}::int,
          ${data.before === undefined ? db`(SELECT pinned_rank FROM chat.participants WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid AND conversation_id = ${row.id}::uuid)` : db`NULL::int`},
          (SELECT COALESCE(MAX(pinned_rank), -1) + 1 FROM chat.participants WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid)) AS rank
      ), ranked AS (
        SELECT p.conversation_id, row_number() OVER (ORDER BY
          CASE WHEN p.conversation_id = ${row.id}::uuid THEN target.rank ELSE p.pinned_rank END,
          CASE WHEN p.conversation_id = ${row.id}::uuid THEN ${data.after ? 2 : 0} ELSE 1 END, p.conversation_id) - 1 AS rank
        FROM chat.participants p CROSS JOIN target
        WHERE p.principal_type = ${self.type} AND p.principal_id = ${self.id}::uuid AND (p.pinned_rank IS NOT NULL OR p.conversation_id = ${row.id}::uuid)
      ) UPDATE chat.participants p SET pinned_rank = ranked.rank FROM ranked
        WHERE p.principal_type = ${self.type} AND p.principal_id = ${self.id}::uuid AND p.conversation_id = ranked.conversation_id`;
    }
    await publish(input, db);
    const current = await admission.data.read(db);
    if (!current.ok) return current;
    return projectConversation(
      { ...input, conversationId: current.data.short_id },
      { ...current.data, permission: allowed.data.permission },
      db,
    );
  });
  if (result.ok) chatLive.wake();
  return result;
};
export const personal = { update, preferences, savePreferences };
