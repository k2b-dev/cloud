import type { SQL } from "bun";
import { replaceTrigger } from "../../services/migration-ddl";
import { AGENT_MANDATE_WORKLOAD_TYPE, AGENT_RESOURCE_TYPE } from "./contracts";

/** This row has the type that belongs to agents. */
const ofType = (mandate: string) => `(${mandate}.owner_app_id = 'core' AND ${mandate}.workload_type = '${AGENT_MANDATE_WORKLOAD_TYPE}')`;
/**
 * The mandate in this row is the one of an agent. Anybody could register this type before it belonged to agents, and such a
 * registration always has a list.
 */
const ofAgent = (mandate: string) => `(${ofType(mandate)} AND ${mandate}.policy IS NULL)`;

/**
 * Every agent has exactly one mandate: its permission to act when nobody is signed in. It comes with the agent and ends with
 * it, whoever writes the agent. For a personal agent the person is its creator, for a shared one the person who made it.
 *
 * - The database writes it with the agent. An agent of somebody who cannot sign in gets a paused one.
 * - Locking, disabling and expiring pause it, as every mandate for an account with all rights of its person
 *   (`owner-mandate-rules.ts` in Core). Only `resumeAgentMandates` brings it back.
 * - A deleted personal agent leaves a revoked one at its disabled account. The one of a shared agent goes with its account.
 *
 * Nobody else writes it: `mandates.*` refuse this type, and this database refuses whoever does not know it, such as an
 * application with an older `@k2b/cloud` or with a role of its own. What the database does itself runs inside another
 * trigger. The two writers outside of one say so with `cloud.agent_mandates`, and only for their own transaction.
 *
 * A registration of this type from before stays nobody's permission: nobody confirms it or lets it go on. Everything that ends
 * it goes through, because one refused row would stop the cleanup of all the others.
 *
 * The account of an agent has no other mandate. One with a list would go around the rules of the agent.
 *
 * The mandate is the last lock: first the chats, then the person or the agent, then the account, then the mandate. A call that
 * is being signed holds only the mandate and reads everything else without a lock. So it waits for nobody who waits for it.
 */
const createFunctions = (db: SQL) =>
  db
    .unsafe(`
    CREATE OR REPLACE FUNCTION ai.give_agent_mandates(missing uuid[]) RETURNS void AS $$
    BEGIN
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        -- An older view of the data does not show that the person was locked meanwhile.
        RAISE EXCEPTION 'Adding an agent needs a READ COMMITTED transaction' USING ERRCODE = '25000';
      END IF;
      -- Whoever locks one of them waits, then finds the mandate and pauses it. Also the people who made a shared agent: the
      -- mandate names them.
      PERFORM 1 FROM auth.users person WHERE person.id IN (
        SELECT COALESCE(agent.owner_user_id, account.created_by) FROM ai.agents agent JOIN auth.service_accounts account ON account.id = agent.account_id
        WHERE agent.id = ANY(missing)
      ) ORDER BY person.id FOR SHARE OF person;
      PERFORM 1 FROM auth.service_accounts account WHERE account.id IN (SELECT account_id FROM ai.agents WHERE id = ANY(missing))
        ORDER BY account.id FOR SHARE OF account;
      PERFORM set_config('cloud.agent_mandates', 'written', true);
      INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, state, created_by_user_id)
      SELECT 'service_account', agent.account_id, 'core', '${AGENT_MANDATE_WORKLOAD_TYPE}', agent.short_id, NULL,
        -- The same time as in the trigger that checks an active one. Otherwise one person who expires in between stops all.
        CASE WHEN agent.owner_user_id IS NULL OR (account.status = 'active' AND person.status = 'active'
          AND (person.account_expires IS NULL OR person.account_expires > now())) THEN 'active' ELSE 'paused' END,
        COALESCE(agent.owner_user_id, account.created_by)
      FROM ai.agents agent JOIN auth.service_accounts account ON account.id = agent.account_id
      LEFT JOIN auth.users person ON person.id = agent.owner_user_id
      WHERE agent.id = ANY(missing) ORDER BY agent.id
      -- Another replica of Core writes the same ones at this moment.
      ON CONFLICT DO NOTHING;
      PERFORM set_config('cloud.agent_mandates', '', true);
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.give_agent_mandates(uuid[]) FROM PUBLIC;

    CREATE OR REPLACE FUNCTION ai.give_new_agents_mandates() RETURNS trigger AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM added) THEN
        PERFORM ai.give_agent_mandates(ARRAY(SELECT id FROM added));
      END IF;
      RETURN NULL;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.give_new_agents_mandates() FROM PUBLIC;

    -- Runs with the rights of whoever writes, because it asks for them. In a session that has never used the setting it is
    -- NULL, and a condition with NULL would refuse nobody.
    CREATE OR REPLACE FUNCTION ai.refuse_agent_mandate_change() RETURNS trigger AS $$
    BEGIN
      IF ((TG_OP <> 'INSERT' AND ${ofAgent("OLD")}) OR (TG_OP = 'INSERT' AND ${ofType("NEW")})
          -- A registration from before: refused is only what would make it work.
          OR (TG_OP = 'UPDATE' AND ${ofType("NEW")} AND (NOT ${ofType("OLD")} OR NEW.policy IS NULL
            OR (NEW.state = 'active' AND OLD.state <> 'active') OR (NEW.confirmed_at IS NOT NULL AND OLD.confirmed_at IS NULL)
            OR (NEW.subject_user_id, NEW.subject_service_account_id, NEW.workload_id)
              IS DISTINCT FROM (OLD.subject_user_id, OLD.subject_service_account_id, OLD.workload_id))))
        AND NOT (pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER')
          AND (pg_trigger_depth() > 1 OR current_setting('cloud.agent_mandates', true) IS NOT DISTINCT FROM 'written')) THEN
        RAISE EXCEPTION 'The mandate of an agent comes and ends with the agent, so nobody writes it' USING ERRCODE = '23514';
      END IF;
      IF TG_OP = 'DELETE' THEN
        RETURN OLD;
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.refuse_agent_mandate_change() FROM PUBLIC;

    CREATE OR REPLACE FUNCTION ai.refuse_second_agent_mandate() RETURNS trigger AS $$
    BEGIN
      IF NOT ${ofAgent("NEW")} AND EXISTS (
        SELECT 1 FROM auth.service_accounts WHERE id = NEW.subject_service_account_id AND managed_for_type = '${AGENT_RESOURCE_TYPE}'
      ) THEN
        RAISE EXCEPTION 'The account of an agent has only the mandate of this agent' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.refuse_second_agent_mandate() FROM PUBLIC`)
    .simple();

/** What the account of an agent has besides the mandate of this agent, as the source of a query. */
const otherMandates = `auth.mandates mandate JOIN auth.service_accounts account ON account.id = mandate.subject_service_account_id
  WHERE account.managed_for_type = '${AGENT_RESOURCE_TYPE}' AND mandate.state <> 'revoked' AND NOT ${ofAgent("mandate")}`;

/** Needs the agents and, in the constraint of `auth.mandates`, a mandate without a list for them. */
export const migrateAgentMandates = async (db: SQL): Promise<void> => {
  await createFunctions(db);
  // Before the change: when a person or an account takes a mandate along, PostgreSQL runs a trigger after the change as if
  // somebody had written the mandate directly.
  await replaceTrigger(
    db,
    "auth.mandates",
    "agent_mandate_kept",
    "CREATE TRIGGER agent_mandate_kept BEFORE INSERT OR DELETE OR UPDATE ON auth.mandates FOR EACH ROW EXECUTE FUNCTION ai.refuse_agent_mandate_change()",
  );
  await replaceTrigger(
    db,
    "auth.mandates",
    "agent_mandate_only",
    "CREATE TRIGGER agent_mandate_only AFTER INSERT OR UPDATE OF subject_service_account_id, owner_app_id, workload_type ON auth.mandates FOR EACH ROW EXECUTE FUNCTION ai.refuse_second_agent_mandate()",
  );
  // Once for all agents of a statement, after the triggers that check each of them.
  await replaceTrigger(
    db,
    "ai.agents",
    "agent_mandate",
    "CREATE TRIGGER agent_mandate AFTER INSERT ON ai.agents REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION ai.give_new_agents_mandates()",
  );
  // The agents from before, in one step: each gets the mandate that it misses, and every other one of its account ends. No
  // release lets an account of an agent have another one, only a database between two releases has it. A second start finds
  // nothing to do. A new database may not have the audit log yet, and then nothing ends either.
  await db
    .unsafe(`DO $$
    DECLARE missing uuid[];
    BEGIN
      SELECT array_agg(agent.id) INTO missing FROM ai.agents agent WHERE NOT EXISTS (
        SELECT 1 FROM auth.mandates mandate WHERE ${ofAgent("mandate")} AND mandate.workload_id = agent.short_id
          AND mandate.state IN ('active', 'paused') AND mandate.confirmed_at IS NOT NULL);
      IF missing IS NOT NULL THEN
        PERFORM ai.give_agent_mandates(missing);
      END IF;
      IF EXISTS (SELECT 1 FROM ${otherMandates}) THEN
        WITH ended AS (
          UPDATE auth.mandates SET state = 'revoked', revision = revision + 1, updated_at = now(), revoked_at = now(),
            revoke_reason = 'The account of an agent has only the mandate of this agent'
          -- Another Core that starts at this moment may have ended it already.
          WHERE state <> 'revoked' AND id IN (SELECT mandate.id FROM ${otherMandates})
          RETURNING id, subject_service_account_id, owner_app_id, workload_type, workload_id, revoke_reason
        )
        INSERT INTO audit.events (action, outcome, target_type, target_id, reason, metadata)
        SELECT 'mandate.revoke', 'allowed', 'mandate', ended.id::text, ended.revoke_reason, jsonb_build_object('automatic', true,
          'serviceAccountId', ended.subject_service_account_id, 'ownerAppId', ended.owner_app_id, 'workloadType', ended.workload_type,
          'workloadId', ended.workload_id)
        FROM ended;
      END IF;
    END $$`)
    .simple();
};
