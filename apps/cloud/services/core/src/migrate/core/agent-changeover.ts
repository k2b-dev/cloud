import { sql } from "@k2b/cloud";
import { hasChatsFromBefore } from "@k2b/cloud/ai";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";
import { chatsStep } from "./agent-changeover-chats";
import { defaultAgentsStep } from "./agent-changeover-default-agents";
import { memoriesStep } from "./agent-changeover-memories";
import { messageDraftsStep } from "./agent-changeover-message-drafts";

/**
 * The one conversion of old data to agents (#7306). Everything that existed before agents, such as chats and wake-ups,
 * changes in one transaction when Core starts, or not at all.
 *
 * To add a step:
 *
 * 1. Write it in a file of its own beside this one and add it to `AGENT_CHANGEOVER_STEPS`, after every step whose result it
 *    reads. The order of the list is the order in which the steps run.
 * 2. The step gets the transaction and nothing else. Read and write only with it: what goes through `sql` stays when a later
 *    step fails. It can run again from the beginning after a lock conflict, so it sends and starts nothing.
 *    A step never swallows an error, also not one that it caught in a savepoint: the frame would then write the mark, and what
 *    the step left undone would never be converted.
 * 3. Do not lock or create tables for later. Tables and columns belong to the migration of their own part, which has run
 *    before. A step may return numbers, such as how many agents it created, and they stand in the log after the conversion.
 *    Return no names and no ids.
 * 4. Test the step alone in a file beside it: `useMigratedDatabase()`, delete the mark, insert old rows with plain SQL, then
 *    `migrate(sql, [yourStep])`. Show the data afterward, and that a second call changes nothing. `scripts/fixtures/agents`
 *    prepares agents. The rules of the frame stand in `agent-changeover.integration.test.ts` already.
 *
 * One mark in `ai.agent_changeover` stands for all steps. An installation that has it runs none of them again, so a step
 * that is added after a release would never run there. A new database has nothing to convert and only gets the mark.
 *
 * All Cores and applications are stopped for the update, so nobody else uses the chats. The frame locks them for everybody
 * before the first step, because the last one changes their table. A backup that still reads them then costs no finished
 * step, and the error names it.
 */
export type AgentChangeoverStep = {
  /** Stands in the log and in the error when the step fails. */
  name: string;
  run: (tx: SQL) => Promise<Record<string, number> | void>;
};

export const AGENT_CHANGEOVER_STEPS: readonly AgentChangeoverStep[] = [defaultAgentsStep, messageDraftsStep, memoriesStep, chatsStep];

const converted = async (db: SQL) => (await db`SELECT 1 FROM ai.agent_changeover`).length > 0;

export const migrate = async (db: SQL = sql, steps: readonly AgentChangeoverStep[] = AGENT_CHANGEOVER_STEPS): Promise<void> => {
  await db`
    CREATE TABLE IF NOT EXISTS ai.agent_changeover (
      singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
      converted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  if (await converted(db)) return;
  let running: string | undefined;
  let reports: string[] = [];
  try {
    await withTableLock(db, ["ai.agent_changeover", "ai.conversations"], async (tx) => {
      // A lock conflict starts the transaction again, so nothing of the first attempt counts.
      running = undefined;
      reports = [];
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('ai.agent_changeover', 0))`;
      // Another Core was faster.
      if (await converted(tx)) return;
      const todo = (await hasChatsFromBefore(tx)) ? steps : [];
      // Everybody reads their chats anew after the update, so no open page has to hear of each one.
      if (todo.length)
        await tx`LOCK TABLE ai.conversations IN ACCESS EXCLUSIVE MODE;
          ALTER TABLE ai.conversations DISABLE TRIGGER ai_live_conversations_changed`.simple();
      for (const step of todo) {
        running = step.name;
        const numbers = await step.run(tx);
        // A constraint that waits for the end of the transaction would otherwise fail there, where no step has a name.
        // Every such constraint of Cloud is INITIALLY DEFERRED, so the next step finds them as this one did.
        await tx`SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED`.simple();
        reports.push([step.name, ...Object.entries(numbers ?? {}).map(([label, count]) => `${label} ${count}`)].join(", "));
      }
      running = undefined;
      if (todo.length) await tx`ALTER TABLE ai.conversations ENABLE TRIGGER ai_live_conversations_changed`.simple();
      await tx`INSERT INTO ai.agent_changeover DEFAULT VALUES`;
    });
  } catch (error) {
    if (running === undefined) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    // The accounts and keys were converted before, in a transaction of their own, and stay converted.
    throw new Error(`The conversion to agents failed in the step "${running}", and nothing of it was saved: ${reason}`, { cause: error });
  }
  for (const report of reports) console.log(`  ✓ agents: ${report}`);
};
