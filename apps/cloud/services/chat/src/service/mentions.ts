import { sql } from "@k2b/cloud";
import {
  accountOfObjectSql,
  buildAccessServiceAccountCondition,
  err,
  fail,
  getEffectivePermissions,
  ok,
  organizationAccountSql,
  ownAccountOfPersonSql,
  signInAccountOfAppSql,
} from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import { principalLabel } from "@k2b/cloud/shared";
import type { ChatContext, ConversationContext, ConversationRow } from "./access";
import { conversationAccess, messages, subjectPrincipal } from "./access";
import { type Mention, MentionCandidateQuerySchema, PEOPLE_PAGE_SIZE } from "./contracts";
import { canReadThread } from "./thread-access";
import { findThread, threadNotFound } from "./threads";

type Person = { type: "user" | "service_account"; id: string; name: string; agent: boolean };
const key = (principal: Mention["principal"]) => `${principal.type}:${principal.id}`;
const label = (person: Person, locale?: string) =>
  principalLabel(
    {
      principal: person.type === "user" ? { type: "user", userId: person.id } : { type: "service_account", serviceAccountId: person.id },
      displayName: person.name,
    },
    locale,
  );
/**
 * Who can be mentioned at all, before anyone asks whether they read the chat. Accounts of the organization carry the mark of
 * an agent. In a system chat the owning app decides who reads, so an account of a person or an object is named only to
 * whoever knows it already: its owner, or everyone once it wrote there or if it belongs to this chat.
 *
 * `offered` lists suggestions, and an account of a person is suggested to nobody but its owner.
 */
const eligiblePeople = (db: typeof sql, context: ChatContext, conversation: ConversationRow, offered: boolean) => {
  const asker = context.accessSubject.type === "user" ? context.accessSubject.userId : null;
  const known = db`(${conversation.kind === "chat"} OR (sa.owned_by_type = 'chat.conversation' AND sa.owned_by_id = ${conversation.short_id})
    OR EXISTS (SELECT 1 FROM chat.messages written WHERE written.conversation_id = ${conversation.id}::uuid
      AND written.author_type = 'service_account' AND written.author_id = sa.id))`;
  return db`
  SELECT 'user'::text AS type, u.id, COALESCE(NULLIF(u.display_name, ''), u.uid) AS name, false AS agent
    FROM auth.users u WHERE u.account_expires IS NULL OR u.account_expires > now()
  UNION ALL
  SELECT 'service_account'::text AS type, sa.id, sa.name, ${organizationAccountSql()} AS agent
    FROM auth.service_accounts sa WHERE sa.status = 'active' AND NOT ${signInAccountOfAppSql()} AND (
      ${organizationAccountSql()}
      OR (${ownAccountOfPersonSql()} AND (sa.owned_by_user_id = ${asker}::uuid OR (${!offered} AND ${known})))
      OR (${accountOfObjectSql()} AND ${known}))`;
};

export const validateMentions = async (db: typeof sql, context: ChatContext, conversation: ConversationRow, mentions: Mention[]) => {
  if (!mentions.length) return ok<Mention[]>([]);
  const people = await db<Person[]>`SELECT p.* FROM (${eligiblePeople(db, context, conversation, false)}) p
    WHERE (p.type = 'user' AND p.id = ANY(${toPgUuidArray(mentions.filter((m) => m.principal.type === "user").map((m) => m.principal.id))}::uuid[]))
      OR (p.type = 'service_account' AND p.id = ANY(${toPgUuidArray(mentions.filter((m) => m.principal.type === "service_account").map((m) => m.principal.id))}::uuid[]))`;
  // System targets need only exist. Resource readers run with the reader's own authority when they open the message.
  // Ordinary threads share conversation membership; use the same principal/group evaluator as live delivery.
  const permissions =
    conversation.kind === "chat"
      ? await getEffectivePermissions(
          {
            accessIds: db`SELECT access_id FROM chat.conversation_access WHERE conversation_id = ${conversation.id}::uuid AND role = 'member'`,
            subjects: people.map((person) =>
              person.type === "user"
                ? { type: "user" as const, userId: person.id }
                : { type: "service_account" as const, serviceAccountId: person.id },
            ),
          },
          db,
        )
      : null;
  const allowed = new Set(
    people.filter((_, i) => permissions === null || (permissions[i] !== undefined && permissions[i] !== "none")).map(key),
  );
  // A mention of someone who cannot read the thread (any more) is dropped, not refused: the message still goes out,
  // and nobody learns more than before. Only the remaining people find it under "For you".
  return ok(mentions.filter((mention) => allowed.has(key(mention.principal))));
};
const candidates = async (context: ConversationContext & { query?: unknown }) => {
  const admission = await conversationAccess(context, "read");
  if (!admission.ok) return admission;
  const parsed = MentionCandidateQuerySchema.safeParse(context.query ?? {});
  if (!parsed.success) return fail(err.badInput(messages(context).invalidInput));
  const self = subjectPrincipal(context.accessSubject);
  return sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (db) => {
    const allowed = await admission.data.read(db);
    if (!allowed.ok) return allowed;
    const thread = parsed.data.thread === "general" ? null : await findThread(db, allowed.data.id, parsed.data.thread, context);
    if (parsed.data.thread !== "general" && !thread) return threadNotFound(context);
    if (!(await canReadThread(db, context, thread?.id ?? null))) return threadNotFound(context);
    const pattern = `(^|\\m)${parsed.data.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
    const rows = await db<Person[]>`SELECT p.* FROM (${eligiblePeople(db, context, allowed.data, true)}) p
      WHERE NOT (p.type = ${self.type} AND p.id = ${self.id}::uuid) AND p.name ~* ${pattern}
        AND (EXISTS (SELECT 1 FROM chat.messages m WHERE m.conversation_id = ${allowed.data.id}::uuid
          AND m.author_type = p.type AND m.author_id = p.id)
          OR (${allowed.data.kind === "chat"} AND EXISTS (SELECT 1 FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
            WHERE ca.conversation_id = ${allowed.data.id}::uuid AND ca.role = 'member' AND a.permission IN ('read', 'write', 'admin')
              AND ((p.type = 'user' AND a.user_id = p.id) OR (p.type = 'service_account' AND ${buildAccessServiceAccountCondition({
                serviceAccountId: db`p.id`,
                columns: { serviceAccountId: db`a.service_account_id`, basisId: db`a.basis_id`, basisInherited: db`a.basis_inherited` },
              })})))))
      ORDER BY lower(p.name), p.type, p.id LIMIT ${PEOPLE_PAGE_SIZE}`;
    // An author who left an ordinary chat cannot read it any more and is no candidate; system chats decide reading
    // when the mentioned person opens the message.
    const permissions =
      allowed.data.kind === "chat"
        ? await getEffectivePermissions(
            {
              accessIds: db`SELECT access_id FROM chat.conversation_access WHERE conversation_id = ${allowed.data.id}::uuid AND role = 'member'`,
              subjects: rows.map((person) =>
                person.type === "user"
                  ? { type: "user" as const, userId: person.id }
                  : { type: "service_account" as const, serviceAccountId: person.id },
              ),
            },
            db,
          )
        : null;
    const readers = rows.filter((_, i) => permissions === null || (permissions[i] !== undefined && permissions[i] !== "none"));
    return ok({
      items: readers.map((person) => ({
        principal: { type: person.type, id: person.id },
        name: label(person, context.locale),
        agent: person.agent,
      })),
    });
  });
};
export const mentions = { candidates };
