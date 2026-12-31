import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import { isInPerson } from "../../server/in-person";
import type { RequestAuthority } from "../../server/middleware/auth";
import {
  type AccessDb,
  type AccessPrincipalColumns,
  type AccessSubject,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  buildAccessPrincipalTierConditions,
} from "../../server/services/access";
import { accountLockedSql } from "../../services/account-lock";
import { toPgTextArray } from "../../services/postgres";
import { AGENT_ACCESS_LEVELS, type AgentAccessLevel } from "./contracts";
import { AGENT_KINDS, type AgentKind } from "./kinds";

/**
 * What somebody may do with a chat, from nothing to everything. Each level includes the ones before it.
 *
 * - `none`: the chat does not exist for them. An answer never tells it apart from a chat that was deleted.
 * - `read`: see the chat in lists and in the search, and read its messages, files and results. Nothing that writes,
 *   answers, starts or deletes.
 * - `use`: everything else in the chat: write, answer questions and approvals, stop and repeat a turn, add and change
 *   files, start Code, rename, pin and file it.
 * - `manage`: also delete the chat and set it up.
 */
export const CHAT_LEVELS = ["none", "read", "use", "manage"] as const;
export type ChatLevel = (typeof CHAT_LEVELS)[number];

/** Whether `level` is enough where `needed` is required. A level that nobody knows is never enough. */
export const chatLevelReaches = (level: ChatLevel, needed: ChatLevel): boolean => {
  const [has, needs] = [CHAT_LEVELS.indexOf(level), CHAT_LEVELS.indexOf(needed)];
  return has >= 0 && needs >= 0 && has >= needs;
};

/**
 * Why somebody has less than they would have another way. `only_in_person`: it is their own private chat, but only they
 * themselves may write in it, in the browser or in the mobile app (`isInPerson`), and no program or agent for them.
 */
export type ChatLevelReason = "only_in_person";

/** `reason` is set exactly when only the way of acting holds the level down. */
export type ChatAccess = { level: ChatLevel; reason: ChatLevelReason | null };

/** What "Use" and "Manage" at a shared agent allow in the chats that its people share. */
const LEVEL_OF_GRANT = { read: "use", admin: "manage" } as const satisfies Record<AgentAccessLevel, ChatLevel>;

type Asker = { subject: AccessSubject; actingAccountId: string | null; inPerson: boolean };
type ChatCase = ChatAccess & { holds: SQLQuery };
type KindFacts = (typeof AGENT_KINDS)[AgentKind];

/** Null when nobody is signed in, and when the acting account and the rights of the request contradict each other. */
export const askerOf = (authority: RequestAuthority | null): Asker | null => {
  if (!authority) return null;
  const { actor, accessSubject: subject } = authority;
  if (actor.kind === "user") {
    if (subject.type !== "user" || subject.userId !== actor.user.id) return null;
    return { subject, actingAccountId: subject.delegatedByServiceAccountId ?? null, inPerson: isInPerson(authority) };
  }
  const { serviceAccount: account, delegatedUser } = actor;
  const same =
    subject.type === "user"
      ? subject.userId === delegatedUser?.id && (subject.delegatedByServiceAccountId ?? account.id) === account.id
      : subject.serviceAccountId === account.id && delegatedUser === null;
  return same ? { subject, actingAccountId: account.id, inPerson: isInPerson(authority) } : null;
};

const personCounts = (userId: SQLQuery) => sql`(NOT ${accountLockedSql(userId)} AND NOT EXISTS (
  SELECT 1 FROM auth.users expired WHERE expired.id = ${userId} AND expired.account_expires <= now()))`;

/**
 * The accounts behind the request still count now. A sign-in checks this too, but a stream, a queue or a transaction can
 * outlive it.
 */
export const askerCounts = ({ subject, actingAccountId }: Asker): SQLQuery => {
  if (subject.type === "service_account")
    return sql`EXISTS (SELECT 1 FROM auth.service_accounts asking WHERE asking.id = ${subject.serviceAccountId}::uuid
      AND asking.status = 'active' AND asking.account_access = 'own'
      AND (asking.owned_by_user_id IS NULL OR ${personCounts(sql`asking.owned_by_user_id`)}))`;
  const person = personCounts(sql`${subject.userId}::uuid`);
  if (actingAccountId === null) return person;
  return sql`(${person} AND EXISTS (SELECT 1 FROM auth.service_accounts asking WHERE asking.id = ${actingAccountId}::uuid
    AND asking.status = 'active' AND asking.account_access = 'owner' AND asking.owned_by_user_id = ${subject.userId}::uuid))`;
};

export const isOfKind = (facts: KindFacts) =>
  sql`((agent.owner_user_id IS NOT NULL) = ${facts.owned} AND agent.private_chats = ${facts.privateChats})`;

const grantColumns = (): AccessPrincipalColumns & { permission: SQLQuery } => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
});

/** The agents of a kind at which the subject has one of the levels. A public entry never counts. */
export const agentsWithGrant = (subject: AccessSubject, facts: KindFacts, levels: readonly AgentAccessLevel[]) => {
  const grant = { subject, columns: grantColumns() };
  return sql`ARRAY(SELECT agent.id FROM ai.agents agent
    JOIN ai.agent_access entry ON entry.agent_id = agent.id
    JOIN auth.access a ON a.id = entry.access_id
    WHERE ${isOfKind(facts)} AND ${buildAccessPrincipalCondition(grant)} AND NOT ${buildAccessPrincipalTierConditions(grant).public}
      AND ${buildAccessPrincipalPermission(grant)}::text = ANY(${toPgTextArray([...levels])}::text[]))`;
};

/**
 * The one description of the rule: every way to a chat and the level it gives, the highest level first. The first case
 * that holds decides, and without one it is `none`.
 *
 * Each case names all it needs, so a chat in a state that must not exist fits none of them: a private chat without its
 * person or without its agent, or a person in a chat whose agent has no private ones. Every `= ANY(ARRAY(…))` is looked up
 * once for the whole query, and the index of its column can answer it.
 */
const chatCases = ({ subject, inPerson }: Asker, column: (name: string) => SQLQuery): ChatCase[] => {
  const [agentId, privateTo] = [column("agent_id"), column("private_to")];
  const cases: ChatCase[] = [];
  const add = (level: ChatLevel, holds: SQLQuery, reason: ChatLevelReason | null = null) => cases.push({ level, reason, holds });

  const startedBy =
    subject.type === "user"
      ? sql`${column("created_by_user_id")} = ${subject.userId}::uuid`
      : sql`${column("created_by_service_account_id")} = ${subject.serviceAccountId}::uuid`;
  add("manage", sql`(${agentId} IS NULL AND ${privateTo} IS NULL AND ${startedBy})`);

  for (const facts of Object.values(AGENT_KINDS)) {
    if (facts.owned) {
      if (subject.type !== "user") continue;
      const own = sql`ARRAY(SELECT agent.id FROM ai.agents agent WHERE ${isOfKind(facts)} AND agent.owner_user_id = ${subject.userId}::uuid)`;
      add("manage", sql`(${privateTo} IS NULL AND ${agentId} = ANY(${own}))`);
    } else if (facts.privateChats) {
      if (subject.type !== "user") continue;
      const usable = agentsWithGrant(subject, facts, AGENT_ACCESS_LEVELS);
      const holds = sql`(${privateTo} = ${subject.userId}::uuid AND ${agentId} = ANY(${usable}))`;
      if (inPerson) add("manage", holds);
      else add("read", holds, "only_in_person");
    } else {
      for (const level of AGENT_ACCESS_LEVELS)
        add(LEVEL_OF_GRANT[level], sql`(${privateTo} IS NULL AND ${agentId} = ANY(${agentsWithGrant(subject, facts, [level])}))`);
    }
  }
  return cases.sort((a, b) => CHAT_LEVELS.indexOf(b.level) - CHAT_LEVELS.indexOf(a.level));
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const columnsOf = (alias: string) => {
  if (!IDENTIFIER.test(alias)) throw new Error("The alias of the chats must be a plain lowercase identifier");
  return (name: string) => sql.unsafe(`${alias}.${name}`);
};

/** The SQL value of the first case that holds, or `otherwise`. */
const firstCase = (cases: readonly ChatCase[], value: (match: ChatCase, position: number) => SQLQuery, otherwise: SQLQuery) =>
  cases.length === 0
    ? otherwise
    : sql`CASE ${cases.reduce((all, match, position) => sql`${all} WHEN ${match.holds} THEN ${value(match, position)}`, sql``)} ELSE ${otherwise} END`;

/**
 * What the caller of a request may do with one chat, or nobody with `null`. One query, also with nested groups; pass the
 * transaction that locked the chat as `db` to decide on what it sees.
 *
 * The answer for a chat that does not exist is the same `none` as for one of somebody else.
 *
 * It does not look at the limits of the sign-in. Whether an API key or a program may read or write at all is asked where it
 * is asked today (`hasCredentialScope`). Whether Cloud admits this kind of account is decided at the sign-in, because the
 * setting is not readable in SQL.
 */
export const chatAccess = async (
  authority: RequestAuthority | null,
  chatId: string,
  { db = sql }: { db?: AccessDb } = {},
): Promise<ChatAccess> => {
  const asker = askerOf(authority);
  if (!asker) return { level: "none", reason: null };
  const cases = chatCases(asker, columnsOf("chat"));
  const [chat] = await db<{ position: number | null }[]>`
    SELECT ${firstCase(cases, (_, position) => sql`${position}::int`, sql`NULL::int`)} AS position
    FROM ai.conversations chat WHERE chat.id = ${chatId}::uuid AND ${askerCounts(asker)}`;
  const match = chat && chat.position !== null ? cases[chat.position] : undefined;
  return match ? { level: match.level, reason: match.reason } : { level: "none", reason: null };
};

/**
 * The same rule for a list: `condition` lets through exactly the chats at which `chatAccess` answers at least `atLeast`,
 * and `level` is the level of a row, without a query per row. `alias` names `ai.conversations` in the query.
 *
 * ```ts
 * const chats = chatAccessSql(authority, { atLeast: "read", alias: "chat" });
 * await sql`SELECT chat.id, ${chats.level} AS level FROM ai.conversations chat WHERE chat.archived_at IS NULL AND ${chats.condition}`;
 * ```
 *
 * Every way to a chat starts at an indexed column. The indexes of a person's chats without an agent cover only the chats
 * that are not archived, so a list of those says so, as above.
 */
export const chatAccessSql = (
  authority: RequestAuthority | null,
  { atLeast, alias }: { atLeast: Exclude<ChatLevel, "none">; alias: string },
): { condition: SQLQuery; level: SQLQuery } => {
  const column = columnsOf(alias);
  // The type forbids both, and a list must not open when a caller gets past it.
  if (!chatLevelReaches(atLeast, "read")) throw new Error("A list of chats needs a known level above none");
  const none = sql`${"none" satisfies ChatLevel}::text`;
  const asker = askerOf(authority);
  if (!asker) return { condition: sql`FALSE`, level: none };
  const cases = chatCases(asker, column);
  const enough = cases.filter(({ level }) => chatLevelReaches(level, atLeast));
  const counts = askerCounts(asker);
  return {
    condition: sql`(${counts} AND (${enough.reduce((all, { holds }) => sql`${all} OR ${holds}`, sql`FALSE`)}))`,
    level: sql`CASE WHEN ${counts} THEN ${firstCase(cases, ({ level }) => sql`${level}::text`, none)} ELSE ${none} END`,
  };
};
