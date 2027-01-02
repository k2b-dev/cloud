import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * The name of an account at an object that has no key or several. It replaces a name with the title of the object, and it
 * needs no translation: German texts say "API Key" as well.
 */
const NEUTRAL_NAME = "API key";
/** Stands at every entry in the audit log that the changeover writes. */
const REASON = "Changeover to one account for each API key";

/**
 * What the changeover needs beside the older columns.
 *
 * - `status = 'waiting'`: the account belongs to an object, and its app has not taken it over yet. Every place that asks
 *   for `active` refuses it.
 * - `awaits_app` stays apart from the status, so that an account that an administrator disabled does not become active
 *   when it is enabled again: it waits then. The database refuses `active` as long as the app has not taken it over.
 * - `auth.service_account_changeover` says that the conversion ran, and when.
 * - `auth.changeover_disabled_accounts` names the accounts that it disabled, so that an administrator finds them.
 */
export const migrateSchema = async (db: SQL = sql): Promise<void> => {
  const [column] = await db`SELECT 1 FROM pg_attribute
    WHERE attrelid = 'auth.service_accounts'::regclass AND attname = 'awaits_app' AND NOT attisdropped`;
  if (!column)
    await withTableLock(db, "auth.service_accounts", async (tx) => {
      // Two starts at the same time: the second one waits here and then finds the column.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.service_accounts.changeover', 0))`;
      const [added] = await tx`SELECT 1 FROM pg_attribute
        WHERE attrelid = 'auth.service_accounts'::regclass AND attname = 'awaits_app' AND NOT attisdropped`;
      if (added) return;
      await tx`ALTER TABLE auth.service_accounts
        ADD COLUMN awaits_app BOOLEAN NOT NULL DEFAULT false,
        DROP CONSTRAINT service_accounts_status_check,
        ADD CONSTRAINT service_accounts_status_check CHECK (
          CASE WHEN awaits_app THEN status IN ('waiting', 'disabled') ELSE status IN ('active', 'disabled') END
        )`.simple();
      await tx`COMMENT ON COLUMN auth.service_accounts.awaits_app IS
        'The account belongs to an object since before the changeover, and its app has not taken it over yet. It cannot be active.'`.simple();
    });
  await db`
    CREATE TABLE IF NOT EXISTS auth.service_account_changeover (
      singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
      converted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await db`
    CREATE TABLE IF NOT EXISTS auth.changeover_disabled_accounts (
      service_account_id UUID PRIMARY KEY REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
      enabled_at TIMESTAMPTZ
    )
  `.simple();
};

type Step = { name: string; run: (tx: SQL) => Promise<unknown> };

/** The key can sign in as soon as its account is active. */
const LIVE = "(c.status = 'active' AND (c.expires_at IS NULL OR c.expires_at > now()))";
const HAS_LIVE_KEY = `EXISTS (SELECT 1 FROM auth.service_account_credentials c WHERE c.service_account_id = a.id AND ${LIVE})`;
const HAS_CLIENT = "EXISTS (SELECT 1 FROM changeover_clients client WHERE client.id = a.id)";
/** An account at an object, whatever app the object belongs to. Accounts of Code and of apps are something else. */
const AT_OBJECT = "a.app_id IS NOT NULL AND a.owned_by_type <> 'cloud.app'";
/** The account with which an app signs in. */
const APP_SIGN_IN = "a.resource_type = 'cloud.app' AND a.resource_id = a.app_id";

/** The technical name of an account of Code. It names no title. */
const CODE_NAME = "^code:[^:[:space:]]+:[^[:space:]]+$";
const ACCOUNT_ID = "^(service-account:)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$";
/** The id of the account that an entry `e` in the audit log is about, wherever a writer of Cloud put it. */
const SAID_ID = `COALESCE(e.metadata->>'serviceAccountId', e.actor_account_id::text,
  CASE e.action WHEN 'outgoing_mail.send' THEN COALESCE(e.metadata->'actor'->>'id', e.metadata->'actors'->0->>'id') END)`;
/**
 * The entry has the name of an account in the place of a sign-in name. An entry about a person has the id of the person.
 * Without a provider only a text with a space is a name: the ids of apps have none.
 */
const SAYS_NAME = `(e.actor_user_id IS NULL AND CASE e.actor_provider
  WHEN 'service_account' THEN e.actor_uid !~ '${ACCOUNT_ID}' AND e.actor_uid !~ '${CODE_NAME}'
  ELSE e.actor_provider IS NULL AND e.actor_uid ~ '[[:space:]]' END)`;
/** The entry says that its account belongs to a person, the organization, Code or an app, and so to no object. */
const SAYS_NO_OBJECT = `COALESCE(e.metadata->>'delegatedUserId' IS NOT NULL OR e.metadata->>'serviceAccountKind' <> 'resource_bound'
  OR e.metadata->>'resourceType' = 'cloud.app' OR (e.target_type IN ('service_account', 'service_account_credential')
    AND e.metadata->>'appId' IS NOT NULL AND e.metadata->>'resourceType' IS NULL), false)`;

const auditFrom = (action: string, target: { type: string; id: string; label: string }, metadata: string, from: string) =>
  `INSERT INTO audit.events(action, outcome, target_type, target_id, target_label, reason, metadata)
    SELECT '${action}', 'allowed', '${target.type}', ${target.id}::text, ${target.label}, '${REASON}',
      jsonb_build_object('provenance', 'system', 'service', 'core', 'changeover', true, ${metadata}) FROM ${from}`;

/** Everything in one transaction, in this order. No statement names an app that owns objects. */
export const CHANGEOVER_STEPS: Step[] = [
  {
    name: "read",
    run: async (tx) => {
      // The checks of a single row compare what does not change here, and each row would wake every live connection. The
      // constraints of the tables stay on, and one message at the end wakes everybody.
      await tx`ALTER TABLE auth.service_accounts DISABLE TRIGGER USER`.simple();
      await tx`ALTER TABLE auth.service_account_credentials DISABLE TRIGGER USER`.simple();
      // Without numbers about these tables, such as right after a restore, Postgres may compare every account with every key.
      await tx`ANALYZE auth.service_accounts, auth.service_account_credentials`.simple();
      // The table belongs to another application, which may never have run here.
      const [oauth] = await tx<{ exists: boolean }[]>`SELECT to_regclass('oauth.clients') IS NOT NULL AS exists`;
      await tx`CREATE TEMP TABLE changeover_clients(id UUID PRIMARY KEY) ON COMMIT DROP`.simple();
      if (oauth?.exists)
        await tx`INSERT INTO changeover_clients SELECT DISTINCT service_account_id FROM oauth.clients WHERE service_account_id IS NOT NULL`;
      await tx`CREATE TEMP TABLE changeover_disabled(id UUID PRIMARY KEY) ON COMMIT DROP`.simple();
      // The keys of people and of the organization. `stays`: with these scopes the key had every right of its account. A
      // stored list can hold an empty element, and `= ANY` would then say neither yes nor no.
      await tx
        .unsafe(`CREATE TEMP TABLE changeover_keys ON COMMIT DROP AS
          SELECT c.id, c.service_account_id, c.name, c.created_by, c.created_at, c.last_used_at, a.account_access = 'owner' AS personal,
            ${LIVE} AS live, c.scopes IS NULL AS converted,
            c.scopes IS NULL OR CASE WHEN a.account_access = 'owner' THEN cardinality(c.scopes) = 0
              ELSE array_position(c.scopes, 'admin') IS NOT NULL AND array_position(c.scopes, 'ai:inference') IS NULL END AS stays
          FROM auth.service_account_credentials c JOIN auth.service_accounts a ON a.id = c.service_account_id
          WHERE c.kind = 'api_token' AND (a.account_access = 'owner'
            OR (num_nonnulls(a.owned_by_user_id, a.owned_by_type) = 0 AND a.kind <> 'code'))`)
        .simple();
      // Every account with every name it had, before a step renames one: those that Cloud knows, and those that only an old
      // entry or a mail names. The id decides whether a name can hold the title of an object. If nothing says to whom a
      // deleted account belonged, it can.
      await tx
        .unsafe(`CREATE TEMP TABLE changeover_accounts ON COMMIT DROP AS
          WITH said AS (
            SELECT e.target_id AS id, e.target_label AS name, ${SAYS_NO_OBJECT} AS no_object FROM audit.events e WHERE e.target_type = 'service_account'
            UNION ALL
            SELECT ${SAID_ID}, CASE WHEN ${SAYS_NAME} THEN e.actor_uid END, ${SAYS_NO_OBJECT} FROM audit.events e
            UNION ALL
            SELECT sender->>'id', sender->>'name', false FROM audit.events e
            CROSS JOIN LATERAL (SELECT e.metadata->'actor' UNION ALL SELECT jsonb_path_query(e.metadata, '$.actors[*]')) senders(sender)
            WHERE e.action = 'outgoing_mail.send' AND sender->>'type' = 'service_account'
            UNION ALL
            SELECT actor_id, actor_name, false FROM outgoing_mail.messages WHERE actor_type = 'service_account'
          ), every_name AS (
            SELECT a.id::text AS id, a.name, COALESCE(${AT_OBJECT}, false) AS at_object, NULL::boolean AS no_object FROM auth.service_accounts a
            UNION ALL
            SELECT id::text, name, CASE WHEN kind IS DISTINCT FROM 'resource_bound' THEN false END, NULL FROM auth.deleted_service_accounts
            UNION ALL
            SELECT id, name, NULL, bool_or(no_object OR COALESCE(name ~ '${CODE_NAME}', false)) FROM said WHERE id IS NOT NULL GROUP BY id, name
          )
          SELECT DISTINCT id, name, COALESCE(bool_or(at_object) OVER account, NOT bool_or(no_object) OVER account, true) AS at_object
          FROM every_name WINDOW account AS (PARTITION BY id)`)
        .simple();
      await tx`CREATE INDEX ON changeover_accounts(id)`.simple();
      await tx`ANALYZE changeover_accounts`.simple();
      await tx`CREATE INDEX ON changeover_keys(service_account_id)`.simple();
      await tx`ANALYZE changeover_keys`.simple();
    },
  },
  {
    name: "end keys with a limit",
    run: async (tx) => {
      await tx`UPDATE auth.service_account_credentials c SET status = 'revoked', revoked_at = now()
        FROM changeover_keys k WHERE k.id = c.id AND k.live AND NOT k.stays`;
      await tx
        .unsafe(
          auditFrom(
            "service_account_credential.revoke",
            { type: "service_account_credential", id: "k.id", label: "k.name" },
            "'serviceAccountId', k.service_account_id",
            "changeover_keys k WHERE k.live AND NOT k.stays",
          ),
        )
        .simple();
    },
  },
  {
    name: "take the limit from the other keys",
    // Also from keys that have ended: from now on an empty list means that a key opens nothing.
    run: (tx) => tx`UPDATE auth.service_account_credentials c SET scopes = NULL
      FROM changeover_keys k WHERE k.id = c.id AND k.stays AND NOT k.converted`,
  },
  {
    name: "one account for each key of a person",
    run: async (tx) => {
      // The key used last keeps the account, together with everything that points to it. A key from after #6932 has an
      // account of its own already and never leaves it.
      await tx`CREATE TEMP TABLE changeover_places ON COMMIT DROP AS
        SELECT k.id, k.service_account_id, k.name, k.created_by, k.converted, gen_random_uuid() AS new_account_id,
          row_number() OVER (PARTITION BY k.service_account_id
            ORDER BY k.converted DESC, k.last_used_at DESC NULLS LAST, k.created_at DESC, k.id) = 1
            AND NOT EXISTS (SELECT 1 FROM changeover_clients client WHERE client.id = k.service_account_id) AS keeps_account
        FROM changeover_keys k WHERE k.personal AND k.live AND k.stays`.simple();
      const split = "changeover_places k WHERE NOT k.keeps_account AND NOT k.converted";
      await tx
        .unsafe(`INSERT INTO auth.service_accounts(id, name, kind, status, delegated_user_id, owned_by_user_id, account_access, created_by)
          SELECT k.new_account_id, btrim(k.name), 'user_delegated', a.status, a.owned_by_user_id, a.owned_by_user_id, 'owner', k.created_by
          FROM auth.service_accounts a, ${split} AND a.id = k.service_account_id`)
        .simple();
      await tx
        .unsafe(`UPDATE auth.service_account_credentials c SET service_account_id = k.new_account_id FROM ${split} AND k.id = c.id`)
        .simple();
      await tx`UPDATE auth.service_accounts a SET name = btrim(k.name)
        FROM changeover_places k WHERE k.keeps_account AND NOT k.converted AND k.service_account_id = a.id AND a.name <> btrim(k.name)`;
      await tx
        .unsafe(
          auditFrom(
            "service_account.create",
            { type: "service_account", id: "k.new_account_id", label: "btrim(k.name)" },
            "'serviceAccountId', k.new_account_id, 'previousServiceAccountId', k.service_account_id, 'credentialId', k.id",
            split,
          ),
        )
        .simple();
    },
  },
  {
    name: "one managed account for each app",
    // Not always the oldest account that works: a block of an administrator would then end by itself.
    run: (tx) =>
      tx
        .unsafe(`UPDATE auth.service_accounts app SET managed_by_app = app.app_id WHERE app.id IN (
          SELECT DISTINCT ON (a.app_id) a.id FROM auth.service_accounts a
          WHERE ${APP_SIGN_IN} AND NOT EXISTS (
            SELECT 1 FROM auth.service_accounts managed WHERE managed.managed_by_app = a.app_id AND managed.managed_for_type IS NULL
          ) ORDER BY a.app_id, a.created_at, a.id)`)
        .simple(),
  },
  {
    name: "owners for the accounts of Code",
    run: async (tx) => {
      // The name of such an account cannot be read. It gets the one that a new account of this Code would have.
      await tx`UPDATE auth.service_accounts a SET name = owner.name, owned_by_type = owner.type, owned_by_id = owner.id,
          managed_by_app = 'core', managed_for_type = 'core.code', managed_for_id = owner.code_id
        FROM (
          SELECT c.id AS code_id, c.service_account_id,
            CASE c.owner_kind WHEN 'app' THEN 'cloud.app' ELSE c.owner_type END AS type,
            CASE c.owner_kind WHEN 'app' THEN c.owner_app_id ELSE c.owner_id END AS id,
            CASE c.owner_kind WHEN 'app' THEN 'code:app:' || c.owner_app_id ELSE 'code:' || c.owner_type || ':' || c.owner_id END AS name
          FROM code.codes c
        ) owner
        WHERE owner.service_account_id = a.id AND a.owned_by_type IS NULL
          AND (owner.name ~ '^code:[^:]*[.][^:]*:.+$' OR owner.name LIKE 'code:app:_%')`;
      await tx`INSERT INTO changeover_disabled SELECT id FROM auth.service_accounts
        WHERE kind = 'code' AND owned_by_type IS NULL AND status = 'active'`;
    },
  },
  {
    name: "names without a title",
    run: async (tx) => {
      // The title of an object is never cut out of a name: the whole name goes.
      await tx
        .unsafe(`CREATE TEMP TABLE changeover_names ON COMMIT DROP AS
        SELECT DISTINCT a.id, COALESCE(only_key.name, '${NEUTRAL_NAME}') AS name FROM changeover_accounts a LEFT JOIN (
          SELECT service_account_id::text AS id, NULLIF(btrim(min(name)), '') AS name FROM auth.service_account_credentials
          GROUP BY 1 HAVING count(*) = 1
        ) only_key ON only_key.id = a.id WHERE a.at_object`)
        .simple();
      await tx`CREATE INDEX ON changeover_names(id)`.simple();
      await tx`ANALYZE changeover_names`.simple();
      await tx`UPDATE auth.service_accounts a SET name = n.name FROM changeover_names n WHERE n.id = a.id::text AND a.name <> n.name`;
      await tx`UPDATE auth.deleted_service_accounts d SET name = n.name FROM changeover_names n WHERE n.id = d.id::text AND d.name <> n.name`;
      await tx`UPDATE outgoing_mail.messages m SET actor_name = n.name FROM changeover_names n
        WHERE m.actor_type = 'service_account' AND m.actor_id = n.id AND m.actor_name <> n.name`;
      await tx`UPDATE audit.events e SET target_label = n.name FROM changeover_names n
        WHERE e.target_type = 'service_account' AND e.target_id = n.id AND e.target_label <> n.name`;
      await tx`UPDATE audit.events e SET metadata = jsonb_set(e.metadata, '{actor,name}', to_jsonb(n.name)) FROM changeover_names n
        WHERE e.action = 'outgoing_mail.send' AND e.metadata->'actor'->>'type' = 'service_account'
          AND e.metadata->'actor'->>'id' = n.id AND e.metadata->'actor'->>'name' <> n.name`;
      await tx`UPDATE audit.events e SET metadata = jsonb_set(e.metadata, '{actors}', renamed.actors) FROM (
          SELECT entry.id, jsonb_agg(CASE WHEN n.id IS NULL THEN sender ELSE jsonb_set(sender, '{name}', to_jsonb(n.name)) END
            ORDER BY place) AS actors
          FROM audit.events entry CROSS JOIN LATERAL jsonb_path_query(entry.metadata, '$.actors[*]') WITH ORDINALITY listed(sender, place)
          LEFT JOIN changeover_names n ON sender->>'type' = 'service_account' AND sender->>'id' = n.id
          WHERE entry.action = 'outgoing_mail.send' GROUP BY entry.id HAVING bool_or(sender->>'name' <> n.name)
        ) renamed WHERE renamed.id = e.id`;
      // Before the audit log stored who acted, some writers put the name of the account in the place of a sign-in name.
      await tx
        .unsafe(`UPDATE audit.events e SET actor_uid = n.name FROM changeover_names n JOIN changeover_accounts a ON a.id = n.id
          WHERE e.actor_user_id IS NULL AND ${SAID_ID} = n.id AND e.actor_uid = a.name AND e.actor_uid <> n.name`)
        .simple();
      // Only an entry without any id is judged by the name itself. It stays if only accounts have it that belong to no object.
      await tx
        .unsafe(`UPDATE audit.events e SET actor_uid = '${NEUTRAL_NAME}'
          WHERE e.actor_user_id IS NULL AND ${SAID_ID} IS NULL AND e.actor_uid <> '${NEUTRAL_NAME}' AND (
            e.actor_uid IN (SELECT name FROM changeover_accounts WHERE at_object AND name IS NOT NULL)
            OR (${SAYS_NAME} AND e.actor_uid NOT IN (SELECT name FROM changeover_accounts WHERE NOT at_object AND name IS NOT NULL)))`)
        .simple();
    },
  },
  {
    name: "accounts at objects wait, accounts without a way to sign in are disabled",
    run: async (tx) => {
      await tx
        .unsafe(`INSERT INTO changeover_disabled SELECT a.id FROM auth.service_accounts a
          WHERE a.status = 'active' AND (a.account_access = 'owner' OR a.app_id IS NOT NULL) AND a.managed_by_app IS NULL
            AND NOT ${HAS_LIVE_KEY} AND NOT ${HAS_CLIENT}`)
        .simple();
      await tx`UPDATE auth.service_accounts a SET status = 'disabled' FROM changeover_disabled d WHERE d.id = a.id`;
      await tx
        .unsafe(`UPDATE auth.service_accounts a SET awaits_app = true, status = CASE a.status WHEN 'active' THEN 'waiting' ELSE a.status END
          WHERE ${AT_OBJECT}`)
        .simple();
      await tx`INSERT INTO auth.changeover_disabled_accounts(service_account_id) SELECT id FROM changeover_disabled`;
      await tx
        .unsafe(
          auditFrom(
            "service_account.disable",
            { type: "service_account", id: "a.id", label: "a.name" },
            "'serviceAccountId', a.id, 'status', a.status",
            "auth.service_accounts a JOIN changeover_disabled d ON d.id = a.id",
          ),
        )
        .simple();
    },
  },
  {
    name: "answers that were running",
    // The worker of such an answer is gone, or loses it here. Without an attempt left no worker takes it again, and the
    // recovery of answers ends it as interrupted: the person decides whether it starts again. Answers that wait for the
    // person go on afterwards. An answer that an older Core had put back into the queue after its worker was gone had run
    // as well (`attempt > 0`); one that never ran still starts. An answer that "Send now" was about to interrupt ends in the same way, and its message is
    // sent after it. Only a stop stays a stop.
    run: (tx) => tx`UPDATE ai.turns SET attempt = attempt + 1000, lease_owner = NULL, lease_expires_at = NULL,
        cancel_requested_at = NULL, cancellation_reason = NULL
      WHERE (status = 'running' OR (status = 'queued' AND attempt > 0))
        AND (cancel_requested_at IS NULL OR cancellation_reason = 'queue_interrupt')`,
  },
  {
    name: "record",
    run: async (tx) => {
      await tx`ALTER TABLE auth.service_account_credentials ENABLE TRIGGER USER`.simple();
      await tx`ALTER TABLE auth.service_accounts ENABLE TRIGGER USER`.simple();
      await tx`INSERT INTO auth.service_account_changeover DEFAULT VALUES`;
      // Live connections ask again who they are.
      await tx`SELECT auth.publish_room_identity('{}'::jsonb) FROM (SELECT 1 FROM auth.service_accounts LIMIT 1) any_account`;
    },
  },
];

const converted = async (db: SQL) => (await db`SELECT 1 FROM auth.service_account_changeover`).length > 0;

/**
 * Whether the conversion finds anything: without it a new installation would warn about minutes that it does not take.
 * The steps run and are recorded all the same. The setup itself writes one entry into the empty log of a new installation.
 */
const anythingToConvert = async (db: SQL) => {
  const [found] = await db<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM auth.service_accounts)
    OR EXISTS (SELECT 1 FROM audit.events WHERE target_type IS DISTINCT FROM 'account_source')
    OR EXISTS (SELECT 1 FROM outgoing_mail.messages) AS any`;
  return found!.any;
};

/** For the operator who watches the first start. Only fixed texts and durations, never a value from the database. */
const say = (text: string) => console.log(`[setup] service-account-changeover: ${text}`);
const since = (startedAt: number) => `${((performance.now() - startedAt) / 1000).toFixed(1)} s`;

/**
 * Converts the accounts and keys from before, once: one account for each key, and scopes no longer limit a key of a
 * person or of the organization. One transaction holds everything, so a stop halfway leaves the database as it was. The
 * record decides whether it runs, never the rows: apps that have not moved yet still create keys the old way afterwards.
 */
export const migrate = async (db: SQL = sql, steps: readonly Step[] = CHANGEOVER_STEPS): Promise<void> => {
  if (await converted(db)) return;
  const report = (await anythingToConvert(db)) ? say : () => {};
  let startedAt: number | undefined;
  let committing = false;
  try {
    await withTableLock(db, ["auth.service_accounts", "auth.service_account_credentials"], async (tx) => {
      // It can run again after a deadlock.
      startedAt = undefined;
      committing = false;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.service_accounts.changeover', 0))`;
      // Another Core was faster.
      if (await converted(tx)) return;
      await tx`LOCK TABLE auth.service_accounts, auth.service_account_credentials IN SHARE ROW EXCLUSIVE MODE`.simple();
      startedAt = performance.now();
      report(
        "Core converts the service accounts and API keys from before. This runs only once and can take several minutes. " +
          "Do not stop or restart Core meanwhile: the next start would begin again.",
      );
      for (const [index, step] of steps.entries()) {
        const place = `step ${index + 1} of ${steps.length}, ${step.name}`;
        const stepStartedAt = performance.now();
        report(`${place}: begins`);
        try {
          await step.run(tx);
        } catch (error) {
          report(`${place}: failed after ${since(stepStartedAt)}. The database is as it was before the conversion.`);
          throw error;
        }
        report(`${place}: done after ${since(stepStartedAt)}`);
      }
      committing = true;
    });
  } catch (error) {
    if (committing) report("The conversion could not be saved. The next start of Core converts again if nothing was saved.");
    throw error;
  }
  if (startedAt !== undefined) report(`The conversion is done and saved after ${since(startedAt)}.`);
};
