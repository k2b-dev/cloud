import { sql } from "@k2b/cloud";
import { hasChatsFromBefore } from "@k2b/cloud/ai";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import { toChatsFromBefore } from "../../../../../scripts/fixtures/agents";

/** A time long before the test, so that a time that the conversion writes would stand out. */
const at = (day: number) => `2026-03-${String(day).padStart(2, "0")}T08:30:00.123Z`;
const json = (value: unknown) => JSON.stringify(value);

let count = 0;
/** Unique in the whole database, which several tables want. */
const shortId = () => `old-${++count}`;

/**
 * The tables of the chats as the changeover finds them on an installation that had a release before agents: every chat names
 * its person, and holds the one text in its input. A second call changes nothing.
 */
export const toOldChats = async (): Promise<void> => {
  if (!(await hasChatsFromBefore(sql))) await toChatsFromBefore();
};

/**
 * Writes what was learned as a release stored it, without an agent. Afterwards the rule that every new row names one holds
 * again, and the older rows stay as they are. Core adds this rule at its start, before the changeover.
 */
export const asBeforeAgents = async (write: () => Promise<unknown>): Promise<void> => {
  const tables = ["memories", "memory_learning_runs", "memory_workflow_evidence"];
  for (const table of tables) await sql.unsafe(`ALTER TABLE ai.${table} DROP CONSTRAINT IF EXISTS ai_${table}_agent_check`).simple();
  await write();
  for (const table of tables)
    await sql.unsafe(`ALTER TABLE ai.${table} ADD CONSTRAINT ai_${table}_agent_check CHECK (agent_id IS NOT NULL) NOT VALID`).simple();
};

type OldChat = {
  person?: string | null;
  account?: string | null;
  title?: string;
  archived?: boolean;
  place?: { type: string; id: string; title: string };
  draft?: { content: unknown; revision: number };
};

/** A chat as a release before agents stored it. Returns its id. */
export const addOldChat = async ({
  person = null,
  account = null,
  title = "Example",
  archived,
  place,
  draft,
}: OldChat): Promise<string> => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO ai.conversations (id, short_id, title, description, created_by_user_id, created_by_service_account_id, archived_at,
      place_type, place_id, place_title, draft_content, draft_revision, draft_updated_at, created_at, updated_at, last_viewed_at, last_used_at)
    VALUES (${id}::uuid, ${shortId()}, ${title}, 'What it is about', ${person}::uuid, ${account}::uuid, ${archived ? at(9) : null}::timestamptz,
      ${place?.type ?? null}, ${place?.id ?? null}, ${place?.title ?? null}, ${json(draft?.content ?? [])}::text::jsonb, ${draft?.revision ?? 0},
      ${draft ? at(5) : null}::timestamptz, ${at(1)}::timestamptz, ${at(6)}::timestamptz, ${at(7)}::timestamptz, ${at(8)}::timestamptz)`;
  return id;
};

/** What hangs on a chat, each as one row that a release could have stored. */
export const oldRows = {
  message: async (chat: string, role: "user" | "assistant" = "user") => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO ai.messages (short_id, conversation_id, seq, role, message, search_text, created_at)
      SELECT ${shortId()}, ${chat}::uuid, COALESCE(max(seq), 0) + 1, ${role},
        ${json({ role, content: [{ type: "text", text: "Zwölf Meter Leinen" }] })}::text::jsonb, 'Zwölf Meter Leinen', ${at(2)}::timestamptz
      FROM ai.messages WHERE conversation_id = ${chat}::uuid RETURNING id`;
    return row!.id;
  },
  turn: async (chat: string, person: string | null, status = "completed") => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO ai.turns
        (short_id, conversation_id, status, attempt, run_config, live_blocks, lease_owner, lease_expires_at, created_at, completed_at)
      VALUES (${shortId()}, ${chat}::uuid, ${status}, 1,
        ${json({ kind: "chat", input: [{ type: "text", text: "Zwölf Meter Leinen" }], actor: { kind: "user", user: { id: person } } })}::text::jsonb,
        ${status === "running" ? json([{ kind: "text", text: "Half an ans" }]) : null}::text::jsonb,
        ${status === "running" ? "core-1" : null}, ${status === "running" ? at(3) : null}::timestamptz, ${at(2)}::timestamptz,
        ${status === "completed" ? at(3) : null}::timestamptz) RETURNING id`;
    return row!.id;
  },
  file: (
    chat: string,
    path = "/input/plan.pdf",
  ) => sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
    VALUES (${chat}::uuid, ${path}, ${Buffer.from("plan")}, 'application/pdf', 4, 'user', ${at(2)}::timestamptz)`,
  waitingMessage: async (chat: string, person: string) => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, origin, author_user_id, created_at)
      VALUES (${id}::uuid, ${chat}::uuid, ${json({ runConfig: { kind: "chat" } })}::text::jsonb,
        ${json([{ type: "text", text: "And the price?" }])}::text::jsonb, ${json({ kind: "person", id: person })}::text::jsonb, ${person}::uuid,
        ${at(4)}::timestamptz)`;
    await sql`INSERT INTO ai.queued_message_files (message_id, path, bytes, media_type, size, origin, updated_at, version)
      VALUES (${id}::uuid, '/input/wait.txt', ${Buffer.from("wait")}, 'text/plain', 4, 'user', ${at(4)}::timestamptz, 1)`;
  },
  openQuestion: (chat: string, turn: string) => sql`INSERT INTO ai.pending_actions
      (turn_id, conversation_id, call_id, kind, tool_name, args, approval_scope, created_at)
    VALUES (${turn}::uuid, ${chat}::uuid, 'call-1', 'approval', 'mail.send', '{}', 'mail.send', ${at(3)}::timestamptz)`,
};

/** One row in every table that hangs on a chat, for the person who owns it. `other` is a chat that got a message from here. */
export const fillOldChat = async (chat: string, person: string, other: string): Promise<void> => {
  const [question, answer] = [await oldRows.message(chat), await oldRows.message(chat, "assistant")];
  const turn = await oldRows.turn(chat, person);
  const running = await oldRows.turn(chat, person, "running");
  await oldRows.openQuestion(chat, running);
  await oldRows.waitingMessage(chat, person);
  for (const path of ["/input/plan.pdf", "/result.pdf"]) await oldRows.file(chat, path);
  await sql`UPDATE ai.messages SET loop_id = ${turn}, feedback_rating = 1, feedback_updated_at = ${at(3)}::timestamptz WHERE id = ${answer}::uuid`;
  await sql`INSERT INTO ai.task_messages (id, short_id, conversation_id, seq, role, message, loop_id)
    VALUES (gen_random_uuid(), ${shortId()}, ${chat}::uuid, 1, 'assistant', ${json({ role: "assistant", content: [] })}::text::jsonb, ${turn})`;
  await sql`INSERT INTO ai.turn_files (turn_id, path, bytes, media_type, size, origin, updated_at, version)
    VALUES (${turn}::uuid, '/input/plan.pdf', ${Buffer.from("plan")}, 'application/pdf', 4, 'user', ${at(2)}::timestamptz, 1)`;
  await sql`INSERT INTO ai.turn_steers (conversation_id, turn_id, seq, client_request_id, text, status, message_id)
    VALUES (${chat}::uuid, ${turn}::uuid, 1, 'request-1', 'In blue, please', 'consumed', ${question}::uuid)`;
  await sql`INSERT INTO ai.turn_generation_timings (turn_id, request_id) VALUES (${turn}::uuid, 'request-1')`;
  await sql`INSERT INTO ai.tool_calls (turn_id, conversation_id, call_id, tool_name, status)
    VALUES (${turn}::uuid, ${chat}::uuid, 'call-0', 'mail.search', 'completed')`;
  await sql`INSERT INTO ai.tool_approval_preferences (actor_user_id, tool_name, approval_scope, conversation_id)
    VALUES (${person}::uuid, 'mail.send', 'mail.send', ${chat}::uuid)`;
  await sql`INSERT INTO ai.web_addresses (conversation_id, address) VALUES (${chat}::uuid, 'https://example.com/linen')`;
  await sql`INSERT INTO ai.conversation_resource_refs (conversation_id, resource_type, resource_id, title, source_turn_id)
    VALUES (${chat}::uuid, 'mail.message', 'm1', 'Quote', ${turn}::uuid)`;
  await sql`INSERT INTO ai.conversation_sources (conversation_id, kind, source_key, title, source_turn_id)
    VALUES (${chat}::uuid, 'web', 'https://example.com/linen', 'Linen', ${turn}::uuid)`;
  await sql`INSERT INTO ai.enrichment_runs (conversation_id, status) VALUES (${chat}::uuid, 'ok')`;
  await sql`INSERT INTO ai.structured_runs (task, status, duration_ms, user_id, conversation_id, turn_id)
    VALUES ('chat.title', 'ok', 12, ${person}::uuid, ${chat}::uuid, ${turn}::uuid)`;
  await sql`INSERT INTO ai.inter_chat_messages
      (short_id, source_conversation_id, source_turn_id, source_call_id, target_conversation_id, actor_user_id, text, idempotency_key)
    VALUES (${shortId()}, ${chat}::uuid, ${turn}::uuid, 'call-2', ${other}::uuid, ${person}::uuid, 'Please order it', ${crypto.randomUUID()})`;
  await asBeforeAgents(async () => {
    await sql`INSERT INTO ai.memories (short_id, user_id, kind, content, source, source_conversation_id, source_message_id)
      VALUES (${shortId()}, ${person}::uuid, 'fact', ${`Likes linen ${shortId()}`}, 'background', ${chat}::uuid, ${answer}::uuid)`;
    await sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_id, turn_id, conversation_title)
      VALUES (${shortId()}, ${person}::uuid, ${chat}::uuid, ${turn}::uuid, 'Example')`;
    await sql`INSERT INTO ai.memory_workflow_evidence (user_id, turn_id, conversation_id, capability_id, resource_type, resource_id)
      VALUES (${person}::uuid, ${turn}::uuid, ${chat}::uuid, 'mail.search', 'mail.mailbox', 'Box1')`;
  });
  await sql`INSERT INTO ai.dictations (short_id, conversation_id, user_id, operation_id, request_hash, source_path, source_bytes, media_type,
      model_profile_id, status, result)
    VALUES (${shortId()}, ${chat}::uuid, ${person}::uuid, gen_random_uuid(), 'hash', '/input/voice.webm', ${Buffer.from("voice")}, 'audio/webm',
      'example', 'succeeded', 'Zwölf Meter')`;
  await sql`INSERT INTO ai.dictation_cancellations (conversation_id, user_id, operation_id)
    VALUES (${chat}::uuid, ${person}::uuid, gen_random_uuid())`;
  await sql`INSERT INTO ai.wakeups (id, conversation_id, created_by, next_at, timezone, note_source, note)
    VALUES (gen_random_uuid(), ${chat}::uuid, ${person}::uuid, '2030-01-01T08:00:00Z', 'Europe/Berlin', '{}', 'Ask again')`;
  await sql`INSERT INTO ai.maps (id, conversation_id, revision, snapshot) VALUES (gen_random_uuid(), ${chat}::uuid, 1, '{}')`;
  await sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, input_hash, conversation_id)
    VALUES (${person}::uuid, gen_random_uuid(), 'hash', ${chat}::uuid)`;
  await sql`INSERT INTO assistant.chat_workspaces (conversation_id, user_id, state) VALUES (${chat}::uuid, ${person}::uuid, '{"tabs":[]}')`;
  await sql`INSERT INTO assistant.code_agent_calls (turn_id, call_id, user_id, conversation_id, host_id, input)
    VALUES (${turn}::uuid, 'call-3', ${person}::uuid, ${chat}::uuid, gen_random_uuid(), '{}')`;
  await sql`INSERT INTO ai.chat_send_receipts
      (id, account_id, operation, key_hash, input_hash, conversation_id, chat_id, origin, turn_trigger, queued_message_id)
    VALUES (gen_random_uuid(), ${person}::uuid, 'ai.chat.send', ${shortId()}, 'hash', ${chat}::uuid, 'chat', '{}', '{}', gen_random_uuid())`;
};

/** Tables that came with agents and with the new drafts. No release wrote them, and the conversion fills the drafts. */
const NEW_TABLES = ["ai.agent_jobs", "ai.message_draft_files", "ai.message_drafts", "ai.message_sends"];

/** The tables of old data that refer to a chat and have no row for this one. */
export const tablesWithout = async (chat: string): Promise<string[]> => {
  const links = await sql<{ name: string; column: string }[]>`SELECT rel.oid::regclass::text AS name, attribute.attname AS column
    FROM pg_constraint link JOIN pg_class rel ON rel.oid = link.conrelid
    JOIN pg_attribute attribute ON attribute.attrelid = link.conrelid AND attribute.attnum = link.conkey[1]
    WHERE link.contype = 'f' AND link.confrelid = 'ai.conversations'::regclass ORDER BY 1, 2`;
  const missing: string[] = [];
  for (const { name, column } of links) {
    if (NEW_TABLES.includes(name) || column === "target_conversation_id") continue;
    if (!(await sql.unsafe(`SELECT 1 FROM ${name} WHERE ${column} = $1::uuid LIMIT 1`, [chat])).length) missing.push(name);
  }
  return missing;
};

/** What the conversion is there to change. */
const CHANGED = [
  "agent_id",
  "is_main",
  "created_by_user_id",
  "created_by_service_account_id",
  "owner_service_account_id",
  "draft_content",
  "draft_revision",
  "draft_updated_at",
];

/**
 * Every row of the chats and of everything around them, without what the conversion is there to change: who a chat belongs to,
 * and the text in its input. The empty main chats and the new drafts do not count.
 */
export const everythingOfChats = async (): Promise<Record<string, string[]>> => {
  const tables = await sql<{ name: string }[]>`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
    WHERE schemaname IN ('ai', 'assistant', 'code') AND tablename NOT IN ('agents', 'agent_changeover', 'message_drafts') ORDER BY 1`;
  const rows: Record<string, string[]> = {};
  for (const { name } of tables) {
    const found = await sql.unsafe<{ row: string }[]>(
      `SELECT row::text FROM (SELECT to_jsonb(stored) AS row FROM ${name} stored) stored WHERE row->'is_main' IS DISTINCT FROM 'true'`,
    );
    if (found.length)
      rows[name] = found
        .map(({ row }) => {
          const stored = JSON.parse(row) as Record<string, unknown>;
          for (const column of CHANGED) delete stored[column];
          return JSON.stringify(stored);
        })
        .sort();
  }
  return rows;
};

/** To whom each of these chats belongs: the person and the name of the agent. */
export const ownersOf = async (chats: readonly string[]) =>
  Object.fromEntries(
    (
      await sql<
        { id: string; person: string | null; agent: string | null }[]
      >`SELECT chat.id, agent.owner_user_id AS person, agent.name AS agent
        FROM ai.conversations chat LEFT JOIN ai.agents agent ON agent.id = chat.agent_id WHERE chat.id = ANY(${toPgUuidArray([...chats])}::uuid[])`
    ).map(({ id, person, agent }) => [id, { person, agent }]),
  );

/**
 * Many made-up chats at once, each with ten messages, five responses, sources, tool calls and sometimes a file or a text in its
 * input, and what Cloud learned in them. Every twentieth person is removed afterward, so their chats belong to nobody. Returns
 * how many chats have a person and how many have none.
 */
export const fillManyOldChats = async (size: { people: number; chats: number }): Promise<{ kept: number; withoutPerson: number }> => {
  const tables = ["conversations", "messages", "turns", "files", "conversation_sources", "conversation_resource_refs"].map(
    (name) => `ai.${name}`,
  );
  // Nobody listens, and the news of every row would be most of the work.
  for (const table of tables) await sql.unsafe(`ALTER TABLE ${table} DISABLE TRIGGER USER`).simple();
  await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
    SELECT 'many-' || n, 'local', 'user', 'Example ' || n FROM generate_series(1, ${size.people}::int) n`;
  await sql`INSERT INTO ai.conversations (short_id, title, created_by_user_id, archived_at, place_type, place_id, place_title, draft_content, draft_revision)
    SELECT 'many-' || n, 'Example ' || n, person.id, CASE WHEN n % 3 = 0 THEN now() END,
      CASE WHEN n % 4 = 0 THEN 'notebooks.notebook' END, CASE WHEN n % 4 = 0 THEN 'n' || n END, CASE WHEN n % 4 = 0 THEN 'Notebook' END,
      CASE WHEN n % 10 = 0 THEN '[{"type":"text","text":"Not sent yet"}]'::jsonb ELSE '[]'::jsonb END, CASE WHEN n % 10 = 0 THEN 1 ELSE 0 END
    FROM generate_series(1, ${size.chats}::int) n JOIN auth.users person ON person.uid = 'many-' || (n % ${size.people}::int + 1)`;
  await sql`INSERT INTO ai.turns (short_id, conversation_id, status, completed_at, run_config)
    SELECT 'turn-' || n, id, 'completed', now(), '{"kind":"chat","input":[]}' FROM ai.conversations, generate_series(1, 5) n
    WHERE short_id LIKE 'many-%'`;
  await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, role, message, search_text, loop_id)
    SELECT 'message-' || n, chat.id, n, CASE WHEN n % 2 = 1 THEN 'user' ELSE 'assistant' END,
      jsonb_build_object('role', 'user', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', repeat(chat.title || ' ', 60)))),
      repeat(chat.title || ' ', 20), turn.id::text
    FROM ai.conversations chat CROSS JOIN generate_series(1, 10) n
    JOIN ai.turns turn ON turn.conversation_id = chat.id AND turn.short_id = 'turn-' || ((n + 1) / 2) WHERE chat.short_id LIKE 'many-%'`;
  await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin)
    SELECT id, '/input/plan.pdf', decode(repeat(md5(short_id), 1250), 'hex'), 'application/pdf', 20000, 'user' FROM ai.conversations
    WHERE short_id LIKE 'many-%0'`;
  await sql`INSERT INTO ai.conversation_sources (conversation_id, kind, source_key, title, source_turn_id)
    SELECT conversation_id, 'web', 'https://example.com/' || short_id, 'Example', id FROM ai.turns`;
  await sql`INSERT INTO ai.conversation_resource_refs (conversation_id, resource_type, resource_id, title, source_turn_id)
    SELECT conversation_id, 'mail.message', short_id, 'Example', id FROM ai.turns`;
  await sql`INSERT INTO ai.tool_calls (turn_id, conversation_id, call_id, tool_name) SELECT id, conversation_id, 'call', 'mail.search' FROM ai.turns`;
  await sql`INSERT INTO ai.turn_steers (conversation_id, turn_id, seq, client_request_id, text, message_id)
    SELECT message.conversation_id, message.loop_id::uuid, 1, 'request', 'In blue', message.id FROM ai.messages message WHERE message.seq = 1`;
  await asBeforeAgents(async () => {
    await sql`INSERT INTO ai.memories (short_id, user_id, kind, content, source_conversation_id, source_message_id)
      SELECT 'memory-' || chat.short_id, chat.created_by_user_id, 'fact', 'Example ' || chat.short_id, chat.id, message.id
      FROM ai.conversations chat JOIN ai.messages message ON message.conversation_id = chat.id AND message.seq = 2`;
    await sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_id, turn_id, conversation_title)
      SELECT 'run-' || chat.short_id, chat.created_by_user_id, chat.id, turn.id, 'Example'
      FROM ai.conversations chat JOIN ai.turns turn ON turn.conversation_id = chat.id AND turn.short_id = 'turn-1'`;
  });
  await sql`INSERT INTO ai.structured_runs (task, status, duration_ms, user_id, conversation_id, turn_id)
    SELECT 'chat.title', 'ok', 10, chat.created_by_user_id, chat.id, turn.id
    FROM ai.conversations chat JOIN ai.turns turn ON turn.conversation_id = chat.id`;
  await sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, input_hash, conversation_id)
    SELECT created_by_user_id, gen_random_uuid(), 'hash', id FROM ai.conversations`;
  // As the removal of a person leaves it, without the time that PostgreSQL needs for it here.
  await sql`UPDATE ai.conversations SET created_by_user_id = NULL WHERE created_by_user_id IN
    (SELECT id FROM auth.users WHERE uid LIKE 'many-%' AND substring(uid FROM 6)::int % 20 = 0)`;
  for (const table of tables) await sql.unsafe(`ALTER TABLE ${table} ENABLE TRIGGER USER`).simple();
  await sql`ANALYZE`.simple();
  const [row] = await sql<{ kept: number; withoutPerson: number }[]>`SELECT count(created_by_user_id)::int AS kept,
    (count(*) - count(created_by_user_id))::int AS "withoutPerson" FROM ai.conversations`;
  return row!;
};
