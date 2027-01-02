import type { SQL } from "bun";
import { addColumns, createIndexes, replaceTrigger, withTableLock } from "../../services/migration-ddl";
import { JOB_ENDS, JOB_STATE_CHANGES, JOB_STATES } from "./job-states";
import { JOB_GIVER_KINDS, JOB_RESULT_MAX_BYTES, JOB_SOURCES } from "./jobs";

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");

const createTable = async (tx: SQL) => {
  await tx
    .unsafe(`
    CREATE TABLE IF NOT EXISTS ai.agent_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      agent_id UUID NOT NULL REFERENCES ai.agents(id) ON DELETE CASCADE,
      conversation_id UUID NOT NULL REFERENCES ai.conversations(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      source_id TEXT,
      key TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      ceiling JSONB,
      given_by_kind TEXT NOT NULL,
      given_by_id UUID NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued',
      result JSONB,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      state_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ,
      CONSTRAINT ai_agent_jobs_chat_key UNIQUE (id, conversation_id),
      CONSTRAINT ai_agent_jobs_source_check CHECK (source IN (${list(JOB_SOURCES)})),
      CONSTRAINT ai_agent_jobs_source_id_check CHECK (length(source_id) BETWEEN 1 AND 200),
      CONSTRAINT ai_agent_jobs_key_check CHECK (length(key) BETWEEN 1 AND 200),
      CONSTRAINT ai_agent_jobs_input_hash_check CHECK (input_hash ~ '^[0-9a-f]{64}$'),
      CONSTRAINT ai_agent_jobs_ceiling_check CHECK (jsonb_typeof(ceiling) = 'object'),
      CONSTRAINT ai_agent_jobs_giver_check CHECK (given_by_kind IN (${list(JOB_GIVER_KINDS)})),
      CONSTRAINT ai_agent_jobs_end_check CHECK ((state IN (${list(JOB_ENDS)})) = (finished_at IS NOT NULL)),
      CONSTRAINT ai_agent_jobs_result_check CHECK ((state = 'done') = (result IS NOT NULL)),
      CONSTRAINT ai_agent_jobs_result_form_check
        CHECK (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= ${JOB_RESULT_MAX_BYTES}),
      CONSTRAINT ai_agent_jobs_reason_check CHECK ((state IN ('failed', 'stopped')) = (reason IS NOT NULL)),
      CONSTRAINT ai_agent_jobs_reason_code_check CHECK (reason ~ '^[a-z][a-z0-9_]{0,63}$')
    )`)
    .simple();
};

/**
 * Every function has a name that no release had before, so an older Core that starts again does not replace its text. Each
 * one reads with the rights of its owner: an application that deletes a person, and jobs with them, needs no right on jobs.
 */
const createFunctions = (db: SQL) => {
  const define = (name: string, declare: string, body: string) => `
    CREATE OR REPLACE FUNCTION ai.${name}() RETURNS trigger AS $$
    ${declare}
    BEGIN
      ${body}
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.${name}() FROM PUBLIC;`;
  const refuse = (message: string, values = "") => `RAISE EXCEPTION '${message}'${values} USING ERRCODE = '23514';`;
  const changes = JOB_STATES.flatMap((from) => JOB_STATE_CHANGES[from].map((to) => `('${from}', '${to}')`));
  return db
    .unsafe(
      [
        define(
          "check_agent_job_step",
          "DECLARE kept ai.agent_jobs;",
          // `kept` is the old row with the new end. Compared as a whole, it also protects every column that is added later, and
          // the time of the state, which only this function sets.
          `IF TG_OP = 'INSERT' THEN
            IF NEW.state IS DISTINCT FROM 'queued' THEN ${refuse("A new job starts at queued")} END IF;
            NEW.state_changed_at := NEW.created_at;
            RETURN NEW;
          END IF;
          kept := OLD;
          kept.state := NEW.state;
          kept.result := NEW.result;
          kept.reason := NEW.reason;
          kept.finished_at := NEW.finished_at;
          IF kept IS DISTINCT FROM NEW THEN
            ${refuse("A job keeps everything except its state, its result and its end")}
          END IF;
          IF ((OLD.state, NEW.state) IN (${changes.join(", ")})) IS NOT TRUE THEN
            ${refuse("A job cannot go from % to %", ", OLD.state, NEW.state")}
          END IF;
          NEW.state_changed_at := clock_timestamp();
          NEW.finished_at := CASE WHEN NEW.state IN (${list(JOB_ENDS)}) THEN NEW.state_changed_at END;
          RETURN NEW;`,
        ),
        define(
          "refuse_unknown_agent_job_giver",
          "",
          // The lock is the one of a foreign key: a person or an account that is being deleted gives no job.
          `IF NEW.given_by_kind = 'person' THEN
            PERFORM 1 FROM auth.users WHERE id = NEW.given_by_id FOR KEY SHARE;
          ELSE
            PERFORM 1 FROM auth.service_accounts WHERE id = NEW.given_by_id FOR KEY SHARE;
          END IF;
          IF NOT FOUND THEN ${refuse("A job is given by a person or a service account that exists")} END IF;
          RETURN NULL;`,
        ),
        define(
          "refuse_agent_job_delete",
          "",
          `IF EXISTS (SELECT 1 FROM ai.conversations WHERE id = OLD.conversation_id)
            AND EXISTS (SELECT 1 FROM ai.agents WHERE id = OLD.agent_id) THEN
            ${refuse("A job ends only with its chat or its agent")}
          END IF;
          RETURN NULL;`,
        ),
        define(
          "refuse_agent_job_in_foreign_chat",
          "",
          // Without a lock: an agent that stands at a chat stays there, see below.
          `IF NOT EXISTS (SELECT 1 FROM ai.conversations WHERE id = NEW.conversation_id AND agent_id = NEW.agent_id) THEN
            ${refuse("A job and its chat belong to the same agent")}
          END IF;
          RETURN NULL;`,
        ),
        define(
          "refuse_chat_agent_change",
          "",
          // It does not look for jobs. Two transactions at the same moment might not see each other's rows.
          // The id counts too: one statement can move the chat away and put one of another agent under its id, and no foreign
          // key refuses that.
          `IF OLD.agent_id IS NOT NULL AND (NEW.id, NEW.agent_id) IS DISTINCT FROM (OLD.id, OLD.agent_id) THEN
            ${refuse("A chat that has an agent keeps it and its id")}
          END IF;
          RETURN NULL;`,
        ),
      ].join("\n"),
    )
    .simple();
};

const TRIGGERS: [table: string, name: string, definition: string][] = [
  ["ai.agent_jobs", "agent_job_step", "BEFORE INSERT OR UPDATE ON ai.agent_jobs FOR EACH ROW EXECUTE FUNCTION ai.check_agent_job_step()"],
  ["ai.agent_jobs", "agent_job_giver", "AFTER INSERT ON ai.agent_jobs FOR EACH ROW EXECUTE FUNCTION ai.refuse_unknown_agent_job_giver()"],
  ["ai.agent_jobs", "agent_job_kept", "AFTER DELETE ON ai.agent_jobs FOR EACH ROW EXECUTE FUNCTION ai.refuse_agent_job_delete()"],
  ["ai.agent_jobs", "agent_job_chat", "AFTER INSERT ON ai.agent_jobs FOR EACH ROW EXECUTE FUNCTION ai.refuse_agent_job_in_foreign_chat()"],
  [
    "ai.conversations",
    "chat_agent_kept",
    "AFTER UPDATE OF id, agent_id ON ai.conversations FOR EACH ROW EXECUTE FUNCTION ai.refuse_chat_agent_change()",
  ],
];

/**
 * What can point to a job, with the constraint that lets it point only to a job of its own chat.
 *
 * `job_id` has no index yet. Deleting a job finds its turns by their chat, but reads all of `ai.queued_messages`. Whoever
 * looks for messages or turns by their job, or deletes chats with jobs, adds the index then, and first makes the DDL of both
 * tables ask the catalog: `migrateCloudAi` changes them at each start without that. The next Core, also one of an older
 * release, would wait behind a build in the background, which holds its table until every older transaction has ended, and
 * everybody who writes in a chat would wait behind that Core.
 */
const LINKS = { "ai.queued_messages": "ai_queued_messages_job_fkey", "ai.turns": "ai_turns_job_fkey" };

const linkToJob = async (db: SQL, table: string, constraint: string) => {
  const linked = async (on: SQL) =>
    (await on`SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = to_regclass(${table}) AND conname = ${constraint}`).length > 0;
  await addColumns(db, table, { job_id: "UUID" });
  if (await linked(db)) return;
  await withTableLock(db, [table, "ai.agent_jobs"], async (tx) => {
    if (await linked(tx)) return;
    // NOT VALID checks every write from now on and skips only the scan of these large tables, in which no row has a job.
    await tx
      .unsafe(`ALTER TABLE ${table} ADD CONSTRAINT ${constraint} FOREIGN KEY (job_id, conversation_id)
        REFERENCES ai.agent_jobs(id, conversation_id) ON DELETE SET NULL (job_id) NOT VALID`)
      .simple();
  });
};

/**
 * The jobs of agents, and everything that a job must never do. The database refuses it whoever writes, also past the
 * functions in `./jobs`.
 *
 * - A job starts at `queued` and changes its state only as `JOB_STATE_CHANGES` says. Nothing else in it changes, except
 *   that each change brings its time, and the end either a result or a reason. An ended job never changes again.
 * - It ends with its chat or its agent, and nobody deletes it before.
 * - It keeps the plain id of who gave it, without a foreign key. The person or the account must exist when the job is
 *   created and can be deleted later. The id then stays, so no exception to the rule above is needed. Whoever puts another
 *   person under that id gives them everything of the first one, not only jobs, so no rule here looks for it.
 * - A message and a turn point only to a job of their own chat.
 * - Its chat belongs to its agent, and stays there: a chat of today can get an agent, and a chat that has one keeps it
 *   and its id. A chat without an agent may change both, because it holds no job. So a new job only reads its chat. It writes
 *   nothing there, and nobody is told that the chat has changed.
 */
export const migrateAgentJobs = async (db: SQL): Promise<void> => {
  const [installed] = await db<{ exists: boolean }[]>`SELECT to_regclass('ai.agent_jobs') IS NOT NULL AS exists`;
  if (!installed?.exists) await withTableLock(db, ["ai.agents", "ai.conversations"], createTable);
  await createIndexes(db, "ai.agent_jobs", [
    {
      name: "uniq_ai_agent_jobs_key",
      definition: "(agent_id, source, source_id, given_by_kind, given_by_id, key) NULLS NOT DISTINCT",
      unique: true,
    },
    // Also finds the jobs that have not ended, whose time is empty.
    { name: "idx_ai_agent_jobs_chat", definition: "(conversation_id, finished_at)" },
  ]);
  await createFunctions(db);
  for (const [table, name, definition] of TRIGGERS) await replaceTrigger(db, table, name, `CREATE TRIGGER ${name} ${definition}`);
  for (const [table, constraint] of Object.entries(LINKS)) await linkToJob(db, table, constraint);
};
