import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import { isInPerson } from "../../server/in-person";
import type { RequestAuthority } from "../../server/middleware/auth";
import {
  type AccessDb,
  type AccessPersonColumn,
  type AccessPrincipalColumns,
  type AccessSubject,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  buildAccessPrincipalTierConditions,
  getEffectivePermissions,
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

/** A level that a query can ask for. `none` would open every chat. */
type ReachableLevel = Exclude<ChatLevel, "none">;

/** `reason` is set exactly when only the way of acting holds the level down. */
export type ChatAccess = { level: ChatLevel; reason: ChatLevelReason | null };

/** What "Use" and "Manage" at a shared agent allow in the chats that its people share. */
const LEVEL_OF_GRANT = { read: "use", admin: "manage" } as const satisfies Record<AgentAccessLevel, ChatLevel>;

type Asker = { subject: AccessSubject | AccessPersonColumn; actingAccountId: string | null; inPerson: boolean };
/** Somebody who asks with a request, so the ID is known before the query. */
type RequestAsker = Asker & { subject: AccessSubject };
/** `ownAgent`: the agent of the chat belongs to whoever asks, so nobody else has this chat. */
type ChatCase = ChatAccess & { holds: SQLQuery; ownAgent: boolean };
type KindFacts = (typeof AGENT_KINDS)[AgentKind];

/** Null when nobody is signed in, and when the acting account and the rights of the request contradict each other. */
export const askerOf = (authority: RequestAuthority | null): RequestAsker | null => {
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

/**
 * Whether the account of a person is neither locked nor expired now. `userId` is an SQL expression. It takes the time of the
 * statement: `now()` is the start of the transaction, which can have waited for a lock since then.
 */
export const personCounts = (userId: SQLQuery) => sql`(NOT ${accountLockedSql(userId)} AND NOT EXISTS (
  SELECT 1 FROM auth.users expired WHERE expired.id = ${userId} AND expired.account_expires <= statement_timestamp()))`;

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
export const agentsWithGrant = (subject: Asker["subject"], facts: KindFacts, levels: readonly AgentAccessLevel[]) => {
  const grant = { subject, columns: grantColumns() };
  return sql`ARRAY(SELECT agent.id FROM ai.agents agent
    JOIN ai.agent_access entry ON entry.agent_id = agent.id
    JOIN auth.access a ON a.id = entry.access_id
    WHERE ${isOfKind(facts)} AND ${buildAccessPrincipalCondition(grant)} AND NOT ${buildAccessPrincipalTierConditions(grant).public}
      AND ${buildAccessPrincipalPermission(grant)}::text = ANY(${toPgTextArray([...levels])}::text[]))`;
};

/** The kinds that several people can have. Who may use one stands in its grants. */
const SHARED_KINDS = Object.values(AGENT_KINDS).filter(({ shareable }) => shareable);

/**
 * The shared agents that the subject may use now, for a connection that Cloud let in with this subject. It says nothing about
 * a chat: a private chat of such an agent still belongs to its one person.
 */
export const sharedAgentsOf = async (subject: AccessSubject): Promise<string[]> => {
  // UNION, because a person can have an agent through several grants.
  const agents = SHARED_KINDS.map((facts) => sql`SELECT unnest(${agentsWithGrant(subject, facts, AGENT_ACCESS_LEVELS)}) AS id`);
  const rows = await sql<{ id: string }[]>`${agents.reduce((all, kind) => sql`${all} UNION ${kind}`)}`;
  return rows.map(({ id }) => id);
};

/** Which of the subjects may use one shared agent, in their order, with one query for all of them. */
export const mayUseSharedAgent = async (agentId: string, subjects: readonly AccessSubject[]): Promise<boolean[]> => {
  // This only leaves out the public entries. `getEffectivePermissions()` reads the levels, so the columns name none here.
  const { public: everybody } = buildAccessPrincipalTierConditions({ subject: null, columns: { ...grantColumns(), permission: null } });
  const shared = SHARED_KINDS.map(isOfKind).reduce((all, kind) => sql`${all} OR ${kind}`, sql`FALSE`);
  const levels = await getEffectivePermissions({
    accessIds: sql`SELECT a.id FROM ai.agents agent
      JOIN ai.agent_access entry ON entry.agent_id = agent.id
      JOIN auth.access a ON a.id = entry.access_id
      WHERE agent.id = ${agentId}::uuid AND (${shared}) AND NOT ${everybody}`,
    subjects,
  });
  return levels.map((level) => level !== "none");
};

/**
 * The one description of the rule: every way to a chat and the level it gives, the highest level first. The first case
 * that holds decides, and without one it is `none`.
 *
 * Each case names all it needs, so a chat in a state that must not exist fits none of them: a private chat without its
 * person, or a person in a chat whose agent has no private ones. Every `= ANY(ARRAY(…))` is looked up once for the whole
 * query, and the index of its column can answer it.
 */
const chatCases = ({ subject, inPerson }: Asker, column: (name: string) => SQLQuery): ChatCase[] => {
  const [agentId, privateTo] = [column("agent_id"), column("private_to")];
  const cases: ChatCase[] = [];

  for (const facts of Object.values(AGENT_KINDS)) {
    const add = (level: ChatLevel, holds: SQLQuery, reason: ChatLevelReason | null = null) =>
      cases.push({ level, reason, holds, ownAgent: facts.owned });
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

/** What a list asks for. `alias` names `ai.conversations` in the query. */
export type ChatQuestion = {
  atLeast: ReachableLevel;
  alias: string;
  /** Only chats of the agents that belong to this person, and none of a shared agent, whatever they may do there. */
  ownAgentOnly?: boolean;
};

/** The one place that turns the cases into the condition of a query, for whoever asks. */
const reachesSql = (asker: Asker, { atLeast, alias, ownAgentOnly = false }: ChatQuestion): SQLQuery => {
  // The type forbids both, and a list must not open when a caller gets past it.
  if (!chatLevelReaches(atLeast, "read")) throw new Error("A list of chats needs a known level above none");
  const enough = chatCases(asker, columnsOf(alias)).filter(
    ({ level, ownAgent }) => chatLevelReaches(level, atLeast) && (ownAgent || !ownAgentOnly),
  );
  return sql`(${askerCounts(asker)} AND (${enough.reduce((all, { holds }) => sql`${all} OR ${holds}`, sql`FALSE`)}))`;
};

/**
 * What the caller of a request may do with one chat, or nobody with `null`. One query, also with nested groups; pass the
 * transaction that locked the chat as `db` to decide on what it sees.
 *
 * The answer for a chat that does not exist is the same `none` as for one of somebody else.
 *
 * It does not look at the limits of the sign-in. Whether an API key or a program may read or write at all is asked where it
 * is asked today (`hasCredentialScope`). Whether Cloud admits this kind of account is decided at the sign-in, because the
 * setting is not readable in SQL.
 *
 * With `holdPerson` the person of the request also stays until the transaction ends. Somebody who is being removed, locked
 * or expires at this moment gets `none`. Lock the chat before, because the removal of a person takes the chats first.
 */
export const chatAccess = async (
  authority: RequestAuthority | null,
  chatId: string,
  { db = sql, holdPerson = false }: { db?: AccessDb; holdPerson?: boolean } = {},
): Promise<ChatAccess> => {
  const asker = askerOf(authority);
  if (!asker) return { level: "none", reason: null };
  const cases = chatCases(asker, columnsOf("chat"));
  // A statement of its own, before the question: that one has to see what happened to the account while this one waited.
  if (holdPerson && asker.subject.type === "user")
    await db`SELECT 1 FROM auth.users WHERE id = ${asker.subject.userId}::uuid FOR KEY SHARE`;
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
 * Every way to a chat starts at an indexed column.
 */
export const chatAccessSql = (authority: RequestAuthority | null, question: ChatQuestion): { condition: SQLQuery; level: SQLQuery } => {
  const column = columnsOf(question.alias);
  const none = sql`${"none" satisfies ChatLevel}::text`;
  const asker = askerOf(authority);
  if (!asker) return { condition: sql`FALSE`, level: none };
  return {
    condition: reachesSql(asker, question),
    level: sql`CASE WHEN ${askerCounts(asker)} THEN ${firstCase(chatCases(asker, column), ({ level }) => sql`${level}::text`, none)} ELSE ${none} END`,
  };
};

/**
 * Whether a stored person may use a chat, for work without a request: a reminder that is due, or a chat that reports to
 * another one. It is the rule of `chatAccess()` for somebody who does not act in person at this moment, so in a private chat
 * it never gives more than `read`. It decides on what holds now: a locked, expired or deleted person gets nothing.
 *
 * With a request at hand ask `chatAccess()` or `chatAccessSql()`, which know how the person acts.
 *
 * `person` is an ID, or an SQL expression for one, such as a column of the same query. With a column the query has to find
 * its chats in another way, such as by their ID, because the answer is worked out for each row. `alias` names
 * `ai.conversations` in the query.
 *
 * ```ts
 * const may = storedPersonChatAccessSql(sql`reminder.created_by`, { atLeast: "use", alias: "chat" });
 * await db`SELECT reminder.id FROM ai.wakeups reminder JOIN ai.conversations chat ON chat.id = reminder.conversation_id WHERE ${may}`;
 * ```
 */
export const storedPersonChatAccessSql = (person: string | SQLQuery | null, question: ChatQuestion): SQLQuery => {
  const ask = (subject: Asker["subject"]) => reachesSql({ subject, actingAccountId: null, inPerson: false }, question);
  if (person === null) return sql`FALSE`;
  if (typeof person === "string") return ask({ type: "user", userId: person });
  // The column gets a name of its own first: `a.user_id` of the caller would otherwise mean the `a` inside the rule.
  return sql`(SELECT ${ask({ type: "user", userId: sql`stored_person.id` })} FROM (SELECT ${person}::uuid AS id) stored_person)`;
};

/**
 * The account of a stored person is still there but does not count now, because it is locked or expired. It can count again,
 * so work that must not get lost waits. For a deleted person it is false.
 */
export const storedPersonRestsSql = (userId: SQLQuery): SQLQuery =>
  sql`EXISTS (SELECT 1 FROM auth.users resting_person WHERE resting_person.id = ${userId} AND NOT ${personCounts(sql`resting_person.id`)})`;

/**
 * A text from a chat for somebody who administers AI, as an SQL value, or `NULL` when the chat is private: only its person
 * knows what it is about. Whoever administers AI, and whoever manages its agent, learns that such a chat exists and no more.
 */
export const textForAdministrationSql = (alias: string, text: SQLQuery): SQLQuery =>
  sql`CASE WHEN ${columnsOf(alias)("private_to")} IS NULL THEN ${text} END`;

/**
 * The person for whom a chat counts in usage, limits and reports, as an SQL value, or `NULL` for nobody: the person of a
 * personal agent, and the one person of a private chat. The chat of a team counts for nobody.
 *
 * It never decides about access. It names a person also when they are locked or may not open the chat any more, and it names
 * nobody where many people may use a chat. Who may do something is asked with the functions above.
 */
export const chatCountsForPersonSql = (alias: string): SQLQuery => {
  const column = columnsOf(alias);
  const [agentId, privateTo] = [column("agent_id"), column("private_to")];
  const persons = Object.values(AGENT_KINDS).flatMap((facts) => {
    if (facts.owned) return [sql`WHEN ${isOfKind(facts)} AND ${privateTo} IS NULL THEN agent.owner_user_id`];
    return facts.privateChats ? [sql`WHEN ${isOfKind(facts)} THEN ${privateTo}`] : [];
  });
  return sql`(SELECT CASE ${persons.reduce((all, each) => sql`${all} ${each}`, sql``)} END
    FROM ai.agents agent WHERE agent.id = ${agentId})`;
};
