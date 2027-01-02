import type { SQL } from "bun";
import { sql } from "../../runtime/clients";
import { buildConcurrentIndexesInBackground } from "../../services/concurrent-index";
import { logger } from "../../services/logging";
import { createIndexes, replaceTrigger, withTableLock } from "../../services/migration-ddl";
import { createDeferredTrigger, migrateAgentAccess } from "./agent-access-migrate";
import { migrateAgentMandates } from "./agent-mandates-migrate";
import { AGENT_CHAT_INDEXES, migrateChatColumns } from "./chat-columns-migrate";
import {
  AGENT_ACCESS_LEVELS,
  AGENT_ACCOUNT_ENDED_CONSTRAINT,
  AGENT_ENDED_CONSTRAINT,
  AGENT_MANDATE_WORKLOAD_TYPE,
  AGENT_PLACE_LEVELS,
  AGENT_RESOURCE_TYPE,
  AGENT_RULE_LEVELS,
  DEFAULT_AGENT_CONSTRAINT,
} from "./contracts";
import { migrateAgentJobs } from "./jobs-migrate";
import { migrateAgentMemory } from "./memory-migrate";

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");

const createTables = async (tx: SQL) => {
  await tx
    .unsafe(`
    CREATE TABLE IF NOT EXISTS ai.agents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      short_id TEXT NOT NULL,
      owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      private_chats BOOLEAN NOT NULL DEFAULT false,
      is_default BOOLEAN NOT NULL DEFAULT false,
      account_id UUID NOT NULL REFERENCES auth.service_accounts(id),
      name TEXT NOT NULL,
      avatar JSONB,
      summary TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      model JSONB,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ai_agents_short_id_key UNIQUE (short_id),
      CONSTRAINT ai_agents_account_key UNIQUE (account_id),
      CONSTRAINT ai_agents_kind_check CHECK (NOT (private_chats AND owner_user_id IS NOT NULL)),
      CONSTRAINT ai_agents_default_check CHECK (NOT is_default OR owner_user_id IS NOT NULL),
      CONSTRAINT ai_agents_short_id_check CHECK (length(short_id) BETWEEN 1 AND 64),
      CONSTRAINT ai_agents_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 120),
      CONSTRAINT ai_agents_avatar_check CHECK (jsonb_typeof(avatar) = 'object'),
      CONSTRAINT ai_agents_summary_check CHECK (length(summary) <= 500),
      CONSTRAINT ai_agents_instructions_check CHECK (length(instructions) <= 16000),
      CONSTRAINT ai_agents_model_check CHECK (jsonb_typeof(model) = 'object')
    );
    CREATE TABLE IF NOT EXISTS ai.agent_access (
      agent_id UUID NOT NULL REFERENCES ai.agents(id) ON DELETE CASCADE,
      access_id UUID NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      short_id TEXT NOT NULL,
      PRIMARY KEY (agent_id, access_id),
      CONSTRAINT ai_agent_access_short_id_key UNIQUE (agent_id, short_id)
    );
    CREATE TABLE IF NOT EXISTS ai.agent_rules (
      agent_id UUID NOT NULL REFERENCES ai.agents(id) ON DELETE CASCADE,
      capability TEXT NOT NULL,
      level TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      PRIMARY KEY (agent_id, capability),
      CONSTRAINT ai_agent_rules_level_check CHECK (level IN (${list(AGENT_RULE_LEVELS)})),
      CONSTRAINT ai_agent_rules_capability_check CHECK (length(capability) BETWEEN 1 AND 180)
    );
    CREATE TABLE IF NOT EXISTS ai.agent_places (
      agent_id UUID NOT NULL REFERENCES ai.agents(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      id TEXT NOT NULL,
      title TEXT NOT NULL,
      level TEXT NOT NULL,
      added_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      PRIMARY KEY (agent_id, type, id),
      CONSTRAINT ai_agent_places_level_check CHECK (level IN (${list(AGENT_PLACE_LEVELS)})),
      CONSTRAINT ai_agent_places_type_check CHECK (length(type) BETWEEN 1 AND 180),
      CONSTRAINT ai_agent_places_id_check CHECK (length(id) BETWEEN 1 AND 512),
      CONSTRAINT ai_agent_places_title_check CHECK (length(title) BETWEEN 1 AND 500)
    );
    COMMENT ON TABLE ai.agent_places IS 'A reminder of where somebody added the agent. It gives no access.'`)
    .simple();
};

/**
 * What a rule over several tables refuses. Every function has a name that no release had before, so an older Core that
 * starts again does not replace its text. Each one reads with the rights of its owner: an application that changes a
 * grant or an account needs no right on the tables of agents.
 *
 * All of them run after the write, so that a missing row or a taken name keeps the words of its own constraint.
 *
 * One statement can take a row away and put another one under its id, and no foreign key refuses that. A grant can be moved
 * or deleted for this. The id of an account never changes, so for an account only the deletion is left. A rule about the
 * account or the grant of an agent therefore looks at every row that comes to stand under such an id, not at what changed
 * in it.
 */
const createFunctions = (db: SQL) => {
  const define = (name: string, declare: string, body: string) => `
    CREATE OR REPLACE FUNCTION ai.${name}() RETURNS trigger AS $$
    ${declare}
    BEGIN
      ${body}
      RETURN NULL;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.${name}() FROM PUBLIC;`;
  /** `account` was made for exactly `agent`. */
  const madeFor = (account: string, agent: string) => `(${account}.managed_by_app = 'core'
    AND ${account}.managed_for_type = '${AGENT_RESOURCE_TYPE}' AND ${account}.managed_for_id = ${agent}.short_id
    AND CASE WHEN ${agent}.owner_user_id IS NULL
      THEN ${account}.owned_by_type = '${AGENT_RESOURCE_TYPE}' AND ${account}.owned_by_id = ${agent}.short_id AND ${account}.account_access = 'own'
      ELSE ${account}.owned_by_user_id = ${agent}.owner_user_id AND ${account}.account_access = 'owner' END)`;
  /** `account` was made for a personal agent, whether that agent still exists or not. Nothing makes or unmakes this later. */
  const ofPersonalAgent = (account: string) =>
    `(${account}.managed_for_type = '${AGENT_RESOURCE_TYPE}' AND ${account}.account_access = 'owner')`;
  const accountFacts = (account: string) =>
    `(${["owned_by_user_id", "account_access", "managed_by_app", "managed_for_type", "managed_for_id"].map((column) => `${account}.${column}`).join(", ")})`;
  const refuse = (message: string, constraint?: string) =>
    `RAISE EXCEPTION '${message}' USING ERRCODE = '23514'${constraint ? `, CONSTRAINT = '${constraint}'` : ""};`;
  return db
    .unsafe(
      [
        define(
          "refuse_agent_identity_change",
          "",
          `IF (NEW.id, NEW.short_id, NEW.owner_user_id, NEW.private_chats, NEW.account_id)
            IS DISTINCT FROM (OLD.id, OLD.short_id, OLD.owner_user_id, OLD.private_chats, OLD.account_id) THEN
            ${refuse("An agent keeps its id, its kind, its person and its account")}
          END IF;`,
        ),
        define(
          "refuse_foreign_agent_account",
          "",
          // Writes the row instead of only reading it, for the same reason as at a grant below. A disabled account is the
          // one of a deleted agent, and whoever takes it would take the id of that agent, too.
          `UPDATE auth.service_accounts account SET managed_for_id = managed_for_id
            WHERE account.id = NEW.account_id AND account.status <> 'disabled' AND ${madeFor("account", "NEW")}
              AND NOT EXISTS (SELECT 1 FROM auth.mandates WHERE subject_service_account_id = account.id);
          IF NOT FOUND THEN
            ${refuse("The account of an agent must be a new one, made for exactly this agent")}
          END IF;
          IF current_setting('transaction_isolation') <> 'read committed' THEN
            -- An older view of the data does not show the end of an agent that came after it.
            RAISE EXCEPTION 'Adding an agent needs a READ COMMITTED transaction' USING ERRCODE = '25000';
          END IF;
          IF EXISTS (SELECT 1 FROM auth.ended_resources WHERE type = '${AGENT_RESOURCE_TYPE}' AND id = NEW.short_id) THEN
            ${refuse("This id belonged to an agent that was deleted", AGENT_ENDED_CONSTRAINT)}
          END IF;`,
        ),
        define(
          "end_agent_account",
          "",
          // Disables the account also when it looks disabled already: somebody may be enabling it at this moment, and the
          // update waits for them. When the person is removed, the account may be gone before the agent.
          //
          // The mandate ends before the account is disabled, because that would only pause it. The account is locked first, as
          // by everybody who stops an account. A person who is being removed takes the mandate along.
          `IF OLD.owner_user_id IS NULL THEN
            DELETE FROM auth.service_accounts WHERE id = OLD.account_id;
          ELSE
            PERFORM 1 FROM auth.service_accounts WHERE id = OLD.account_id FOR NO KEY UPDATE;
            IF EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.owner_user_id) THEN
              WITH ended AS (
                UPDATE auth.mandates SET state = 'revoked', revision = revision + 1, updated_at = now(), revoked_at = now(),
                  revoke_reason = 'The agent was deleted'
                WHERE subject_service_account_id = OLD.account_id AND owner_app_id = 'core'
                  AND workload_type = '${AGENT_MANDATE_WORKLOAD_TYPE}' AND state <> 'revoked'
                RETURNING id, owner_app_id, workload_type, workload_id, revoke_reason
              )
              INSERT INTO audit.events (action, outcome, target_type, target_id, reason, metadata)
              SELECT 'mandate.revoke', 'allowed', 'mandate', ended.id::text, ended.revoke_reason, jsonb_build_object('automatic', true,
                'serviceAccountId', OLD.account_id, 'ownerAppId', ended.owner_app_id, 'workloadType', ended.workload_type, 'workloadId', ended.workload_id)
              FROM ended;
            END IF;
            UPDATE auth.service_accounts SET status = 'disabled' WHERE id = OLD.account_id;
          END IF;`,
        ),
        define(
          "refuse_person_without_default_agent",
          "DECLARE person uuid := COALESCE(NEW.owner_user_id, OLD.owner_user_id);",
          // It runs at the commit. A default goes only in a transaction that brings another one, and the unique index lets
          // no second one stand beside it, so the default that this one sees cannot be on its way out somewhere else.
          `IF person IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users WHERE id = person)
            AND NOT EXISTS (SELECT 1 FROM ai.agents WHERE owner_user_id = person AND is_default) THEN
            ${refuse("A person who has agents always has a default agent", DEFAULT_AGENT_CONSTRAINT)}
          END IF;`,
        ),
        define(
          "keep_personal_agent_account",
          "",
          `IF TG_OP = 'DELETE' THEN
            IF ${ofPersonalAgent("OLD")} AND EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.owned_by_user_id) THEN
              ${refuse("The account of a personal agent stays until its person is removed")}
            END IF;
          ELSIF (${ofPersonalAgent("OLD")} OR ${ofPersonalAgent("NEW")}) AND ${accountFacts("OLD")} IS DISTINCT FROM ${accountFacts("NEW")} THEN
            ${refuse("The account of a personal agent keeps its person, its access and its agent")}
          ELSIF ${ofPersonalAgent("NEW")} AND OLD.status = 'disabled' AND NEW.status <> 'disabled'
            AND NOT EXISTS (SELECT 1 FROM ai.agents WHERE account_id = NEW.id) THEN
            ${refuse("The agent of this account was deleted, so the account stays disabled", AGENT_ACCOUNT_ENDED_CONSTRAINT)}
          END IF;`,
        ),
        define(
          "refuse_personal_agent_account",
          "",
          // A plain read is enough, because an account never becomes one of a personal agent after it was created.
          `IF EXISTS (SELECT 1 FROM auth.service_accounts account WHERE account.id = NEW.service_account_id AND ${ofPersonalAgent("account")}) THEN
            ${refuse("The account of a personal agent acts with the rights of its person, so nothing is shared with it and no group has it")}
          END IF;`,
        ),
        define(
          "refuse_agent_account_change",
          "",
          `IF EXISTS (SELECT 1 FROM ai.agents agent WHERE agent.account_id = NEW.id AND ${madeFor("NEW", "agent")} IS NOT TRUE) THEN
            ${refuse("The account of an agent keeps its owner, its access and its agent")}
          END IF;`,
        ),
        define(
          "refuse_at_personal_agent",
          "",
          `IF NOT EXISTS (SELECT 1 FROM ai.agents agent WHERE agent.id = NEW.agent_id AND agent.owner_user_id IS NULL) THEN
            ${refuse("Only a shared agent can have grants and places")}
          END IF;`,
        ),
        define(
          "refuse_agent_access_level",
          "DECLARE level text;",
          // Writes the row instead of only reading it. Of two transactions that attach the grant and change its level at the
          // same moment the second one then sees the first, at every isolation level.
          `UPDATE auth.access SET permission = permission WHERE id = NEW.access_id RETURNING permission::text INTO level;
          IF level IS NULL OR level NOT IN (${list(AGENT_ACCESS_LEVELS)}) THEN
            ${refuse("An agent has only the levels Use (read) and Manage (admin)")}
          END IF;`,
        ),
        define(
          "refuse_level_of_agent_access",
          "",
          `IF NEW.permission::text NOT IN (${list(AGENT_ACCESS_LEVELS)})
            AND EXISTS (SELECT 1 FROM ai.agent_access grants WHERE grants.access_id = NEW.id) THEN
            ${refuse("An agent has only the levels Use (read) and Manage (admin)")}
          END IF;`,
        ),
      ].join("\n"),
    )
    .simple();
};

const TRIGGERS: [table: string, name: string, definition: string][] = [
  ["ai.agents", "agent_identity", "AFTER UPDATE ON ai.agents FOR EACH ROW EXECUTE FUNCTION ai.refuse_agent_identity_change()"],
  ["ai.agents", "agent_account", "AFTER INSERT ON ai.agents FOR EACH ROW EXECUTE FUNCTION ai.refuse_foreign_agent_account()"],
  ["ai.agents", "agent_account_ends", "AFTER DELETE ON ai.agents FOR EACH ROW EXECUTE FUNCTION ai.end_agent_account()"],
  [
    "ai.agent_access",
    "agent_access_shared",
    "AFTER INSERT OR UPDATE OF agent_id ON ai.agent_access FOR EACH ROW EXECUTE FUNCTION ai.refuse_at_personal_agent()",
  ],
  [
    "ai.agent_access",
    "agent_access_level",
    // Not for every write: `agent_manager_leaves` writes here while the entry itself is being changed.
    "AFTER INSERT OR UPDATE OF agent_id, access_id ON ai.agent_access FOR EACH ROW EXECUTE FUNCTION ai.refuse_agent_access_level()",
  ],
  [
    "ai.agent_places",
    "agent_places_shared",
    "AFTER INSERT OR UPDATE ON ai.agent_places FOR EACH ROW EXECUTE FUNCTION ai.refuse_at_personal_agent()",
  ],
  [
    "auth.access",
    "agent_access_level",
    "AFTER INSERT OR UPDATE ON auth.access FOR EACH ROW EXECUTE FUNCTION ai.refuse_level_of_agent_access()",
  ],
  [
    "auth.service_accounts",
    "agent_account_kept",
    "AFTER INSERT OR UPDATE ON auth.service_accounts FOR EACH ROW EXECUTE FUNCTION ai.refuse_agent_account_change()",
  ],
  [
    "auth.service_accounts",
    "personal_agent_account_kept",
    "AFTER DELETE OR UPDATE ON auth.service_accounts FOR EACH ROW EXECUTE FUNCTION ai.keep_personal_agent_account()",
  ],
  ...["auth.access", "auth.service_account_groups", "auth.group_manager_service_accounts"].map((table): [string, string, string] => [
    table,
    "personal_agent_account_refused",
    `AFTER INSERT OR UPDATE OF service_account_id ON ${table} FOR EACH ROW WHEN ((new.service_account_id IS NOT NULL)) EXECUTE FUNCTION ai.refuse_personal_agent_account()`,
  ]),
];

/**
 * The tables of agents, and every state that an agent must never have. The database refuses it whoever writes, also past
 * every function: `AGENT_KINDS` says the same for the code.
 *
 * - The kind and the person of an agent never change, and neither does its account.
 * - A person who has agents has exactly one default agent at every commit, and only an agent of a person can be one. So the
 *   default is deleted only after another one took its place, and the last agent of a person only with the person.
 * - A personal agent has no grants and no places. A shared one has only the levels "Use" (`read`) and "Manage" (`admin`).
 *   `./agent-access-migrate` says who can get them and that the last manager stays.
 * - The account of an agent is made for exactly this agent. The row of an account that still has an agent cannot be deleted.
 * - The account of a shared agent is deleted with it. That of a personal agent is disabled and stays until the person is
 *   removed, because what the agent did for the person is stored under it. Nobody enables it again, and no other agent gets
 *   its id.
 * - Every agent has exactly one mandate, see `./agent-mandates-migrate`.
 * - The account of a personal agent acts with all rights of its person. So it gets no grant of its own, and it is in no group
 *   and manages none.
 *
 * It needs the accounts and grants of Core with all their columns, so Core runs it after its own tables.
 */
export const migrateCloudAgents = async (db: SQL = sql): Promise<void> => {
  const [installed] = await db<{ exists: boolean }[]>`SELECT to_regclass('ai.agent_places') IS NOT NULL AS exists`;
  if (!installed?.exists) await withTableLock(db, ["auth.users", "auth.service_accounts", "auth.access"], createTables);
  await createIndexes(db, "ai.agents", [
    { name: "uniq_ai_agents_default", definition: "(owner_user_id) WHERE is_default", unique: true },
    { name: "idx_ai_agents_owner", definition: "(owner_user_id) WHERE owner_user_id IS NOT NULL" },
  ]);
  await createIndexes(db, "auth.service_accounts", [
    {
      name: "uniq_service_accounts_agent",
      definition: `(managed_for_id) WHERE managed_for_type = '${AGENT_RESOURCE_TYPE}'`,
      unique: true,
    },
  ]);
  await createIndexes(db, "ai.agent_access", [{ name: "idx_ai_agent_access_access", definition: "(access_id)" }]);
  await createFunctions(db);
  for (const [table, name, definition] of TRIGGERS) await replaceTrigger(db, table, name, `CREATE TRIGGER ${name} ${definition}`);
  await createDeferredTrigger(
    db,
    "ai.agents",
    "agent_default_kept",
    "AFTER INSERT OR DELETE OR UPDATE OF is_default",
    "EXECUTE FUNCTION ai.refuse_person_without_default_agent()",
  );
  await migrateAgentAccess(db);
  await migrateAgentMandates(db);
  await migrateChatColumns(db);
  await migrateAgentJobs(db);
  await migrateAgentMemory(db);
  // Always last. A build holds `ai.conversations` until every older transaction in the database has ended, so a step that needs
  // a lock on that table belongs above this line.
  void buildConcurrentIndexesInBackground(AGENT_CHAT_INDEXES, { db, log: logger("ai:agents"), purpose: "chats of agents" });
};
