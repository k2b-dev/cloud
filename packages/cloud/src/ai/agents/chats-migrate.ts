import type { SQL } from "bun";
import { addColumns, createIndexes, type MigrationIndex, replaceTrigger, withTableLock } from "../../services/migration-ddl";
import { migrateChatReferenceIndexes } from "./chat-reference-indexes";
import { AGENT_LIVE_KEY } from "./live-migrate";

/**
 * Whether this installation still has chats from before agents: then a chat names the person who started it. A new database
 * never has this column, and the changeover to agents drops it in Core.
 */
export const hasChatsFromBefore = async (db: SQL): Promise<boolean> =>
  (
    await db`SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = to_regclass('ai.conversations')
      AND attname = 'created_by_user_id' AND NOT attisdropped`
  ).length > 0;

/** Every function has a name that no release had before, and reads with the rights of its owner. See `./agents-migrate`. */
const createFunctions = (db: SQL) => {
  const define = (signature: string, returns: string, declare: string, body: string) => `
    CREATE OR REPLACE FUNCTION ai.${signature} RETURNS ${returns} AS $$
    ${declare}
    BEGIN
      ${body}
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION ai.${signature} FROM PUBLIC;`;
  const refuse = (message: string) => `RAISE EXCEPTION '${message}' USING ERRCODE = '23514';`;
  return db
    .unsafe(
      [
        define(
          "refuse_chat_agent_change()",
          "trigger",
          "",
          // It does not look for jobs. Two transactions at the same moment might not see each other's rows.
          // The id counts too: one statement can move the chat away and put one of another agent under its id, and no foreign
          // key refuses that.
          `IF OLD.agent_id IS NOT NULL
            AND (NEW.id, NEW.agent_id, NEW.private_to, NEW.is_main) IS DISTINCT FROM (OLD.id, OLD.agent_id, OLD.private_to, OLD.is_main) THEN
            ${refuse("A chat keeps its id, its agent and its person, and stays a main chat or a thread")}
          END IF;
          RETURN NULL;`,
        ),
        define(
          "refuse_chat_unlike_agent()",
          "trigger",
          "DECLARE private boolean;",
          // A plain read is enough, because the kind of an agent never changes.
          `SELECT private_chats INTO private FROM ai.agents WHERE id = NEW.agent_id;
          IF private IS DISTINCT FROM (NEW.private_to IS NOT NULL) THEN
            ${refuse("A chat belongs to one person alone exactly when its agent has private chats")}
          ELSIF private AND NOT NEW.is_main THEN
            ${refuse("An agent with private chats has one chat for each person and no threads")}
          END IF;
          RETURN NULL;`,
        ),
        // Everybody who may use a chat hears of its changes: one person, or all who may use its shared agent. A private chat is
        // never told under the key of its agent. A chat without an agent exists only until the changeover and tells nobody, and
        // so does one that goes with its agent, because losing the agent already reloads every window.
        define(
          "enqueue_live_for_chat(agent uuid, private_to uuid, chat text, domains text[])",
          "void",
          "DECLARE person uuid := private_to;",
          `IF person IS NULL THEN
            SELECT owner_user_id INTO person FROM ai.agents WHERE id = agent;
            IF NOT FOUND THEN RETURN; END IF;
          END IF;
          IF person IS NOT NULL THEN
            PERFORM ai.enqueue_live_for_user(gen_random_uuid(), person, chat, NULL, domains);
          ELSE
            PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', '${AGENT_LIVE_KEY}' || agent::text,
              ai.live_invalidation('${AGENT_LIVE_KEY}' || agent::text, gen_random_uuid(), chat, domains));
          END IF;`,
        ),
        // Every part of a chat tells of its change through these two.
        define(
          "enqueue_live_for_conversation(p_conversation_id uuid, p_domains text[])",
          "void",
          "DECLARE target record;",
          `SELECT agent_id, private_to, short_id INTO target FROM ai.conversations WHERE id = p_conversation_id;
          IF FOUND THEN PERFORM ai.enqueue_live_for_chat(target.agent_id, target.private_to, target.short_id, p_domains); END IF;`,
        ),
        define(
          "live_conversation_row_changed()",
          "trigger",
          "DECLARE chat record;",
          `IF TG_OP = 'DELETE' THEN chat := OLD; ELSE chat := NEW; END IF;
          PERFORM ai.enqueue_live_for_chat(chat.agent_id, chat.private_to, chat.short_id, ARRAY['conversation-list', 'conversation-detail']);
          -- No output and no message sends this: only a change that can end a stream that Cloud has let in.
          IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.archived_at IS DISTINCT FROM NEW.archived_at) THEN
            PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', 'ai.conversation:' || chat.id::text,
              jsonb_build_object('v', 1, 'k', 'ai.conversation:' || chat.id::text, 'a', true), 'ai.conversation.access:' || chat.id::text);
          END IF;
          RETURN NULL;`,
        ),
      ].join("\n"),
    )
    .simple();
};

const TRIGGERS: [name: string, definition: string][] = [
  [
    "chat_agent_kept",
    "AFTER UPDATE OF id, agent_id, private_to, is_main ON ai.conversations FOR EACH ROW EXECUTE FUNCTION ai.refuse_chat_agent_change()",
  ],
  [
    "chat_fits_agent",
    "AFTER INSERT OR UPDATE OF agent_id ON ai.conversations FOR EACH ROW WHEN ((new.agent_id IS NOT NULL)) EXECUTE FUNCTION ai.refuse_chat_unlike_agent()",
  ],
  [
    "ai_live_conversations_changed",
    "AFTER INSERT OR DELETE OR UPDATE ON ai.conversations FOR EACH ROW EXECUTE FUNCTION ai.live_conversation_row_changed()",
  ],
];

/**
 * To whom a chat belongs: its agent, and in a private chat its one person. It ends with either of them. `./chat-access` says
 * who may use it.
 *
 * - `is_main` marks the main chat of an agent. Every other chat of it is a thread.
 * - A chat has a person of its own exactly when its agent has private chats. Each of these is the main chat of its person.
 * - A chat that has an agent keeps it, its person, its mark and its id.
 * - A request that creates a chat leaves a row in `ai.conversation_creations`, also after the chat was deleted. So the same
 *   request never creates a second one.
 *
 * `switchOnChatRules()` adds the rest.
 */
export const migrateChats = async (db: SQL): Promise<void> => {
  await addColumns(db, "ai.conversations", {
    agent_id: "UUID REFERENCES ai.agents(id) ON DELETE CASCADE",
    private_to: "UUID REFERENCES auth.users(id) ON DELETE CASCADE",
    is_main: "BOOLEAN NOT NULL DEFAULT false",
  });
  await addColumns(db, "ai.conversation_creations", { agent_id: "UUID REFERENCES ai.agents(id) ON DELETE CASCADE" });
  // Both serve the deletion of a chat or an agent.
  await createIndexes(db, "ai.conversation_creations", [
    { name: "idx_ai_conversation_creations_chat", definition: "(conversation_id) WHERE conversation_id IS NOT NULL" },
    { name: "idx_ai_conversation_creations_agent", definition: "(agent_id)" },
  ]);
  await createFunctions(db);
  for (const [name, definition] of TRIGGERS) await replaceTrigger(db, "ai.conversations", name, `CREATE TRIGGER ${name} ${definition}`);
  await migrateChatReferenceIndexes(db);
};

/** An index whose definition changes gets a new name, because only the name decides whether it is missing. */
const INDEXES: readonly MigrationIndex[] = [
  // One main chat for an agent, and with private chats one for each person.
  { name: "uniq_ai_conversations_main", definition: "(agent_id, private_to) NULLS NOT DISTINCT WHERE is_main", unique: true },
  {
    name: "uniq_ai_conversations_place",
    definition: "(agent_id, private_to, place_type, place_id) NULLS NOT DISTINCT WHERE archived_at IS NULL AND place_type IS NOT NULL",
    unique: true,
  },
  // The list beside a chat, in its order: the chats that are not archived, pinned first, then the most recently used.
  {
    name: "idx_ai_conversations_agent_sidebar",
    definition: "(agent_id, pinned_at DESC NULLS LAST, last_used_at DESC, id) WHERE archived_at IS NULL",
  },
  // All chats of an agent and of a person, also the archived ones. They also serve the deletion of both.
  { name: "idx_ai_conversations_agent_used", definition: "(agent_id, last_used_at DESC, id)" },
  { name: "idx_ai_conversations_private_to_used", definition: "(private_to, last_used_at DESC, id) WHERE private_to IS NOT NULL" },
  { name: "idx_ai_conversations_project", definition: "(project_id) WHERE project_id IS NOT NULL" },
];

/**
 * Switches on what holds for every chat as soon as none is left from before agents: each one has its agent, an agent or a
 * person at an agent with private chats has at most one main chat, and a main chat is never archived. A request counts for its
 * person and its agent.
 *
 * A new database gets this when Core starts for the first time. An older one gets it in the one transaction of the
 * changeover, which first gives every chat and every row of `ai.conversation_creations` its agent. Without that it fails.
 * The changeover holds the chats alone, so the indexes are built at once and not beside live writes: a build in the
 * background and the changeover would wait for each other.
 */
export const switchOnChatRules = async (db: SQL): Promise<void> => {
  const isOn = async (on: SQL) =>
    (
      await on`SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'ai.conversations'::regclass
        AND attname = 'agent_id' AND attnotnull AND NOT attisdropped`
    ).length > 0;
  if (!(await isOn(db))) {
    await withTableLock(db, ["ai.conversations", "ai.conversation_creations"], async (tx) => {
      if (await isOn(tx)) return;
      await tx`DO $$ DECLARE former text; BEGIN
        ALTER TABLE ai.conversations ALTER COLUMN agent_id SET NOT NULL,
          ADD CONSTRAINT ai_conversations_main_check CHECK (NOT is_main OR archived_at IS NULL);
        SELECT conname INTO former FROM pg_constraint WHERE conrelid = 'ai.conversation_creations'::regclass AND contype = 'p';
        IF former IS NOT NULL THEN
          EXECUTE format('ALTER TABLE ai.conversation_creations DROP CONSTRAINT %I', former);
        END IF;
        -- A release had it for service accounts. Its index and its check go with it.
        IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'ai.conversation_creations'::regclass
          AND attname = 'owner_service_account_id' AND NOT attisdropped) THEN
          ALTER TABLE ai.conversation_creations DROP COLUMN owner_service_account_id;
        END IF;
        DROP INDEX IF EXISTS ai.idx_ai_conversation_creations_user;
        ALTER TABLE ai.conversation_creations ALTER COLUMN owner_user_id SET NOT NULL, ALTER COLUMN agent_id SET NOT NULL,
          ADD CONSTRAINT ai_conversation_creations_key PRIMARY KEY (owner_user_id, request_id, agent_id);
      END $$`.simple();
    });
  }
  await createIndexes(db, "ai.conversations", INDEXES);
};
