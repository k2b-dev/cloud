import type { SQL } from "bun";
import { replaceTrigger } from "../../services/migration-ddl";

/** The key of a shared agent on Core's live topic. Everybody who may use the agent follows it. */
export const AGENT_LIVE_KEY = "ai.agent:";

/** Every function has a name that no release had before, and reads with the rights of its owner. See `./agents-migrate`. */
const createFunctions = (db: SQL) => {
  const define = (signature: string, returns: string, declare: string, body: string) => `
    CREATE OR REPLACE FUNCTION ai.${signature} RETURNS ${returns} AS $$
    ${declare}
    BEGIN
      ${body}
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.${signature} FROM PUBLIC;`;
  return db
    .unsafe(
      [
        define(
          "enqueue_agent_access_changed(agent uuid)",
          "void",
          "",
          `PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', '${AGENT_LIVE_KEY}' || agent::text,
            jsonb_build_object('v', 1, 'k', '${AGENT_LIVE_KEY}' || agent::text, 'a', true), 'ai.agent.access:' || agent::text);`,
        ),
        define(
          "live_agent_grant_changed()",
          "trigger",
          "DECLARE agent uuid;",
          `IF TG_TABLE_NAME = 'agent_access' THEN
            IF TG_OP <> 'INSERT' THEN PERFORM ai.enqueue_agent_access_changed(OLD.agent_id); END IF;
            IF TG_OP <> 'DELETE' THEN PERFORM ai.enqueue_agent_access_changed(NEW.agent_id); END IF;
          ELSE
            FOR agent IN SELECT agent_id FROM ai.agent_access WHERE access_id = NEW.id LOOP
              PERFORM ai.enqueue_agent_access_changed(agent);
            END LOOP;
          END IF;
          RETURN NULL;`,
        ),
        define(
          "live_agent_group_changed()",
          "trigger",
          "DECLARE touched uuid[]; agent uuid;",
          // A member of a group also has what the groups above it have.
          `IF TG_TABLE_NAME = 'group_groups_v2' THEN touched := ARRAY(SELECT DISTINCT parent_group_id FROM changed);
          ELSE touched := ARRAY(SELECT DISTINCT group_id FROM changed);
          END IF;
          IF cardinality(touched) = 0 THEN RETURN NULL; END IF;
          FOR agent IN
            WITH RECURSIVE above(id) AS (
              SELECT unnest(touched)
              UNION SELECT up.parent_group_id FROM auth.group_groups_v2 up JOIN above ON above.id = up.child_group_id
            )
            SELECT DISTINCT grants.agent_id FROM ai.agent_access grants JOIN auth.access held ON held.id = grants.access_id
            WHERE held.group_id IN (SELECT id FROM above)
          LOOP
            PERFORM ai.enqueue_agent_access_changed(agent);
          END LOOP;
          RETURN NULL;`,
        ),
      ].join("\n"),
    )
    .simple();
};

/** The tables that decide who is in a group. Cloud only adds and removes their rows. */
const MEMBERS = ["auth.user_groups_v2", "auth.group_groups_v2", "auth.service_account_groups"];

/**
 * Tells every open window that somebody can have got or lost a shared agent: an access update of `ai.agent:<agent>`. The
 * `user` channel in `../live` then reads again which agents its person may use.
 *
 * It comes with every change of a grant, also when the grant goes with its person, its group or the agent, and with every
 * change of the members of a group that has a grant, also through a group inside it. The sync with FreeIPA writes all members
 * again, so it tells of each agent that such a group may use, once for each sync.
 *
 * Nothing tells of a grant to the service account of a person that rests because the person lost the same right. The live
 * connection finds this within a minute.
 */
export const migrateAgentLive = async (db: SQL): Promise<void> => {
  await createFunctions(db);
  await replaceTrigger(
    db,
    "ai.agent_access",
    "ai_live_agent_access_changed",
    "CREATE TRIGGER ai_live_agent_access_changed AFTER INSERT OR DELETE OR UPDATE OF agent_id, access_id ON ai.agent_access FOR EACH ROW EXECUTE FUNCTION ai.live_agent_grant_changed()",
  );
  await replaceTrigger(
    db,
    "auth.access",
    "ai_live_agent_entry_changed",
    "CREATE TRIGGER ai_live_agent_entry_changed AFTER UPDATE ON auth.access FOR EACH ROW WHEN ((old.* IS DISTINCT FROM new.*)) EXECUTE FUNCTION ai.live_agent_grant_changed()",
  );
  for (const table of MEMBERS) {
    for (const [event, rows] of [
      ["insert", "NEW"],
      ["delete", "OLD"],
    ] as const) {
      const name = `ai_live_agent_members_${event}`;
      await replaceTrigger(
        db,
        table,
        name,
        `CREATE TRIGGER ${name} AFTER ${event.toUpperCase()} ON ${table} REFERENCING ${rows} TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION ai.live_agent_group_changed()`,
      );
    }
  }
};
