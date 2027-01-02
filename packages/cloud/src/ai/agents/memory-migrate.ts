import type { SQL } from "bun";
import { addColumns, createIndexes, withTableLock } from "../../services/migration-ddl";

/** Everything that was learned, each with the rule that it has an agent. */
const LEARNED = {
  "ai.memories": "ai_memories_agent_check",
  "ai.memory_learning_runs": "ai_memory_learning_runs_agent_check",
  "ai.memory_workflow_evidence": "ai_memory_workflow_evidence_agent_check",
} as const;

/** The same text once for each person. Now it may stand at two agents of a person. */
const FORMER_UNIQUE_INDEX = "ai.idx_ai_memories_user_content_active";

const exists = async (db: SQL, relation: string) =>
  (await db<{ exists: boolean }[]>`SELECT to_regclass(${relation}) IS NOT NULL AS exists`)[0]?.exists === true;

/** Every new row needs an agent from now on, in every installation. Older rows wait for the conversion to agents. */
const requireAgent = async (db: SQL, table: string, constraint: string) => {
  const required = async (on: SQL) =>
    (await on`SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = to_regclass(${table}) AND conname = ${constraint}`).length > 0;
  if (await required(db)) return;
  await withTableLock(db, table, async (tx) => {
    if (await required(tx)) return;
    await tx.unsafe(`ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK (agent_id IS NOT NULL) NOT VALID`).simple();
  });
};

/** What learning cost each person, and nothing about the chat: no title, no chat and no agent. The run may be gone. */
const createBookings = async (db: SQL) => {
  const bookings = "ai.memory_learning_bookings";
  if (await exists(db, bookings)) return;
  await withTableLock(db, "ai.memory_learning_runs", async (tx) => {
    if (await exists(tx, bookings)) return;
    await tx`CREATE TABLE ai.memory_learning_bookings (
      run_id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      tokens INTEGER NOT NULL,
      booked_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`.simple();
    await tx`CREATE INDEX idx_ai_memory_learning_bookings_user ON ai.memory_learning_bookings (user_id, booked_at)`.simple();
    // In the same transaction, so that nobody gets a second budget in the month of the update.
    await tx`INSERT INTO ai.memory_learning_bookings (run_id, user_id, tokens, booked_at)
      SELECT id, user_id, accounted_tokens, created_at FROM ai.memory_learning_runs WHERE created_at >= date_trunc('month', now())`;
  });
};

/**
 * To which agent an entry, its earlier versions, a learning run and an observation belong. They end with their agent, and as
 * before with their person. The budget for learning stays one for each person, so its bookings know no agent.
 *
 * The rule that every row has an agent holds for new and changed rows from the first start on. It is never checked for the
 * rows that are older: the conversion gives them their agent, and a row of somebody who is being removed stays as it is.
 *
 * An older Core that somebody starts by mistake cannot store an entry or a learning run, because it names no agent, and each of
 * its learning runs begins with a row that the database refuses. Its learning can still mark finished turns and open
 * observations as reviewed, because it looks at the person alone. It creates its index again, or does not start if the same
 * text stands at two agents of a person. The next start here takes the index away.
 */
export const migrateAgentMemory = async (db: SQL): Promise<void> => {
  for (const [table, constraint] of Object.entries(LEARNED)) {
    await addColumns(db, table, { agent_id: "UUID REFERENCES ai.agents(id) ON DELETE CASCADE" });
    await requireAgent(db, table, constraint);
  }
  await createIndexes(db, "ai.memories", [
    {
      name: "uniq_ai_memories_agent_content_active",
      definition: "(agent_id, user_id, lower(content)) WHERE deleted_at IS NULL AND superseded_by_id IS NULL",
      unique: true,
    },
    { name: "idx_ai_memories_agent", definition: "(agent_id, user_id)" },
  ]);
  await createIndexes(db, "ai.memory_learning_runs", [
    { name: "idx_ai_memory_learning_runs_agent_created", definition: "(agent_id, user_id, created_at DESC, id DESC)" },
  ]);
  await createIndexes(db, "ai.memory_workflow_evidence", [
    { name: "idx_ai_memory_workflow_evidence_agent", definition: "(agent_id, user_id)" },
  ]);
  if (await exists(db, FORMER_UNIQUE_INDEX))
    await withTableLock(db, "ai.memories", (tx) => tx.unsafe(`DROP INDEX IF EXISTS ${FORMER_UNIQUE_INDEX}`).simple());
  await createBookings(db);
};
