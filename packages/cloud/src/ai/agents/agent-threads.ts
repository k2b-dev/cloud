import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQLQuery } from "bun";
import {
  AGENT_THREAD_FILTERS,
  AGENT_THREAD_GROUPS,
  type AgentThreadFilter,
  type AgentThreadGroup,
  type AgentThreadsAnswer,
  type AgentThreadsCursor,
  type AgentThreadsOverview,
  agentThreadGroupKey,
  encodeAgentThreadsCursor,
} from "../../contracts/agent-threads";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import type { AccessDb } from "../../server/services/access";
import { escapeLikePattern, toPgTextArray, toPgUuidArray } from "../../services/postgres";
import { aiChatMessages } from "../chat/messages";
import { openQuestionFromRow, secretOpenQuestion } from "../open-questions";
import type { AiTurnErrorCode } from "../types";
import { agentAccess } from "./agent-access";
import { chatAccessSql } from "./chat-access";
import type { Agent } from "./contracts";
import type { JobState } from "./job-states";
import type { Job } from "./jobs";
import { AGENT_KINDS, agentKindOf } from "./kinds";

export const AGENT_THREADS_PAGE_SIZE = 50;
const TEXT_MAX = 200;
const WORKING_DAYS = 14;
/**
 * A change gets its time before its transaction ends, and a page sees it only afterward. So every page also brings what has
 * changed in the last half minute before the page ahead of it.
 */
const LATE_COMMIT = "30 seconds";

type Db = AccessDb;
type ThreadsQuery = { authority: RequestAuthority | null; agent: { id: string; personal: boolean }; timeZone: string };

/**
 * Whether a chat is a thread of its agent, for a query that calls `ai.conversations` `chat`. Everything in this file asks
 * this. An agent with private chats has none: `listAgentThreads` refuses it.
 */
const isThreadSql = (agentId: string): SQLQuery => sql`(chat.agent_id = ${agentId}::uuid AND chat.private_to IS NULL)`;

const firstLineSql = (text: SQLQuery) => sql`left(split_part(ltrim(${text}, E' \n\r\t'), E'\n', 1), ${TEXT_MAX}::int)`;
/** With microseconds, as `AgentThread.changedAt` says. */
const momentSql = (time: SQLQuery) => sql`to_char(${time} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Some old rows hold their JSON as a text. */
const storedJsonSql = (column: "message" | "meta") =>
  sql.unsafe(`CASE WHEN jsonb_typeof(${column}) = 'string' THEN (${column} #>> '{}')::jsonb ELSE ${column} END`);
const dayOfSql = (time: SQLQuery, timeZone: string) => sql`(${time} AT TIME ZONE ${timeZone}::text)::date`;

/**
 * Every thread of the agent that the caller may read, each with its state. The filters, the groups, the numbers and the rows
 * all read this one query.
 *
 * This is the rule for the state of a thread, and it is stored nowhere: a job that waits comes before one that runs, that
 * one before one in the queue, and without an open job the one that ended last counts. A thread without a job has nothing
 * open, so it counts as done.
 *
 * `changed_at` is the time of the last change that a person sees: a message, or a new state of any of its jobs. `touched_at`
 * is also later when only the title or the pin is new. Until then every column of the row keeps its value.
 */
const threadsSql = ({ authority, agent, timeZone }: ThreadsQuery): SQLQuery => sql`
  SELECT thread.*, ${dayOfSql(sql`thread.changed_at`, timeZone)} AS day,
    array_position(${toPgTextArray([...AGENT_THREAD_GROUPS])}::text[], thread.list_group) AS group_rank
  FROM (
    SELECT chat.id, chat.short_id, chat.title, chat.place_title AS about, job.reason, ${firstLineSql(sql`(job.result->>'text')`)} AS result_line,
      COALESCE(job.state, 'done') AS state, chat.pinned_at IS NOT NULL AS pinned, chat.archived_at IS NOT NULL AS archived,
      CASE WHEN ${agent.personal} AND chat.pinned_at IS NOT NULL THEN 'pinned'
        WHEN job.state IN ('waiting', 'running', 'queued') THEN job.state ELSE 'ended' END AS list_group,
      GREATEST(chat.last_used_at, job.changed_at) AS changed_at,
      GREATEST(chat.last_used_at, job.changed_at, chat.pinned_at, chat.updated_at) AS touched_at
    FROM ai.conversations chat
    LEFT JOIN LATERAL (
      SELECT job.state, job.reason, job.result, max(job.state_changed_at) OVER () AS changed_at
      FROM ai.agent_jobs job WHERE job.conversation_id = chat.id
      ORDER BY CASE job.state WHEN 'waiting' THEN 1 WHEN 'running' THEN 2 WHEN 'queued' THEN 3 ELSE 4 END, job.state_changed_at DESC, job.id LIMIT 1
    ) job ON TRUE
    WHERE ${isThreadSql(agent.id)} AND ${chatAccessSql(authority, { atLeast: "read", alias: "chat" }).condition}
  ) thread`;

/** What each filter finds, for a query that calls `threadsSql` `thread`. */
const FILTERS: Record<AgentThreadFilter, () => SQLQuery> = {
  all: () => sql`(NOT thread.archived)`,
  open: () => sql`(NOT thread.archived AND thread.state = 'waiting')`,
  running: () => sql`(NOT thread.archived AND thread.state IN ('running', 'queued'))`,
  failed: () => sql`(NOT thread.archived AND thread.state = 'failed')`,
  archived: () => sql`thread.archived`,
};

const foundSql = (search: string): SQLQuery => {
  const text = search.trim();
  if (!text) return sql`TRUE`;
  const pattern = `%${escapeLikePattern(text)}%`;
  return sql`(thread.title ILIKE ${pattern} OR thread.about ILIKE ${pattern} OR (thread.state = 'done' AND thread.result_line ILIKE ${pattern}))`;
};

type ThreadRow = {
  chatId: string;
  id: string;
  title: string;
  about: string | null;
  state: JobState;
  reason: Job["reason"];
  resultLine: string | null;
  group: AgentThreadGroup;
  day: string;
  changedAt: string;
  pinned: boolean;
  archived: boolean;
  groupCount: number;
  /** Comes after the page before. Otherwise the thread is here because it has changed. */
  next: boolean;
  readAt: string;
  activity: string | null;
};

/**
 * The order of the list is its groups, and in each the newest change first. This order alone cannot carry a cursor: a thread
 * that gets a new state moves past the end of a page, in one direction or the other.
 *
 * So the pages after the first one go on among the threads that nobody has touched since the first was read. Those stand
 * where they stood then. Every page also brings all threads that were touched since the page before, wherever they belong
 * now. A list that keeps the newest row of each thread (`mergeAgentThreads`) has each of them once and misses none.
 *
 * What a running thread does now is read for the rows of the page alone: the step of its plan, or the tool that it uses, as
 * in the list of chats.
 */
export const agentThreadsPageSql = (
  query: ThreadsQuery & { filter: AgentThreadFilter; search: string; cursor?: AgentThreadsCursor; limit: number },
): SQLQuery => {
  const { cursor, limit } = query;
  const since = (time: string) => sql`(${time}::timestamptz - ${LATE_COMMIT}::interval)`;
  const isNext = cursor
    ? sql`(found.touched_at <= ${since(cursor.firstAt)} AND (found.group_rank > ${AGENT_THREAD_GROUPS.indexOf(cursor.group) + 1}::int
        OR (found.group_rank = ${AGENT_THREAD_GROUPS.indexOf(cursor.group) + 1}::int AND (found.changed_at < ${cursor.changedAt}::timestamptz
          OR (found.changed_at = ${cursor.changedAt}::timestamptz AND found.short_id COLLATE "C" > ${cursor.id})))))`
    : sql`TRUE`;
  const order = sql`group_rank, changed_at DESC, short_id COLLATE "C"`;
  return sql`
    WITH found AS MATERIALIZED (
      SELECT thread.*, count(*) OVER (PARTITION BY thread.group_rank, CASE WHEN thread.list_group = 'ended' THEN thread.day END)::int AS group_count
      FROM (${threadsSql(query)}) thread WHERE ${FILTERS[query.filter]()} AND ${foundSql(query.search)}
    ), page AS (
      (SELECT found.*, TRUE AS is_next FROM found WHERE ${isNext} ORDER BY ${order} LIMIT ${limit + 1})
      ${cursor ? sql`UNION ALL SELECT found.*, FALSE AS is_next FROM found WHERE found.touched_at > ${since(cursor.pageAt)}` : sql``}
    )
    SELECT page.id AS "chatId", page.short_id AS id, page.title, page.about, page.state, page.reason, page.result_line AS "resultLine",
      page.list_group AS "group", to_char(page.day, 'YYYY-MM-DD') AS day, ${momentSql(sql`page.changed_at`)} AS "changedAt", page.pinned, page.archived,
      page.group_count AS "groupCount", page.is_next AS next, ${momentSql(sql`now()`)} AS "readAt", COALESCE(plan.step, turn.label) AS activity
    FROM page LEFT JOIN LATERAL (
      SELECT ai.sidebar_tool_label(turn.live_blocks)->>'label' AS label FROM ai.turns turn
      WHERE page.state = 'running' AND turn.conversation_id = page.id AND NOT COALESCE(turn.run_config ? 'background', false)
      ORDER BY turn.created_at DESC, turn.id DESC LIMIT 1
    ) turn ON TRUE LEFT JOIN LATERAL (
      SELECT (SELECT max(task->>'content') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(latest.plan->'todos') = 'array' THEN latest.plan->'todos' ELSE '[]' END) task
        WHERE task->>'status' = 'in_progress') AS step
      FROM (
        SELECT CASE WHEN stored.role = 'tool_result' THEN stored.body->'result' ELSE stored.extra->'todoPlan' END AS plan
        FROM (SELECT role, seq, id, ${storedJsonSql("message")} AS body, ${storedJsonSql("meta")} AS extra FROM ai.messages WHERE conversation_id = page.id) stored
        WHERE page.state = 'running' AND ((stored.role = 'tool_result' AND stored.body->>'name' = 'todo_write' AND COALESCE(stored.body->>'isError', 'false') = 'false')
          OR stored.extra ? 'todoPlan')
        ORDER BY stored.seq DESC, stored.id DESC LIMIT 1
      ) latest
    ) plan ON TRUE
    ORDER BY page.is_next DESC, ${order}`;
};

type OverviewRow = Record<AgentThreadFilter, number> & {
  today: string;
  changedToday: number;
  doneToday: number;
  lastDay: string | null;
  days: { day: string; threads: number }[];
  cost: number | null;
  currency: string | null;
};

/**
 * The numbers above the list, without its filter and its search. Everything except the number of archived threads is about
 * the threads that are not archived.
 *
 * A past day keeps its number: it counts the threads in which a job began or ended on that day, also when something changed
 * in them later.
 */
export const agentThreadsOverviewSql = (query: ThreadsQuery & { now: Date }): SQLQuery => {
  const { agent, timeZone } = query;
  const midnight = (day: SQLQuery) => sql`(${day}::timestamp AT TIME ZONE ${timeZone}::text)`;
  const today = dayOfSql(sql`${query.now.toISOString()}::timestamptz`, timeZone);
  return sql`
    WITH every_thread AS MATERIALIZED (SELECT thread.* FROM (${threadsSql(query)}) thread),
    thread AS (SELECT every_thread.* FROM every_thread WHERE NOT every_thread.archived),
    clock AS (SELECT ${today} AS today),
    working_days AS (
      SELECT clock.today - back AS day FROM clock, generate_series(0, 20) back
      WHERE extract(isodow FROM clock.today - back) < 6 ORDER BY back LIMIT ${WORKING_DAYS}
    ),
    change AS (
      SELECT thread.id, thread.day FROM thread
      UNION SELECT thread.id, ${dayOfSql(sql`moment.happened_at`, timeZone)} FROM clock, thread
        JOIN ai.agent_jobs job ON job.conversation_id = thread.id AND job.agent_id = ${agent.id}::uuid
        CROSS JOIN LATERAL (VALUES (job.created_at), (job.finished_at)) moment(happened_at)
        WHERE moment.happened_at >= ${midnight(sql`(clock.today - 20)`)}
    )
    SELECT to_char(clock.today, 'YYYY-MM-DD') AS today, numbers.*,
      (SELECT jsonb_agg(jsonb_build_object('day', to_char(counted.day, 'YYYY-MM-DD'), 'threads', counted.threads) ORDER BY counted.day) FROM (
        SELECT working_days.day, count(change.id)::int AS threads FROM working_days LEFT JOIN change ON change.day = working_days.day GROUP BY working_days.day
      ) counted) AS days,
      (SELECT sum(call.cost)::float8 FROM ai.inference_calls call JOIN thread ON thread.id = call.conversation_id
        WHERE call.started_at >= ${midnight(sql`clock.today`)} AND call.started_at < ${midnight(sql`(clock.today + 1)`)}) AS cost,
      (SELECT unit FROM ai.cost_config WHERE singleton) AS currency
    FROM clock CROSS JOIN LATERAL (
      SELECT ${AGENT_THREAD_FILTERS.reduce((all, filter) => sql`${all} count(*) FILTER (WHERE ${FILTERS[filter]()})::int AS ${sql.unsafe(`"${filter}"`)},`, sql``)}
        count(*) FILTER (WHERE ${FILTERS.all()} AND thread.day = clock.today)::int AS "changedToday",
        count(*) FILTER (WHERE ${FILTERS.all()} AND thread.day = clock.today AND thread.state = 'done')::int AS "doneToday",
        to_char(max(thread.day) FILTER (WHERE ${FILTERS.all()}), 'YYYY-MM-DD') AS "lastDay"
      FROM every_thread thread
    ) numbers`;
};

const overviewOf = (row: OverviewRow, personal: boolean): AgentThreadsOverview => ({
  personal,
  counts: { all: row.all, open: row.open, running: row.running, failed: row.failed, archived: row.archived },
  today: row.today,
  changedToday: row.changedToday,
  doneToday: row.doneToday,
  costToday: row.cost === null ? null : { amount: row.cost, currency: row.currency ?? "EUR" },
  days: row.days,
  lastDay: row.lastDay,
});

/** The short sentence of what waits in each of these chats. A chat in which nothing is known to wait has none. */
const waitingTexts = async (chatIds: string[], words: { locale: string; timeZone: string }, db: Db): Promise<Map<string, string>> => {
  if (chatIds.length === 0) return new Map();
  const rows = await db<(Parameters<typeof openQuestionFromRow>[0] & { chatId: string; secretName: string | null })[]>`
    SELECT DISTINCT ON (action.conversation_id) action.conversation_id AS "chatId", action.id, chat.short_id AS "conversationId",
      chat.title AS "conversationTitle", action.call_id AS "displayCallId", action.tool_name AS "toolName", action.created_at AS "createdAt",
      request.app_id AS "appId", request.sentence, CASE WHEN request.id IS NULL THEN COALESCE(action.args->>'name', '') END AS "secretName",
      (SELECT block FROM jsonb_array_elements(CASE WHEN jsonb_typeof(turn.live_blocks) = 'array' THEN turn.live_blocks ELSE '[]' END) block
        WHERE block->>'kind' = 'tool' AND block->>'callId' = action.call_id LIMIT 1) AS block
    FROM ai.pending_actions action JOIN ai.turns turn ON turn.id = action.turn_id JOIN ai.conversations chat ON chat.id = action.conversation_id
      LEFT JOIN approvals.requests request ON request.id = action.approval_id AND request.status = 'pending' AND request.expires_at > now()
    WHERE action.conversation_id = ANY(${toPgUuidArray(chatIds)}::uuid[]) AND action.status = 'pending'
      AND (request.id IS NOT NULL OR (action.kind = 'client_tool' AND action.tool_name = 'code_secret'))
    ORDER BY action.conversation_id, action.created_at, action.id`;
  return new Map(
    rows.map((row) => [
      row.chatId,
      (row.secretName === null
        ? openQuestionFromRow(row, words)
        : secretOpenQuestion(
            {
              id: row.id,
              created_at: row.createdAt,
              call_id: row.displayCallId,
              name: row.secretName,
              short_id: row.conversationId,
              title: row.conversationTitle,
            },
            words.locale,
          )
      ).short,
    ]),
  );
};

const isFailure = (reason: ThreadRow["reason"]): reason is AiTurnErrorCode =>
  reason !== null && reason !== "user" && reason !== "service_account";

/** A result is Markdown, and a row shows plain text. */
const plainLine = (line: string): string =>
  line
    .replace(/^\s*(?:#{1,6}|[-*+>])\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)(.+?)\1/g, "$2")
    .trim();

const textOf = (row: ThreadRow, waiting: Map<string, string>, locale: string): string | null => {
  if (row.state === "waiting") return waiting.get(row.chatId) || null;
  if (row.state === "running") return row.activity?.trim() || null;
  if (row.state === "failed" && isFailure(row.reason)) return aiChatMessages(locale).turnErrorReason({ code: row.reason });
  return row.state === "done" ? plainLine(row.resultLine ?? "") || null : null;
};

/**
 * One page of the threads of an agent for the caller of a request, and with the first page the numbers above the list.
 *
 * `agentId` is the public id. Who may not use the agent gets the answer for an agent that does not exist. Five queries at
 * most, however many threads there are.
 */
export const listAgentThreads = async (
  authority: RequestAuthority | null,
  agentId: string,
  {
    filter = "all",
    search = "",
    cursor,
    locale,
    timeZone,
    now = new Date(),
    limit = AGENT_THREADS_PAGE_SIZE,
    db = sql,
  }: {
    filter?: AgentThreadFilter;
    search?: string;
    cursor?: AgentThreadsCursor;
    locale: string;
    timeZone: string;
    now?: Date;
    limit?: number;
    db?: Db;
  },
): Promise<Result<AgentThreadsAnswer>> => {
  const [stored] = await db<Pick<Agent, "id" | "ownerUserId" | "privateChats">[]>`
    SELECT id, owner_user_id AS "ownerUserId", private_chats AS "privateChats" FROM ai.agents WHERE short_id = ${agentId}`;
  if (!stored || (await agentAccess(authority, stored.id, { db })).level === "none") return fail(err.notFound("Agent"));
  const kind = AGENT_KINDS[agentKindOf(stored)];
  if (!kind.threads) return fail(err.badInput("This agent has no threads"));

  const query: ThreadsQuery = { authority, agent: { id: stored.id, personal: kind.owned }, timeZone };
  const [rows, [numbers]] = await Promise.all([
    db<ThreadRow[]>`${agentThreadsPageSql({ ...query, filter, search, cursor, limit })}`,
    cursor ? [] : db<OverviewRow[]>`${agentThreadsOverviewSql({ ...query, now })}`,
  ]);
  const next = rows.filter((row) => row.next);
  const last = next.length > limit ? next[limit - 1] : undefined;
  // The row after the last one only says that there is another page.
  const shown = last ? rows.filter((row) => row !== next[limit]) : rows;
  const waiting = await waitingTexts(
    shown.filter(({ state }) => state === "waiting").map(({ chatId }) => chatId),
    { locale, timeZone },
    db,
  );
  const threads = shown.map((row) => ({
    id: row.id,
    title: row.title,
    about: row.about,
    state: row.state,
    text: textOf(row, waiting, locale),
    group: row.group,
    day: row.day,
    changedAt: row.changedAt,
    pinned: row.pinned,
    archived: row.archived,
  }));
  return ok({
    threads,
    groups: Object.fromEntries(shown.map((row) => [agentThreadGroupKey(row), row.groupCount])),
    nextCursor: last
      ? encodeAgentThreadsCursor({
          firstAt: cursor?.firstAt ?? last.readAt,
          pageAt: last.readAt,
          group: last.group,
          changedAt: last.changedAt,
          id: last.id,
        })
      : null,
    overview: numbers ? overviewOf(numbers, kind.owned) : null,
  });
};
