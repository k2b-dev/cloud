import type { SQL } from "bun";
import { replaceTrigger, withTableLock } from "../../services/migration-ddl";
import { AGENT_LAST_MANAGER_CONSTRAINT, AGENT_RECIPIENT_CONSTRAINT } from "./contracts";

/** Only a person or a group manages an agent. A service account never does, whatever its entry or its groups say. */
export const managesAgentSql = (entry: string) =>
  `(${entry}.permission = 'admin' AND (${entry}.user_id IS NOT NULL OR ${entry}.group_id IS NOT NULL))`;

/**
 * A trigger that waits for the commit. Postgres cannot replace one, so a later change of it needs another name. Without a
 * change this takes no lock on the table.
 */
export const createDeferredTrigger = async (db: SQL, table: string, name: string, event: string, run: string) => {
  const missing = async (on: SQL) =>
    (await on`SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass(${table}) AND tgname = ${name}`).length === 0;
  if (!(await missing(db))) return;
  await withTableLock(db, table, async (tx) => {
    if (await missing(tx))
      await tx.unsafe(`CREATE CONSTRAINT TRIGGER ${name} ${event} ON ${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW ${run}`).simple();
  });
};

/** Every function has a name that no release had before, and reads with the rights of its owner. See `./agents-migrate`. */
const createFunctions = (db: SQL) => {
  const define = (signature: string, returns: string, declare: string, body: string, everybody = false) => `
    CREATE OR REPLACE FUNCTION ${signature} RETURNS ${returns} AS $$
    ${declare}
    BEGIN
      ${body}
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    ${everybody ? "" : `REVOKE EXECUTE ON FUNCTION ${signature} FROM PUBLIC;`}`;
  /** Every agent and account that goes along. */
  const ending = `agents := ARRAY(SELECT id FROM ai.agents WHERE owner_user_id = person OR id = agent);
            accounts := ARRAY(SELECT account_id FROM ai.agents WHERE id = agent
              UNION SELECT id FROM auth.service_accounts WHERE owned_by_user_id = person);`;
  /** Every chat that goes along, or that loses the one who started it. */
  const chats = `ai.conversations chat WHERE chat.agent_id = ANY(agents) OR chat.private_to = person OR chat.created_by_user_id = person
              OR chat.created_by_service_account_id = ANY(accounts) ORDER BY chat.id FOR UPDATE`;
  return db
    .unsafe(
      [
        define(
          "ai.entry_manages_agent(entry uuid)",
          "boolean",
          "",
          `RETURN EXISTS (SELECT 1 FROM auth.access held WHERE held.id = entry AND ${managesAgentSql("held")});`,
          // The condition of a trigger runs with the rights of whoever writes.
          true,
        ),
        define(
          "ai.note_manager_leaving_agent()",
          "trigger",
          "",
          `IF TG_OP = 'UPDATE' THEN
            IF (NEW.id, NEW.permission, NEW.user_id, NEW.group_id) IS NOT DISTINCT FROM (OLD.id, OLD.permission, OLD.user_id, OLD.group_id) THEN
              RETURN NEW;
            END IF;
          ELSIF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id) AND NOT EXISTS (SELECT 1 FROM auth.groups WHERE id = OLD.group_id) THEN
            -- The person or the group is being removed from Cloud, and that never fails because of an agent.
            RETURN OLD;
          END IF;
          UPDATE ai.agent_access SET short_id = short_id WHERE access_id = OLD.id;
          IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
          RETURN NEW;`,
        ),
        define(
          "ai.refuse_agent_without_manager()",
          "trigger",
          "",
          // Writes the agent instead of only reading it. Of two people who take "Manage" from each other at the same moment
          // the second one then sees the first, at every isolation level.
          `UPDATE ai.agents SET revision = revision WHERE id = OLD.agent_id;
          IF FOUND AND NOT EXISTS (SELECT 1 FROM ai.agent_access grants JOIN auth.access held ON held.id = grants.access_id
            WHERE grants.agent_id = OLD.agent_id AND ${managesAgentSql("held")}) THEN
            RAISE EXCEPTION 'At least one person or group keeps Manage at an agent'
              USING ERRCODE = '23514', CONSTRAINT = '${AGENT_LAST_MANAGER_CONSTRAINT}';
          END IF;
          RETURN NULL;`,
        ),
        define(
          "ai.refuse_agent_access_recipient()",
          "trigger",
          "DECLARE entry uuid;",
          `IF TG_TABLE_SCHEMA = 'auth' THEN entry := NEW.id; ELSE entry := NEW.access_id; END IF;
          IF EXISTS (SELECT 1 FROM ai.agent_access grants JOIN ai.agents agent ON agent.id = grants.agent_id
            JOIN auth.access held ON held.id = grants.access_id
            LEFT JOIN auth.service_accounts account ON account.id = held.service_account_id
            WHERE held.id = entry AND held.user_id IS NULL AND held.group_id IS NULL AND NOT CASE
              WHEN account.id IS NOT NULL THEN held.permission = 'read' AND NOT agent.private_chats AND account.account_access = 'own'
              ELSE held.authenticated_only AND held.permission = 'read' END) THEN
            RAISE EXCEPTION 'At an agent, only people and groups can get Manage. All signed-in people can get Use, and so can a service account with rights of its own at an agent without private chats. An agent is never public.'
              USING ERRCODE = '23514', CONSTRAINT = '${AGENT_RECIPIENT_CONSTRAINT}';
          END IF;
          RETURN NULL;`,
        ),
        define(
          "auth.lock_chats_before_end(person uuid, agent uuid)",
          "void",
          "DECLARE agents uuid[]; accounts uuid[]; person_first boolean := false; waits boolean;",
          `IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'The end of a person or an agent needs a READ COMMITTED transaction' USING ERRCODE = '25000';
          END IF;
          LOOP
            ${ending}
            PERFORM 1 FROM ${chats};
            BEGIN
              -- A new chat holds the agent or the person and then needs the other. So this waits only for the first one.
              waits := true;
              IF person_first THEN
                PERFORM 1 FROM auth.users WHERE id = person FOR UPDATE;
                waits := false;
                PERFORM 1 FROM ai.agents WHERE owner_user_id = person OR id = agent ORDER BY id FOR UPDATE NOWAIT;
              ELSE
                PERFORM 1 FROM ai.agents WHERE owner_user_id = person OR id = agent ORDER BY id FOR UPDATE;
                waits := false;
                PERFORM 1 FROM auth.users WHERE id = person FOR UPDATE NOWAIT;
              END IF;
              -- Nobody can add a chat now. One that came in between is taken only if nobody works in it: whoever does may
              -- be waiting for the rows from above.
              ${ending}
              PERFORM 1 FROM ${chats} NOWAIT;
              RETURN;
            EXCEPTION WHEN lock_not_available THEN
              -- Without NOWAIT it is the lock_timeout of the caller.
              IF waits THEN RAISE; END IF;
              -- Gives the rows of this block back, and the next round waits for the one that was missing.
              person_first := NOT person_first;
            END;
          END LOOP;`,
          // An application that removes a person calls it with its own role, which may know only the schema `auth`.
          true,
        ),
      ].join("\n"),
    )
    .simple();
};

/**
 * Who can stand in the grants of a shared agent, and that nobody takes away its last manager. The database refuses it
 * whoever writes. Both rules hold at the commit, so a transaction that changes several grants can go through any state.
 *
 * - People and groups get "Use" or "Manage", all signed-in people "Use". A service account with rights
 *   of its own gets "Use" at an agent without private chats. An agent is never public.
 * - No change takes an agent from at least one person or group with "Manage" to none. An agent can still lose its last
 *   manager, because a person or a group is removed from Cloud. Then every other change goes on working.
 *
 * So the second rule looks at the change and not only at the state, and at the commit nobody can see any more what a row
 * was. `auth.access` does not know the agent either. Postgres decides at the change itself whether a deferred trigger will
 * run, and hands it the old row. The rule therefore stands at `ai.agent_access` and asks there whether the entry manages
 * the agent at that moment. Before an entry changes or goes, `agent_manager_leaves` writes its rows there, which brings
 * every way to lose a manager to this one place.
 *
 * `auth.lock_chats_before_end()` is the one order in which a message, the deletion of an agent and the removal of a person
 * take their locks: first the chat, then the agent and the person. It waits for a chat, an agent or the person only while
 * it holds none of the others that a new chat or a message can hold, so they never block each other.
 */
export const migrateAgentAccess = async (db: SQL): Promise<void> => {
  await createFunctions(db);
  await createDeferredTrigger(
    db,
    "ai.agent_access",
    "agent_manager_kept",
    "AFTER DELETE OR UPDATE",
    "WHEN (ai.entry_manages_agent(OLD.access_id)) EXECUTE FUNCTION ai.refuse_agent_without_manager()",
  );
  await replaceTrigger(
    db,
    "auth.access",
    "agent_manager_leaves",
    "CREATE TRIGGER agent_manager_leaves BEFORE DELETE OR UPDATE ON auth.access FOR EACH ROW WHEN (((old.permission = 'admin'::auth.permission_level) AND ((old.user_id IS NOT NULL) OR (old.group_id IS NOT NULL)))) EXECUTE FUNCTION ai.note_manager_leaving_agent()",
  );
  await createDeferredTrigger(
    db,
    "ai.agent_access",
    "agent_access_recipient",
    "AFTER INSERT OR UPDATE OF agent_id, access_id",
    "EXECUTE FUNCTION ai.refuse_agent_access_recipient()",
  );
  // An entry gets its place at an agent only after it was created, and that is checked above.
  await createDeferredTrigger(
    db,
    "auth.access",
    "agent_access_recipient",
    "AFTER UPDATE",
    "WHEN (NEW.user_id IS NULL AND NEW.group_id IS NULL) EXECUTE FUNCTION ai.refuse_agent_access_recipient()",
  );
};
