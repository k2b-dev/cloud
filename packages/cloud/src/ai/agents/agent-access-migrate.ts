import type { SQL } from "bun";
import { replaceTrigger, withTableLock } from "../../services/migration-ddl";
import { LOCK_WAIT_MS } from "../../services/resource-end";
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

/** One key for every end of a person or an agent. */
const ENDS = "hashtextextended('ai.agents.end', 0)";
/** So many chats at once end in a fraction of a second. */
const CHATS_PER_STEP = 200;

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
  const managers = `auth.access held JOIN ai.agent_access grants ON held.id = grants.access_id
              WHERE grants.agent_id = OLD.agent_id AND ${managesAgentSql("held")}`;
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
            -- The person or the group is being removed from Cloud, and this rule never refuses that.
            RETURN OLD;
          END IF;
          IF EXISTS (SELECT 1 FROM ai.agent_access WHERE access_id = OLD.id) THEN
            -- After SET CONSTRAINTS ... IMMEDIATE the rule would run before this entry changes, and never again.
            SET CONSTRAINTS ai.agent_manager_kept DEFERRED;
            UPDATE ai.agent_access SET short_id = short_id WHERE access_id = OLD.id;
          END IF;
          IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
          RETURN NEW;`,
        ),
        define(
          "ai.note_manager_coming_to_agent()",
          "trigger",
          "",
          // The entry is still the old one here, so this write alone asks for no rule.
          `UPDATE ai.agent_access SET short_id = short_id WHERE access_id = OLD.id;
          RETURN NEW;`,
        ),
        define(
          "ai.lock_entry_of_moving_place()",
          "trigger",
          "",
          `PERFORM 1 FROM auth.access WHERE id = NEW.access_id FOR NO KEY UPDATE NOWAIT;
          RETURN NEW;
        EXCEPTION WHEN lock_not_available THEN
          RAISE EXCEPTION 'Somebody else changes this entry of the agent. Try again' USING ERRCODE = '40001';`,
        ),
        define(
          "ai.refuse_agent_without_manager()",
          "trigger",
          "",
          // Writes the agent instead of only reading it. Of two people who take "Manage" from each other at the same moment
          // the second one then sees the first, at every isolation level.
          `UPDATE ai.agents SET revision = revision WHERE id = OLD.agent_id;
          IF NOT FOUND THEN RETURN NULL; END IF;
          IF current_setting('transaction_isolation') <> 'read committed' THEN
            -- An older view still shows a place that somebody has deleted, and a new manager can stand under the id of its entry.
            -- This lock fails then. It passes over what others hold and never waits: whoever takes a manager away meets this
            -- transaction at the agent, and the removal of a person must not wait for one that waits for it.
            PERFORM 1 FROM ${managers} LIMIT 1 FOR KEY SHARE SKIP LOCKED;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM ${managers}) THEN
            RAISE EXCEPTION 'At least one person or group keeps Manage at an agent'
              USING ERRCODE = '23514', CONSTRAINT = '${AGENT_LAST_MANAGER_CONSTRAINT}';
          END IF;
          RETURN NULL;`,
        ),
        define(
          "ai.refuse_agent_access_recipient()",
          "trigger",
          "DECLARE entries uuid[]; entry uuid;",
          `IF TG_TABLE_NAME = 'agent_access' THEN entries := ARRAY[NEW.access_id];
          ELSIF TG_TABLE_NAME = 'access' THEN entries := ARRAY[NEW.id];
          ELSE entries := ARRAY(SELECT id FROM auth.access WHERE service_account_id = NEW.id);
          END IF;
          FOREACH entry IN ARRAY entries LOOP
            -- Almost every grant in Cloud stands at no agent and ends here.
            CONTINUE WHEN NOT EXISTS (SELECT 1 FROM ai.agent_access WHERE access_id = entry);
            -- Of an entry and a change of its account at the same moment the second one then sees the first.
            PERFORM 1 FROM auth.service_accounts WHERE id = (SELECT service_account_id FROM auth.access WHERE id = entry) FOR SHARE;
            IF EXISTS (SELECT 1 FROM ai.agent_access grants JOIN ai.agents agent ON agent.id = grants.agent_id
              JOIN auth.access held ON held.id = grants.access_id
              LEFT JOIN auth.service_accounts account ON account.id = held.service_account_id
              WHERE grants.access_id = entry AND held.user_id IS NULL AND held.group_id IS NULL AND NOT CASE
                WHEN account.id IS NOT NULL THEN held.permission = 'read' AND NOT agent.private_chats AND account.account_access = 'own'
                ELSE held.authenticated_only AND held.permission = 'read' END) THEN
              RAISE EXCEPTION 'At an agent, only people and groups can get Manage. All signed-in people can get Use, and so can a service account with rights of its own at an agent without private chats. An agent is never public.'
                USING ERRCODE = '23514', CONSTRAINT = '${AGENT_RECIPIENT_CONSTRAINT}';
            END IF;
          END LOOP;
          RETURN NULL;`,
        ),
        define(
          "auth.lock_chats_before_end(person uuid, agent uuid)",
          "void",
          "DECLARE agents uuid[]; accounts uuid[]; person_first boolean := false; waits boolean; started timestamptz := clock_timestamp();",
          `IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'The end of a person or an agent needs a READ COMMITTED transaction' USING ERRCODE = '25000';
          END IF;
          -- Two ends delete the same rows in different orders: a person takes part in a chat of the agent. So an agent never
          -- ends at the same moment as a person or another agent. The removal of a person waits its turn. The end of an agent
          -- gives up instead, because a removal may have come this far for one person and go on with another one.
          IF agent IS NULL THEN
            PERFORM pg_advisory_xact_lock_shared(${ENDS});
          ELSE
            WHILE NOT pg_try_advisory_xact_lock(${ENDS}) LOOP
              IF clock_timestamp() > started + interval '${LOCK_WAIT_MS} milliseconds' THEN
                RAISE EXCEPTION 'A person or another agent is being removed' USING ERRCODE = '55P03';
              END IF;
              PERFORM pg_sleep(0.02);
            END LOOP;
          END IF;
          LOOP
            -- What this block locked is free again when it fails, the chats too. So an end holds nothing between two rounds.
            BEGIN
              waits := true;
              ${ending}
              PERFORM 1 FROM ${chats};
              -- A new chat holds the agent or the person and then needs the other. So this waits only for the first one.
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
              -- The next round waits for the one that was missing.
              person_first := NOT person_first;
            END;
          END LOOP;`,
          // An application that removes a person calls it with its own role, which may know only the schema `auth`.
          true,
        ),
        define(
          "ai.delete_chats_of_ending_agent(agent uuid)",
          "void",
          `DECLARE key bigint := ${ENDS}; deleted integer;`,
          // After `auth.lock_chats_before_end()`, which took the turn that a removal may be waiting for.
          `LOOP
            DELETE FROM ai.conversations WHERE id IN (SELECT id FROM ai.conversations WHERE agent_id = agent LIMIT ${CHATS_PER_STEP});
            GET DIAGNOSTICS deleted = ROW_COUNT;
            EXIT WHEN deleted < ${CHATS_PER_STEP};
            IF EXISTS (SELECT 1 FROM pg_locks waiting WHERE waiting.locktype = 'advisory' AND NOT waiting.granted AND waiting.objsubid = 1
              AND waiting.database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND waiting.classid::bigint = (key >> 32) & 4294967295 AND waiting.objid::bigint = key & 4294967295) THEN
              RAISE EXCEPTION 'A person is being removed' USING ERRCODE = '55P03';
            END IF;
          END LOOP;`,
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
 * Both also hold in a transaction that lets such rules run at once (`SET CONSTRAINTS ... IMMEDIATE`), and in one statement
 * that takes a row away and puts another one under its id. See `./agents-migrate`.
 *
 * So the second rule looks at the change and not only at the state, and at the commit nobody can see any more what a row
 * was. `auth.access` does not know the agent either. Postgres decides at the change itself whether a deferred trigger will
 * run, and hands it the old row. The rule therefore stands at `ai.agent_access` and asks there whether the entry manages
 * the agent at that moment. Before an entry changes or goes, `agent_manager_leaves` writes its rows there, which brings
 * every way to lose a manager to this one place. It lets the rule wait for the commit, because the entry is still the old
 * one then.
 *
 * Somebody else can take a place away while its entry becomes a manager. So `agent_manager_comes` writes the places of such
 * an entry too. The two transactions then meet at the place: the second one waits and sees the first, or fails because its
 * view is older. An entry that gets another id counts as well, because one statement can put a manager under the old id.
 *
 * The removal of a person or a group takes the entry first and then its place, and so does every function of Cloud. Whoever
 * moves a place, or points it to another entry, holds the place and then needs that entry. So `agent_place_moves` does not
 * wait for the entry. Otherwise the two could block each other, and Postgres could end the removal. This is still possible for
 * SQL written by hand: it deletes a place, or points it to another entry, and then changes the entry that stood there.
 *
 * The rule itself decides on what is there now. In a transaction with an older view it therefore locks the place that it
 * relies on, which fails when somebody has deleted that place.
 *
 * `auth.lock_chats_before_end()` is the one order in which a message, the deletion of an agent and the removal of a person
 * take their locks: first the chat, then the agent and the person. It waits for a chat, an agent or the person only while
 * it holds none of the others that a new chat or a message can hold, so they never block each other. Then come the tables of
 * groups. A removal can hold them already for the person before, so whoever holds an agent or its chats never waits in the
 * queue for these tables (`holdsRows` in `lockAccessMutationAuthority()`).
 *
 * An agent can have many chats. So its end deletes them with `ai.delete_chats_of_ending_agent()`, which gives up as soon as
 * the removal of a person waits.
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
  await replaceTrigger(
    db,
    "auth.access",
    "agent_manager_comes",
    "CREATE TRIGGER agent_manager_comes BEFORE UPDATE ON auth.access FOR EACH ROW WHEN (((NOT ((old.permission = 'admin'::auth.permission_level) AND ((old.user_id IS NOT NULL) OR (old.group_id IS NOT NULL)))) AND (((new.permission = 'admin'::auth.permission_level) AND ((new.user_id IS NOT NULL) OR (new.group_id IS NOT NULL))) OR (old.id IS DISTINCT FROM new.id)))) EXECUTE FUNCTION ai.note_manager_coming_to_agent()",
  );
  await replaceTrigger(
    db,
    "ai.agent_access",
    "agent_place_moves",
    "CREATE TRIGGER agent_place_moves BEFORE UPDATE OF agent_id, access_id ON ai.agent_access FOR EACH ROW EXECUTE FUNCTION ai.lock_entry_of_moving_place()",
  );
  await createDeferredTrigger(
    db,
    "ai.agent_access",
    "agent_access_recipient",
    "AFTER INSERT OR UPDATE OF agent_id, access_id",
    "EXECUTE FUNCTION ai.refuse_agent_access_recipient()",
  );
  // A new entry has no place at an agent yet, except when it takes the id of one that has.
  await createDeferredTrigger(
    db,
    "auth.access",
    "agent_access_recipient",
    "AFTER INSERT OR UPDATE",
    "WHEN (NEW.user_id IS NULL AND NEW.group_id IS NULL) EXECUTE FUNCTION ai.refuse_agent_access_recipient()",
  );
  await createDeferredTrigger(
    db,
    "auth.service_accounts",
    "agent_access_recipient",
    "AFTER UPDATE",
    "WHEN (NEW.account_access = 'owner' AND OLD.account_access IS DISTINCT FROM 'owner') EXECUTE FUNCTION ai.refuse_agent_access_recipient()",
  );
};
