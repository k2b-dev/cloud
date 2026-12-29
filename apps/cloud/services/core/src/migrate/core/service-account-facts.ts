import { sql } from "@k2b/cloud";
import { addColumns, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * What the columns from before (`kind`, `name`, `delegated_user_id` and the binding) say about an account, in the terms
 * of owner and access. `row` is the prefix of the columns. The backfill, the trigger and the constraint use this one
 * definition, so they cannot disagree.
 *
 * An account at `cloud.app` belongs to the app in `app_id`, also when `resource_id` names another one: sign-in asks
 * only `app_id` whose requests such an account may make. The same goes for the type `app` of an app with the id
 * `cloud`, which would otherwise read as an app of its own.
 *
 * An account of Code has no columns for its owner. Its technical name `code:<type>:<id>` or `code:app:<app>` names it,
 * and `code.guard_account` checks that name against the Code.
 */
const factsOf = (row: "" | "NEW." | "a.") => {
  const app = `'cloud.app' IN (${row}resource_type, ${row}app_id || '.' || ${row}resource_type)`;
  const appCode = `${row}name LIKE 'code:app:_%'`;
  return {
    ownerUserId: `CASE WHEN ${row}kind = 'user_delegated' THEN ${row}delegated_user_id END`,
    ownerType: `CASE ${row}kind
      WHEN 'resource_bound' THEN CASE WHEN ${app} THEN 'cloud.app' ELSE ${row}app_id || '.' || ${row}resource_type END
      WHEN 'code' THEN CASE WHEN ${appCode} THEN 'cloud.app' ELSE substring(${row}name FROM '^code:([^:]*[.][^:]*):.+$') END
    END`,
    ownerId: `CASE ${row}kind
      WHEN 'resource_bound' THEN CASE WHEN ${app} THEN ${row}app_id ELSE ${row}resource_id END
      WHEN 'code' THEN CASE WHEN ${appCode} THEN substr(${row}name, 10) ELSE substring(${row}name FROM '^code:[^:]*[.][^:]*:(.+)$') END
    END`,
    access: `CASE WHEN ${row}kind = 'user_delegated' THEN 'owner' ELSE 'own' END`,
    /** Only an account like this can be the one that an app keeps for itself. */
    isAppAccount: `(${row}kind = 'resource_bound' AND ${row}resource_type = 'cloud.app' AND ${row}resource_id = ${row}app_id)`,
  };
};

const COLUMN_COMMENTS = {
  owned_by_user_id: "The person who owns the account. Without a person and without an object the organization owns it.",
  owned_by_type:
    "Type of the object that owns the account. For an object of an app it is only the old names put together, <app_id>.<resource_type>, such as inventory.item. The public type and id come when the app takes the account over. An app itself is cloud.app.",
  owned_by_id: "Id of the object that owns the account; until the app takes the account over, the old resource_id.",
  account_access: "own: only what was shared with this account. owner: all current rights of the person who owns it.",
  managed_by_app:
    "Id of the app that looks after the account, empty for one created by hand. An account of Code gets it together with its Code.",
  managed_for_type: "Type of the thing that a managed account exists for, such as core.code.",
  managed_for_id: "Id of the thing that a managed account exists for.",
};

/**
 * The one form without a `kind`: the account of a person with rights of its own. None of the older kinds describes it, and
 * a reader that knows only them must find nothing, so every column from before stays empty.
 */
const OWN_ACCOUNT_OF_PERSON = `owned_by_user_id IS NOT NULL AND account_access IS NOT DISTINCT FROM 'own' AND num_nonnulls(
  delegated_user_id, app_id, resource_type, resource_id, owned_by_type, owned_by_id, managed_by_app, managed_for_type, managed_for_id, handle) = 0`;

/**
 * The one difference between both descriptions: the app of an object has taken the account over. The owner then has the
 * public type and id, and the older columns keep the old ones until they go away. It is still an object of the same app.
 * Only an account at an object has an `app_id`.
 */
const TAKEN_OVER = `COALESCE(taken_over_at IS NOT NULL AND managed_by_app IS NULL
  AND ${factsOf("").ownerType} <> 'cloud.app' AND owned_by_type <> 'cloud.app' AND starts_with(owned_by_type, app_id || '.'), false)`;

/** Both descriptions of an account agree. */
const factsCheck = () => {
  const row = factsOf("");
  return `CASE WHEN kind IS NULL THEN ${OWN_ACCOUNT_OF_PERSON} ELSE
    owned_by_user_id IS NOT DISTINCT FROM ${row.ownerUserId}
    AND ((owned_by_type IS NOT DISTINCT FROM ${row.ownerType} AND owned_by_id IS NOT DISTINCT FROM ${row.ownerId}) OR ${TAKEN_OVER})
    AND account_access IS NOT DISTINCT FROM ${row.access}
    AND (managed_by_app IS NULL OR COALESCE(
      (${row.isAppAccount} AND managed_by_app = app_id AND managed_for_type IS NULL)
      OR (owned_by_type <> 'cloud.app' AND managed_by_app = app_id AND managed_for_type IS NOT NULL)
      OR (kind = 'code' AND managed_by_app = 'core' AND managed_for_type = 'core.code'), false))
  END`;
};

/** A start that finds the check in this form changes nothing. */
const installFactsCheck = (tx: SQL) =>
  tx
    .unsafe(`DO $$ DECLARE installed text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO installed FROM pg_constraint
        WHERE conrelid = 'auth.service_accounts'::regclass AND conname = 'service_accounts_facts_check';
      IF installed LIKE '%kind IS NULL%' AND installed LIKE '%owned_by_type <> %' AND installed LIKE '%taken_over_at%' THEN RETURN; END IF;
      IF installed IS NOT NULL THEN ALTER TABLE auth.service_accounts DROP CONSTRAINT service_accounts_facts_check; END IF;
      ALTER TABLE auth.service_accounts ALTER COLUMN kind DROP NOT NULL,
        ADD CONSTRAINT service_accounts_facts_check CHECK (${factsCheck()});
    END $$`)
    .simple();

const FACT_COLUMNS = Object.keys(COLUMN_COMMENTS);
const BINDING_COLUMNS = ["kind", "delegated_user_id", "app_id", "resource_type", "resource_id"];
const BEFORE_COLUMNS = [...BINDING_COLUMNS, "name"];

const addFacts = async (tx: SQL) => {
  await tx`ALTER TABLE auth.service_accounts
    ADD COLUMN owned_by_user_id UUID, ADD COLUMN owned_by_type TEXT, ADD COLUMN owned_by_id TEXT, ADD COLUMN account_access TEXT,
    ADD COLUMN managed_by_app TEXT, ADD COLUMN managed_for_type TEXT, ADD COLUMN managed_for_id TEXT`.simple();
  for (const [column, comment] of Object.entries(COLUMN_COMMENTS))
    await tx.unsafe(`COMMENT ON COLUMN auth.service_accounts.${column} IS '${comment}'`).simple();

  // The rights of nobody change here, so the backfill must not wake every live connection once per account.
  const [announces] = await tx`SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'auth.service_accounts'::regclass AND tgname = 'room_access_changed'`;
  if (announces) await tx`ALTER TABLE auth.service_accounts DISABLE TRIGGER room_access_changed`.simple();
  const [codes] = await tx<{ exists: boolean }[]>`SELECT to_regclass('code.codes') IS NOT NULL AS exists`;
  const account = factsOf("a.");
  // An account whose Code is gone stays without a manager: nobody looks after it.
  const code = codes?.exists ? `(SELECT c.id FROM code.codes c WHERE c.service_account_id = a.id AND a.kind = 'code')` : "NULL::text";
  await tx
    .unsafe(`WITH app_accounts AS (
        SELECT DISTINCT ON (a.app_id) a.id FROM auth.service_accounts a WHERE ${account.isAppAccount}
        ORDER BY a.app_id, a.created_at, a.id
      ), facts AS (
        SELECT a.id, ${account.ownerUserId} AS owned_by_user_id, ${account.ownerType} AS owned_by_type, ${account.ownerId} AS owned_by_id,
          ${account.access} AS account_access, ${code} AS code_id,
          CASE WHEN a.id IN (SELECT id FROM app_accounts) THEN a.app_id END AS managing_app
        FROM auth.service_accounts a
      )
      UPDATE auth.service_accounts account SET owned_by_user_id = facts.owned_by_user_id, owned_by_type = facts.owned_by_type,
        owned_by_id = facts.owned_by_id, account_access = facts.account_access,
        managed_by_app = CASE WHEN facts.code_id IS NOT NULL THEN 'core' ELSE facts.managing_app END,
        managed_for_type = CASE WHEN facts.code_id IS NOT NULL THEN 'core.code' END,
        managed_for_id = facts.code_id
      FROM facts WHERE facts.id = account.id`)
    .simple();
  if (announces) await tx`ALTER TABLE auth.service_accounts ENABLE TRIGGER room_access_changed`.simple();

  await tx
    .unsafe(`ALTER TABLE auth.service_accounts
      ADD CONSTRAINT service_accounts_owner_check CHECK (
        (owned_by_type IS NULL) = (owned_by_id IS NULL) AND num_nonnulls(owned_by_user_id, owned_by_type) <= 1
      ),
      ADD CONSTRAINT service_accounts_access_check CHECK (
        account_access IS NOT NULL AND (account_access = 'own' OR (account_access = 'owner' AND owned_by_user_id IS NOT NULL))
      ),
      ADD CONSTRAINT service_accounts_managed_check CHECK (
        (managed_for_type IS NULL) = (managed_for_id IS NULL) AND (managed_by_app IS NOT NULL OR managed_for_type IS NULL)
      )`)
    .simple();
  // A disabled account counts too: otherwise an app could walk around the block of an administrator with a second one.
  await tx`CREATE UNIQUE INDEX uniq_service_accounts_managed ON auth.service_accounts
    (owned_by_user_id, owned_by_type, owned_by_id, managed_by_app, managed_for_type, managed_for_id) NULLS NOT DISTINCT
    WHERE managed_by_app IS NOT NULL`.simple();
  await tx`CREATE INDEX idx_service_accounts_owner_user ON auth.service_accounts(owned_by_user_id)
    WHERE owned_by_user_id IS NOT NULL`.simple();
  // Very old installations still have this index. It would refuse a second account at the same object.
  await tx`DROP INDEX IF EXISTS auth.uniq_service_accounts_resource_bound`.simple();
  // Last, because it also stops writes to the people until the transaction ends.
  await tx`ALTER TABLE auth.service_accounts ADD CONSTRAINT service_accounts_owner_user_id_fkey
    FOREIGN KEY (owned_by_user_id) REFERENCES auth.users(id) ON DELETE CASCADE`.simple();
};

/**
 * Who owns a service account, whose rights it uses, and which app looks after it, beside the older `kind` and its
 * columns. Both descriptions stay until every app has moved, and rights hang on both. So the database refuses a row
 * in which they differ, and a writer that knows only the older columns gets the facts from the trigger.
 *
 * Everything happens in one transaction: a stop halfway leaves the table as it was. A later start finds the columns and
 * changes no row.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await withTableLock(db, ["auth.service_accounts", "auth.users"], async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.service_accounts.facts', 0))`;
    const [installed] = await tx`SELECT 1 FROM pg_attribute
      WHERE attrelid = 'auth.service_accounts'::regclass AND attname = 'account_access' AND NOT attisdropped`;
    if (!installed) await addFacts(tx);
    if ((await addColumns(tx, "auth.service_accounts", { taken_over_at: "TIMESTAMPTZ" })).length)
      await tx`COMMENT ON COLUMN auth.service_accounts.taken_over_at IS
        'When the app of the object took the account over. Its owner then has the public type and id of the object.'`.simple();
    await installFactsCheck(tx);

    const row = factsOf("NEW.");
    const list = (prefix: string, columns: string[]) => `(${columns.map((column) => `${prefix}.${column}`).join(", ")})`;
    await tx
      .unsafe(`CREATE OR REPLACE FUNCTION auth.fill_service_account_facts() RETURNS trigger AS $$
      DECLARE from_before boolean;
      BEGIN
        IF ${row.isAppAccount} THEN
          -- Two starts of an app at the same time: the second one sees the account of the first.
          PERFORM pg_advisory_xact_lock(hashtextextended('auth.service_accounts.app:' || NEW.app_id, 0));
          -- The default is the time at which the transaction began. An older version takes the oldest account of an app
          -- for its own, so the time counts from here: the first account is then also the oldest one.
          IF TG_OP = 'INSERT' AND NEW.created_at = now() THEN
            NEW.created_at := clock_timestamp();
          END IF;
        END IF;
        -- A writer that names one of the facts names all of them; the constraints then compare.
        IF TG_OP = 'INSERT' THEN
          from_before := num_nonnulls${list("NEW", FACT_COLUMNS)} = 0;
        ELSE
          IF OLD.managed_for_type = 'core.code' AND (NEW.kind, NEW.name, NEW.managed_by_app, NEW.managed_for_type, NEW.managed_for_id)
            IS DISTINCT FROM (OLD.kind, OLD.name, OLD.managed_by_app, OLD.managed_for_type, OLD.managed_for_id) THEN
            RAISE EXCEPTION 'The account of a Code keeps its kind, its name and its Code' USING ERRCODE = '23514';
          END IF;
          from_before := ${list("NEW", BEFORE_COLUMNS)} IS DISTINCT FROM ${list("OLD", BEFORE_COLUMNS)}
            AND ${list("NEW", FACT_COLUMNS)} IS NOT DISTINCT FROM ${list("OLD", FACT_COLUMNS)}
            -- A new name does not take an account back to the old type that the older columns still name.
            AND (NEW.taken_over_at IS NULL OR ${list("NEW", BINDING_COLUMNS)} IS DISTINCT FROM ${list("OLD", BINDING_COLUMNS)});
        END IF;
        -- The older columns say nothing about an account without a kind, so there is nothing to derive from them.
        IF from_before AND NEW.kind IS NOT NULL THEN
          NEW.owned_by_user_id := ${row.ownerUserId};
          NEW.owned_by_type := ${row.ownerType};
          NEW.owned_by_id := ${row.ownerId};
          NEW.account_access := ${row.access};
          NEW.taken_over_at := NULL;
          -- An app keeps its account through a change of the name; otherwise only its first account counts.
          -- An account that an app keeps for one of its objects stays managed as long as it belongs to that object.
          NEW.managed_by_app := CASE WHEN NEW.owned_by_type <> 'cloud.app' AND NEW.managed_by_app = NEW.app_id
            AND (NEW.kind, NEW.app_id, NEW.resource_type, NEW.resource_id) = (OLD.kind, OLD.app_id, OLD.resource_type, OLD.resource_id)
            THEN NEW.managed_by_app WHEN ${row.isAppAccount} AND (NEW.managed_by_app IS NOT DISTINCT FROM NEW.app_id OR NOT EXISTS (
            SELECT 1 FROM auth.service_accounts other WHERE other.id <> NEW.id AND other.kind = 'resource_bound'
              AND other.app_id = NEW.app_id AND other.resource_type = 'cloud.app' AND other.resource_id = NEW.app_id
          )) THEN NEW.app_id END;
        END IF;
        -- Rows from before may lack the owner in their name; a new one is refused instead of guessed.
        IF NEW.kind = 'code' AND NEW.owned_by_type IS NULL
          AND (TG_OP = 'INSERT' OR (NEW.kind, NEW.name) IS DISTINCT FROM (OLD.kind, OLD.name)) THEN
          RAISE EXCEPTION 'The name of a Code account must be code:<type>:<id> or code:app:<app>' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`)
      .simple();
    // Named to run after the older triggers of the table, so their refusals keep their own words.
    await replaceTrigger(
      tx,
      "auth.service_accounts",
      "service_account_facts",
      `CREATE TRIGGER service_account_facts BEFORE INSERT OR UPDATE OF ${[...BEFORE_COLUMNS, ...FACT_COLUMNS].join(", ")} ON auth.service_accounts FOR EACH ROW EXECUTE FUNCTION auth.fill_service_account_facts()`,
    );
  });
};
