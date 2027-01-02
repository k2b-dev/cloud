import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { buildConcurrentIndexesInBackground, type ConcurrentIndex } from "@k2b/cloud/services/concurrent-index";
import { addColumns, createIndexes, withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";
import { backfillShortIds, type ShortIdTable } from "./lib/short-id";

/** Open tasks without an event time, by Space and due time or due day, as the calendar source reads a period. */
const CALENDAR_DUE_INDEXES: ConcurrentIndex[] = [
  {
    name: "idx_items_space_due_timed",
    table: "spaces.items",
    definition: "(space_id, deadline) WHERE completed_at IS NULL AND (starts_at IS NULL OR ends_at IS NULL) AND deadline IS NOT NULL",
  },
  {
    name: "idx_items_space_due_date",
    table: "spaces.items",
    definition:
      "(space_id, deadline_date) WHERE completed_at IS NULL AND (starts_at IS NULL OR ends_at IS NULL) AND deadline_date IS NOT NULL",
  },
];

type ColumnState = { type: string; notNull: boolean };

/** The live column's type as `format_type()` prints it and its NOT NULL, or null when the table lacks it. */
const columnState = async (db: SQL, table: string, column: string): Promise<ColumnState | null> => {
  const [row] = await db<ColumnState[]>`
    SELECT format_type(atttypid, atttypmod) AS type, attnotnull AS "notNull" FROM pg_catalog.pg_attribute
    WHERE attrelid = to_regclass(${table}) AND attname = ${column} AND attnum > 0 AND NOT attisdropped`;
  return row ?? null;
};

type ConstraintState = { definition: string; validated: boolean };

/** The constraint's definition as `pg_get_constraintdef()` prints it and whether it is validated, or null when it is missing. */
const constraintState = async (db: SQL, table: string, name: string): Promise<ConstraintState | null> => {
  const [row] = await db<ConstraintState[]>`
    SELECT pg_get_constraintdef(oid) AS definition, convalidated AS validated FROM pg_catalog.pg_constraint
    WHERE conrelid = to_regclass(${table}) AND conname = ${name}`;
  return row ?? null;
};

/**
 * Runs the ALTER statements that `plan` derives from the catalog. A start whose plan is empty takes no table lock; a
 * change locks the table under {@link withTableLock} first and then reads the plan again, so a replica that changed it
 * meanwhile wins.
 */
const alterWhenNeeded = async (table: string, plan: (db: SQL) => Promise<string[]>): Promise<void> => {
  if ((await plan(sql)).length === 0) return;
  await withTableLock(sql, table, async (tx) => {
    await tx.unsafe(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`).simple();
    for (const statement of await plan(tx)) await tx.unsafe(statement).simple();
  });
};

/** Makes `column` TEXT where an older release created another type. */
const textColumns = (table: string, columns: readonly string[]) =>
  alterWhenNeeded(table, async (db) => {
    const changes: string[] = [];
    for (const column of columns) {
      if ((await columnState(db, table, column))?.type !== "text") changes.push(`ALTER COLUMN ${column} TYPE TEXT USING ${column}::text`);
    }
    return changes.length === 0 ? [] : [`ALTER TABLE ${table} ${changes.join(", ")}`];
  });

const SHORT_ID_FORMAT = "CHECK ((short_id ~ '^[0-9A-Za-z]{6}$'::text))";

/** Every backfilled `short_id` is NOT NULL and keeps the six-character format. */
const requireShortId = (table: string, constraint: string) =>
  alterWhenNeeded(table, async (db) => {
    const check = await constraintState(db, table, constraint);
    return [
      ...((await columnState(db, table, "short_id"))?.notNull ? [] : [`ALTER TABLE ${table} ALTER COLUMN short_id SET NOT NULL`]),
      ...(check?.validated && check.definition === SHORT_ID_FORMAT
        ? []
        : [
            ...(check ? [`ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`] : []),
            `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} ${SHORT_ID_FORMAT}`,
          ]),
    ];
  });

/** Converges both fresh and upgraded assignee tables; schema is injectable for isolated migration tests. */
export const migrateAssigneePrincipals = async ({
  table,
  schema = "spaces",
  db = sql,
}: {
  table: "item_assignees" | "item_template_assignees";
  schema?: string;
  db?: typeof sql;
}): Promise<void> => {
  if (!/^[a-z][a-z0-9_]*$/.test(schema)) throw new Error("Invalid assignee migration schema");
  const ownerColumn = table === "item_assignees" ? "item_id" : "template_id";
  const relation = `${schema}.${table}`;
  // Manual revert: delete service-account rows; drop the principal check, both unique constraints and
  // service_account_id column; set user_id NOT NULL and restore PRIMARY KEY (item_id/template_id, user_id).
  await addColumns(db, relation, { service_account_id: "UUID REFERENCES auth.service_accounts(id) ON DELETE CASCADE" });
  await withTableLock(db, relation, (tx) =>
    tx
      .unsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conrelid = '${relation}'::regclass AND conname = '${table}_user_key'
        ) THEN
          ALTER TABLE ${relation} ADD CONSTRAINT ${table}_user_key UNIQUE (${ownerColumn}, user_id);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conrelid = '${relation}'::regclass AND conname = '${table}_service_account_key'
        ) THEN
          ALTER TABLE ${relation} ADD CONSTRAINT ${table}_service_account_key UNIQUE (${ownerColumn}, service_account_id);
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_constraint WHERE conrelid = '${relation}'::regclass AND conname = '${table}_pkey'
        ) THEN
          ALTER TABLE ${relation} DROP CONSTRAINT ${table}_pkey;
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_attribute WHERE attrelid = '${relation}'::regclass AND attname = 'user_id' AND attnotnull
        ) THEN
          ALTER TABLE ${relation} ALTER COLUMN user_id DROP NOT NULL;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conrelid = '${relation}'::regclass AND conname = '${table}_principal_check'
        ) THEN
          ALTER TABLE ${relation} ADD CONSTRAINT ${table}_principal_check CHECK (num_nonnulls(user_id, service_account_id) = 1);
        END IF;
      END $$
  `)
      .simple(),
  );
  await createIndexes(db, relation, [{ name: `idx_${table}_service_account`, definition: "(service_account_id)" }]);
};

/** Whom a claim works for: `u`, also when `acting`, a program with all their rights, took it, or `sa`, an active account for itself. */
const claimHolderJoins = () => sql`
  LEFT JOIN auth.service_accounts acting ON tw.claim->'actor'->>'kind' = 'service_account' AND acting.id::text = tw.claim->'actor'->>'id'
  LEFT JOIN auth.users u ON u.id::text = CASE
    WHEN tw.claim->'actor'->>'kind' = 'user' THEN tw.claim->'actor'->>'id'
    WHEN acting.account_access = 'owner' THEN acting.owned_by_user_id::text END
  LEFT JOIN auth.service_accounts sa ON sa.id = acting.id AND acting.account_access <> 'owner' AND acting.status = 'active'
`;

/**
 * Comments and reactions keep the ID of a service account that was deleted, so its name can still be read. With a foreign
 * key the database would remove the ID, or the whole reaction, together with the account.
 */
const keepDeletedAccounts = async (table: "comments" | "item_reactions"): Promise<void> => {
  const constraint = `${table}_service_account_id_fkey`;
  const references = async (db: SQL) =>
    (await db`SELECT 1 FROM pg_constraint WHERE conrelid = ${`spaces.${table}`}::regclass AND conname = ${constraint}`).length > 0;
  if (!(await references(sql))) return;
  // Dropping the reference locks the table it points to as well, and every sign-in with a key reads that one.
  await withTableLock(sql, [`spaces.${table}`, "auth.service_accounts"], async (tx) => {
    // Another replica that starts at the same time may drop it first.
    await tx.unsafe(`LOCK TABLE spaces.${table} IN ACCESS EXCLUSIVE MODE`).simple();
    if (await references(tx)) await tx.unsafe(`ALTER TABLE spaces.${table} DROP CONSTRAINT ${constraint}`).simple();
  });
};

/**
 * Assigns whoever holds a claim where an older release left them unassigned: the person, also for a program with all their
 * rights, or the service account itself. Runs on every start. A start without such claims only reads. Each repair holds
 * the item row lock that claims and assignee changes hold, and reads the claim again under it, so a replica starting while
 * another releases or unassigns the holder cannot assign them back. Completed tasks and claims of deleted people and
 * accounts, and of accounts that are not active, get no assignee. It runs after the takeover of the API keys from before,
 * because their accounts are not active until then. Nobody is notified.
 */
export const backfillClaimAssignees = async (db = sql): Promise<number> => {
  const candidates = await db<{ item_id: string }[]>`
    SELECT tw.item_id
    FROM spaces.task_work tw JOIN spaces.items i ON i.id = tw.item_id AND i.completed_at IS NULL
    ${claimHolderJoins()}
    WHERE tw.claim IS NOT NULL AND (u.id IS NOT NULL OR sa.id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM spaces.item_assignees ia
        WHERE ia.item_id = tw.item_id AND (ia.user_id = u.id OR ia.service_account_id = acting.id)
      )
  `;
  let added = 0;
  for (const { item_id: itemId } of candidates) {
    added += await db.begin(async (tx) => {
      await tx`SELECT 1 FROM spaces.items WHERE id = ${itemId}::uuid FOR UPDATE`;
      const inserted = await tx`
        INSERT INTO spaces.item_assignees (item_id, user_id, service_account_id)
        SELECT tw.item_id, u.id, sa.id
        FROM spaces.task_work tw JOIN spaces.items i ON i.id = tw.item_id AND i.completed_at IS NULL
        ${claimHolderJoins()}
        WHERE tw.item_id = ${itemId}::uuid AND tw.claim IS NOT NULL AND (u.id IS NOT NULL OR sa.id IS NOT NULL)
        ON CONFLICT DO NOTHING
      `;
      return inserted.count;
    });
  }
  if (added > 0) console.log(`  ✓ spaces claim assignees backfill: ${added} task(s)`);
  return added;
};

/**
 * Completes items that stand in a done status without being completed: older releases created an item there, or changed
 * its status in the details, without completing it. Runs on every start; a start without such items only reads. The last
 * change stands in for the unknown time of completion, and a completed task keeps no claim.
 */
export const completeItemsInDoneStatus = async (db = sql): Promise<number> => {
  const [repaired] = await db<{ count: number }[]>`
    WITH completed AS (
      UPDATE spaces.items i SET completed_at = i.updated_at
      FROM spaces.columns c
      WHERE c.id = i.column_id AND c.is_done AND i.completed_at IS NULL
      RETURNING i.id
    ), released AS (
      UPDATE spaces.task_work tw SET claim = NULL
      FROM completed
      WHERE tw.item_id = completed.id AND tw.claim IS NOT NULL
    )
    SELECT COUNT(*)::int AS count FROM completed
  `;
  const count = repaired?.count ?? 0;
  if (count > 0) console.log(`  ✓ spaces completion follows status: ${count} item(s) completed`);
  return count;
};

export const migrate = async (): Promise<void> => {
  await sql`CREATE EXTENSION IF NOT EXISTS btree_gist`.simple();

  await sql`CREATE SCHEMA IF NOT EXISTS spaces`.simple();
  console.log("  ✓ spaces schema");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.spaces (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      description TEXT,
      color TEXT DEFAULT '#3b82f6',
      ical_token TEXT UNIQUE DEFAULT encode(gen_random_bytes(24), 'hex'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await createIndexes(sql, "spaces.spaces", [{ name: "idx_spaces_ical_token", definition: "(ical_token) WHERE ical_token IS NOT NULL" }]);
  await addColumns(sql, "spaces.spaces", { short_id: "TEXT" });
  await createIndexes(sql, "spaces.spaces", [
    { name: "idx_spaces_short_id", definition: "(short_id)", unique: true },
    // The administration's page of Spaces in name order.
    { name: "idx_spaces_name_lower", definition: "(lower(name), created_at)" },
  ]);
  console.log("  ✓ spaces.spaces table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.space_access (
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      access_id UUID NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (space_id, access_id)
    )
  `.simple();
  await createIndexes(sql, "spaces.space_access", [{ name: "idx_space_access_access", definition: "(access_id)" }]);
  console.log("  ✓ spaces.space_access table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.columns (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT,
      position INT NOT NULL DEFAULT 0,
      rank BIGINT NOT NULL DEFAULT 1024,
      is_done BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await createIndexes(sql, "spaces.columns", [{ name: "idx_columns_space_position", definition: "(space_id, position)" }]);
  await addColumns(sql, "spaces.columns", { short_id: "TEXT" });
  await createIndexes(sql, "spaces.columns", [
    { name: "idx_columns_short_id", definition: "(short_id)", unique: true },
    { name: "idx_columns_space_rank", definition: "(space_id, rank)" },
  ]);
  console.log("  ✓ spaces.columns table");

  // An enabled automatic Kanban column of a Space; its rank shares the order of spaces.columns.
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.virtual_columns (
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('blocked', 'overdue')),
      rank BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (space_id, kind)
    )
  `.simple();
  console.log("  ✓ spaces.virtual_columns table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.wormholes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source_space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      target_column_id UUID NOT NULL REFERENCES spaces.columns(id) ON DELETE CASCADE,
      color TEXT NOT NULL DEFAULT '#6366f1',
      rank BIGINT NOT NULL DEFAULT 1024,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT wormholes_source_target_key UNIQUE (source_space_id, target_column_id),
      CONSTRAINT wormholes_color_check CHECK (color ~ '^#[0-9a-fA-F]{6}$')
    )
  `.simple();
  await createIndexes(sql, "spaces.wormholes", [{ name: "idx_wormholes_source_rank", definition: "(source_space_id, rank, id)" }]);
  await addColumns(sql, "spaces.wormholes", { short_id: "TEXT" });
  await createIndexes(sql, "spaces.wormholes", [{ name: "idx_wormholes_short_id", definition: "(short_id)", unique: true }]);
  console.log("  ✓ spaces.wormholes table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.tags (
      id UUID DEFAULT gen_random_uuid() CONSTRAINT labels_pkey PRIMARY KEY,
      space_id UUID NOT NULL CONSTRAINT labels_space_id_fkey REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#6b7280',
      CONSTRAINT labels_space_id_name_key UNIQUE (space_id, name)
    )
  `.simple();
  await addColumns(sql, "spaces.tags", { short_id: "TEXT" });
  await createIndexes(sql, "spaces.tags", [{ name: "idx_tags_short_id", definition: "(short_id)", unique: true }]);
  console.log("  ✓ spaces.tags table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      column_id UUID NOT NULL REFERENCES spaces.columns(id) ON DELETE RESTRICT,
      title TEXT NOT NULL,
      description TEXT,
      location TEXT,
      url TEXT,
      starts_at TIMESTAMPTZ,
      ends_at TIMESTAMPTZ,
      all_day BOOLEAN NOT NULL DEFAULT false,
      deadline TIMESTAMPTZ,
      estimated_duration_minutes INTEGER,
      priority TEXT CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
      recurrence_rrule TEXT,
      recurrence_dtstart TIMESTAMPTZ,
      recurrence_exdate TIMESTAMPTZ[],
      recurring_event_id UUID REFERENCES spaces.items(id) ON DELETE CASCADE,
      recurrence_id TIMESTAMPTZ,
      position INT NOT NULL DEFAULT 0,
      rank BIGINT NOT NULL DEFAULT 1024,
      completed_at TIMESTAMPTZ,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT item_time_range CHECK (
        (starts_at IS NULL AND ends_at IS NULL) OR
        (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at)
      ),
      CONSTRAINT items_estimated_duration_check CHECK (
        estimated_duration_minutes IS NULL OR (
          estimated_duration_minutes > 0
          AND starts_at IS NULL
          AND ends_at IS NULL
        )
      )
    )
  `.simple();

  // The receipt commits with the task and outbox, so a lost response cannot create a second task.
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_create_requests (
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'service_account')),
      actor_id UUID NOT NULL,
      request_key TEXT NOT NULL CHECK (char_length(request_key) BETWEEN 1 AND 200),
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      item_id UUID REFERENCES spaces.items(id) ON DELETE SET NULL,
      request JSONB NOT NULL,
      response JSONB NOT NULL,
      public_response JSONB NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
      PRIMARY KEY (actor_kind, actor_id, request_key)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_create_requests", [{ name: "item_create_requests_expiry", definition: "(expires_at)" }]);

  await addColumns(sql, "spaces.items", { deadline_date: "DATE NULL" });
  await withTableLock(sql, "spaces.items", (tx) =>
    tx`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conrelid = 'spaces.items'::regclass AND conname = 'items_deadline_one_kind'
        ) THEN
          ALTER TABLE spaces.items ADD CONSTRAINT items_deadline_one_kind CHECK (deadline IS NULL OR deadline_date IS NULL);
        END IF;
      END $$
  `.simple(),
  );

  await alterWhenNeeded("spaces.items", async (db) =>
    (await columnState(db, "spaces.items", "email_thread_id")) ? ["ALTER TABLE spaces.items DROP COLUMN email_thread_id"] : [],
  );
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.task_work (
      item_id UUID PRIMARY KEY REFERENCES spaces.items(id) ON DELETE CASCADE,
      claim JSONB,
      progress JSONB,
      result JSONB
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.activity_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      item_id UUID REFERENCES spaces.items(id) ON DELETE SET NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'service_account', 'system')),
      actor_id UUID,
      action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 200),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
      bucket_started_at TIMESTAMPTZ,
      occurrence_count INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_count > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT activity_events_actor_shape CHECK (
        (actor_kind = 'system' AND actor_id IS NULL) OR (actor_kind <> 'system' AND actor_id IS NOT NULL)
      )
    )
  `.simple();
  await createIndexes(sql, "spaces.activity_events", [
    { name: "idx_spaces_activity_space", definition: "(space_id, last_occurred_at DESC, id DESC)" },
    { name: "idx_spaces_activity_item", definition: "(item_id, last_occurred_at DESC, id DESC) WHERE item_id IS NOT NULL" },
    {
      name: "idx_spaces_activity_bucket",
      definition: "(item_id, actor_kind, actor_id, action, bucket_started_at) WHERE bucket_started_at IS NOT NULL",
      unique: true,
    },
  ]);
  console.log("  ✓ spaces.activity_events table");
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_resource_refs (
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (item_id, resource_type, resource_id),
      CONSTRAINT item_resource_refs_type_check CHECK (
        length(resource_type) BETWEEN 3 AND 128
        AND resource_type ~ '^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)+$'
      ),
      CONSTRAINT item_resource_refs_id_check CHECK (length(resource_id) BETWEEN 1 AND 512),
      CONSTRAINT item_resource_refs_label_check CHECK (length(btrim(label)) BETWEEN 1 AND 500)
    )
  `.simple();
  // Capability retry safety is platform-owned: the dispatcher claims every
  // `idempotency: "required"` Action in `capabilities.idempotency_claims`.
  await sql`DROP TABLE IF EXISTS spaces.capability_action_results`.simple();
  await createIndexes(sql, "spaces.item_resource_refs", [
    { name: "idx_item_resource_refs_resource", definition: "(resource_type, resource_id, item_id)" },
  ]);
  console.log("  ✓ spaces.item_resource_refs table");
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_links (
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      label TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (item_id, url),
      CONSTRAINT item_links_url_check CHECK (length(url) BETWEEN 1 AND 512),
      CONSTRAINT item_links_label_check CHECK (label IS NULL OR length(btrim(label)) BETWEEN 1 AND 500)
    )
  `.simple();
  console.log("  ✓ spaces.item_links table");
  // Per-Space GitHub token for link previews, encrypted with the platform secret cipher.
  await addColumns(sql, "spaces.spaces", { github_token_encrypted: "TEXT" });
  await addColumns(sql, "spaces.items", {
    all_day: "BOOLEAN NOT NULL DEFAULT false",
    estimated_duration_minutes: "INTEGER",
  });
  await withTableLock(sql, "spaces.items", (tx) =>
    tx`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'items_estimated_duration_check'
            AND conrelid = 'spaces.items'::regclass
        ) THEN
          ALTER TABLE spaces.items
          ADD CONSTRAINT items_estimated_duration_check CHECK (
            estimated_duration_minutes IS NULL OR (
              estimated_duration_minutes > 0
              AND starts_at IS NULL
              AND ends_at IS NULL
            )
          );
        END IF;
      END $$
  `.simple(),
  );
  await addColumns(sql, "spaces.items", {
    location: "TEXT",
    url: "TEXT",
    recurrence_rrule: "TEXT",
    recurrence_dtstart: "TIMESTAMPTZ",
    recurrence_exdate: "TIMESTAMPTZ[]",
    recurring_event_id: "UUID REFERENCES spaces.items(id) ON DELETE CASCADE",
    recurrence_id: "TIMESTAMPTZ",
  });
  await createIndexes(sql, "spaces.items", [
    {
      name: "idx_items_recurring_override_unique",
      definition: "(recurring_event_id, recurrence_id) WHERE recurring_event_id IS NOT NULL AND recurrence_id IS NOT NULL",
      unique: true,
    },
    { name: "idx_items_recurring_series", definition: "(space_id) WHERE recurrence_rrule IS NOT NULL AND completed_at IS NULL" },
    { name: "idx_items_space", definition: "(space_id)" },
  ]);
  await addColumns(sql, "spaces.items", { short_id: "TEXT" });
  await createIndexes(sql, "spaces.items", [
    { name: "idx_items_short_id", definition: "(short_id)", unique: true },
    { name: "idx_items_column", definition: "(column_id)" },
    { name: "idx_items_space_column_position", definition: "(space_id, column_id, position)" },
    { name: "idx_items_space_column_rank", definition: "(space_id, column_id, rank)" },
    { name: "idx_items_column_rank", definition: "(column_id, rank)" },
    {
      name: "idx_items_calendar",
      definition: "(space_id, starts_at, ends_at) WHERE completed_at IS NULL AND (starts_at IS NOT NULL OR deadline IS NOT NULL)",
    },
    {
      name: "idx_items_time_range",
      definition:
        "USING GIST (tstzrange(starts_at, ends_at, '[]')) WHERE starts_at IS NOT NULL AND ends_at IS NOT NULL AND completed_at IS NULL",
    },
  ]);
  // Durable emission receipts: a due value fires once even after moving away and back to it.
  await sql`CREATE TABLE IF NOT EXISTS spaces.item_due_events (
    item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
    due_value TEXT NOT NULL,
    PRIMARY KEY (item_id, due_value)
  )`.simple();
  await sql`CREATE TABLE IF NOT EXISTS spaces.app_event_sweep (
    singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
    last_swept_at TIMESTAMPTZ
  )`.simple();
  // Initialized by the first successful tick, never advanced by later ticks or restarts.
  await addColumns(sql, "spaces.app_event_sweep", { started_at: "TIMESTAMPTZ" });
  await sql`INSERT INTO spaces.app_event_sweep(singleton) VALUES (true) ON CONFLICT DO NOTHING`;
  await createIndexes(sql, "spaces.items", [
    {
      name: "idx_items_due_timed_events",
      definition: "(deadline, id) WHERE completed_at IS NULL AND (starts_at IS NULL OR ends_at IS NULL) AND deadline IS NOT NULL",
    },
    {
      name: "idx_items_due_date_events",
      definition: "(deadline_date, id) WHERE completed_at IS NULL AND (starts_at IS NULL OR ends_at IS NULL) AND deadline_date IS NOT NULL",
    },
  ]);
  console.log("  ✓ spaces.items table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_dependencies (
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      blocker_item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (item_id, blocker_item_id),
      CONSTRAINT item_dependencies_no_self CHECK (item_id <> blocker_item_id)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_dependencies", [
    { name: "idx_item_dependencies_blocker", definition: "(blocker_item_id, item_id)" },
  ]);
  console.log("  ✓ spaces.item_dependencies table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_checklist_entries (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      short_id TEXT NOT NULL,
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT false,
      rank BIGINT NOT NULL DEFAULT 1024,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT item_checklist_entries_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$'),
      CONSTRAINT item_checklist_entries_label_length CHECK (char_length(btrim(label)) BETWEEN 1 AND 500)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_checklist_entries", [
    { name: "idx_item_checklist_entries_short_id", definition: "(short_id)", unique: true },
    { name: "idx_item_checklist_entries_item_rank", definition: "(item_id, rank, id)" },
  ]);
  console.log("  ✓ spaces.item_checklist_entries table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_attachments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      short_id TEXT NOT NULL,
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes BIGINT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
      content BYTEA NOT NULL,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT item_attachments_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$'),
      CONSTRAINT item_attachments_filename_length CHECK (char_length(filename) BETWEEN 1 AND 255),
      CONSTRAINT item_attachments_mime_type_length CHECK (char_length(mime_type) BETWEEN 1 AND 255),
      CONSTRAINT item_attachments_size_check CHECK (size_bytes BETWEEN 0 AND 10485760)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_attachments", [
    { name: "idx_item_attachments_short_id", definition: "(short_id)", unique: true },
    { name: "idx_item_attachments_item_created", definition: "(item_id, created_at, id)" },
  ]);
  console.log("  ✓ spaces.item_attachments table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.calendar_invitation_sources (
      item_id UUID PRIMARY KEY REFERENCES spaces.items(id) ON DELETE CASCADE,
      mailbox_id TEXT NOT NULL CONSTRAINT calendar_invitation_sources_mailbox_id_short_check CHECK (mailbox_id ~ '^[0-9A-Za-z]{6}$'),
      message_id TEXT CONSTRAINT calendar_invitation_sources_message_id_short_check CHECK (message_id ~ '^[0-9A-Za-z]{6}$'),
      calendar_uid TEXT NOT NULL CHECK (char_length(calendar_uid) BETWEEN 1 AND 1024),
      sequence INTEGER NOT NULL DEFAULT 0 CHECK (sequence >= 0),
      method TEXT NOT NULL CHECK (method IN ('request', 'cancel', 'reply', 'publish', 'unknown')),
      organizer JSONB,
      attendees JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attendees) = 'array'),
      last_response JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (mailbox_id, calendar_uid)
    )
  `.simple();
  await textColumns("spaces.calendar_invitation_sources", ["mailbox_id", "message_id"]);
  await withTableLock(sql, "spaces.calendar_invitation_sources", (tx) =>
    tx`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_sources_mailbox_id_short_check'
            AND conrelid = 'spaces.calendar_invitation_sources'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_sources
          ADD CONSTRAINT calendar_invitation_sources_mailbox_id_short_check CHECK (mailbox_id ~ '^[0-9A-Za-z]{6}$');
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_sources_message_id_short_check'
            AND conrelid = 'spaces.calendar_invitation_sources'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_sources
          ADD CONSTRAINT calendar_invitation_sources_message_id_short_check CHECK (message_id ~ '^[0-9A-Za-z]{6}$');
        END IF;
      END $$
  `.simple(),
  );
  await alterWhenNeeded("spaces.calendar_invitation_sources", async (db) =>
    (await columnState(db, "spaces.calendar_invitation_sources", "message_id"))?.notNull
      ? ["ALTER TABLE spaces.calendar_invitation_sources ALTER COLUMN message_id DROP NOT NULL"]
      : [],
  );
  await createIndexes(sql, "spaces.calendar_invitation_sources", [
    { name: "idx_calendar_invitation_sources_message", definition: "(mailbox_id, message_id)" },
  ]);
  console.log("  ✓ spaces.calendar_invitation_sources table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.calendar_invitation_deliveries (
      idempotency_key UUID PRIMARY KEY,
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      mailbox_id TEXT NOT NULL CONSTRAINT calendar_invitation_deliveries_mailbox_id_short_check CHECK (mailbox_id ~ '^[0-9A-Za-z]{6}$'),
      sender_identity_id TEXT NOT NULL CONSTRAINT calendar_invitation_deliveries_sender_identity_id_short_check CHECK (sender_identity_id ~ '^[0-9A-Za-z]{6}$'),
      sequence INTEGER NOT NULL CHECK (sequence >= 0),
      method TEXT NOT NULL CHECK (method IN ('request', 'cancel')),
      state TEXT NOT NULL CHECK (state IN ('preparing', 'drafted', 'failed')),
      draft_id TEXT CONSTRAINT calendar_invitation_deliveries_draft_id_short_check CHECK (draft_id ~ '^[0-9A-Za-z]{6}$'),
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await addColumns(sql, "spaces.calendar_invitation_deliveries", { sender_identity_id: "TEXT" });
  await textColumns("spaces.calendar_invitation_deliveries", ["mailbox_id", "sender_identity_id", "draft_id"]);
  await withTableLock(sql, "spaces.calendar_invitation_deliveries", (tx) =>
    tx`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_deliveries_mailbox_id_short_check'
            AND conrelid = 'spaces.calendar_invitation_deliveries'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_deliveries
          ADD CONSTRAINT calendar_invitation_deliveries_mailbox_id_short_check CHECK (mailbox_id ~ '^[0-9A-Za-z]{6}$');
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_deliveries_sender_identity_id_short_check'
            AND conrelid = 'spaces.calendar_invitation_deliveries'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_deliveries
          ADD CONSTRAINT calendar_invitation_deliveries_sender_identity_id_short_check CHECK (sender_identity_id ~ '^[0-9A-Za-z]{6}$');
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_deliveries_draft_id_short_check'
            AND conrelid = 'spaces.calendar_invitation_deliveries'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_deliveries
          ADD CONSTRAINT calendar_invitation_deliveries_draft_id_short_check CHECK (draft_id ~ '^[0-9A-Za-z]{6}$');
        END IF;
      END $$
  `.simple(),
  );
  await addColumns(sql, "spaces.calendar_invitation_deliveries", {
    request_fingerprint: "TEXT",
    calendar_payload: "TEXT",
    attachment_filename: "TEXT",
  });
  await withTableLock(sql, "spaces.calendar_invitation_deliveries", (tx) =>
    tx`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_deliveries_state_check'
            AND conrelid = 'spaces.calendar_invitation_deliveries'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_deliveries
          DROP CONSTRAINT calendar_invitation_deliveries_state_check;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'calendar_invitation_deliveries_state_v2_check'
            AND conrelid = 'spaces.calendar_invitation_deliveries'::regclass
        ) THEN
          ALTER TABLE spaces.calendar_invitation_deliveries
          ADD CONSTRAINT calendar_invitation_deliveries_state_v2_check
          CHECK (state IN ('preparing', 'prepared', 'drafted', 'failed'));
        END IF;
      END $$
  `.simple(),
  );
  await createIndexes(sql, "spaces.calendar_invitation_deliveries", [
    { name: "idx_calendar_invitation_deliveries_item", definition: "(item_id, created_at DESC)" },
  ]);
  console.log("  ✓ spaces.calendar_invitation_deliveries table");

  await sql`DROP TABLE IF EXISTS spaces.mailbox_calendar_defaults`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_assignees (
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (item_id, user_id)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_assignees", [{ name: "idx_item_assignees_user", definition: "(user_id)" }]);
  await migrateAssigneePrincipals({ table: "item_assignees" });
  console.log("  ✓ spaces.item_assignees table");
  await completeItemsInDoneStatus();
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_tags (
      item_id UUID NOT NULL CONSTRAINT item_labels_item_id_fkey REFERENCES spaces.items(id) ON DELETE CASCADE,
      tag_id UUID NOT NULL CONSTRAINT item_labels_label_id_fkey REFERENCES spaces.tags(id) ON DELETE CASCADE,
      CONSTRAINT item_labels_pkey PRIMARY KEY (item_id, tag_id)
    )
  `.simple();
  console.log("  ✓ spaces.item_tags table");

  // Defaults for new tasks and events of one Space. Created items keep no link to their template.
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_templates (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      short_id TEXT NOT NULL CONSTRAINT item_templates_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$'),
      space_id UUID NOT NULL REFERENCES spaces.spaces(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('task', 'event')),
      name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
      title TEXT NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
      description TEXT CHECK (char_length(description) <= 5000),
      priority TEXT CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
      assign_creator BOOLEAN NOT NULL DEFAULT false,
      checklist TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(checklist) <= 100),
      estimated_duration_minutes INTEGER CHECK (estimated_duration_minutes > 0),
      location TEXT CHECK (char_length(location) <= 500),
      url TEXT CHECK (char_length(url) <= 2000),
      all_day BOOLEAN NOT NULL DEFAULT false,
      duration_minutes INTEGER CHECK (duration_minutes > 0),
      time_of_day TIME,
      date_rule TEXT NOT NULL DEFAULT 'none' CHECK (date_rule IN ('none', 'weekdays', 'offset')),
      date_weekdays TEXT[] NOT NULL DEFAULT '{}' CHECK (date_weekdays <@ ARRAY['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']),
      date_offset_days INTEGER CHECK (date_offset_days BETWEEN 0 AND 365),
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT item_templates_weekdays_rule CHECK ((date_rule = 'weekdays') = (cardinality(date_weekdays) > 0)),
      CONSTRAINT item_templates_offset_rule CHECK ((date_rule = 'offset') = (date_offset_days IS NOT NULL)),
      CONSTRAINT item_templates_task_fields CHECK (
        kind = 'event' OR (location IS NULL AND url IS NULL AND NOT all_day AND duration_minutes IS NULL)
      ),
      CONSTRAINT item_templates_event_fields CHECK (
        kind = 'task' OR (cardinality(checklist) = 0 AND estimated_duration_minutes IS NULL)
      )
    )
  `.simple();
  await addColumns(sql, "spaces.item_templates", {
    icon: "TEXT CONSTRAINT item_templates_icon_format CHECK (char_length(icon) <= 80 AND icon ~ '^ti ti-[a-z0-9]+(-[a-z0-9]+)*$')",
  });
  await createIndexes(sql, "spaces.item_templates", [
    { name: "idx_item_templates_short_id", definition: "(short_id)", unique: true },
    { name: "idx_item_templates_space_kind_name", definition: "(space_id, kind, lower(name))", unique: true },
  ]);
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_template_tags (
      template_id UUID NOT NULL REFERENCES spaces.item_templates(id) ON DELETE CASCADE,
      tag_id UUID NOT NULL REFERENCES spaces.tags(id) ON DELETE CASCADE,
      PRIMARY KEY (template_id, tag_id)
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_template_assignees (
      template_id UUID NOT NULL REFERENCES spaces.item_templates(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (template_id, user_id)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_template_tags", [{ name: "idx_item_template_tags_tag", definition: "(tag_id)" }]);
  await createIndexes(sql, "spaces.item_template_assignees", [{ name: "idx_item_template_assignees_user", definition: "(user_id)" }]);
  await migrateAssigneePrincipals({ table: "item_template_assignees" });
  console.log("  ✓ spaces.item_templates tables");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.comments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      recurrence_id TIMESTAMPTZ,
      user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await addColumns(sql, "spaces.comments", { recurrence_id: "TIMESTAMPTZ" });
  await createIndexes(sql, "spaces.comments", [{ name: "idx_comments_item_scope", definition: "(item_id, recurrence_id, created_at)" }]);
  await addColumns(sql, "spaces.comments", { short_id: "TEXT" });
  await createIndexes(sql, "spaces.comments", [{ name: "idx_comments_short_id", definition: "(short_id)", unique: true }]);
  await sql`DROP INDEX IF EXISTS spaces.idx_comments_item`.simple();
  // Standalone and agent service accounts author comments under their own name.
  await addColumns(sql, "spaces.comments", { service_account_id: "UUID" });
  await keepDeletedAccounts("comments");
  console.log("  ✓ spaces.comments table");

  await sql`
    CREATE TABLE IF NOT EXISTS spaces.item_reactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES spaces.items(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      service_account_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT item_reactions_one_reactor CHECK (num_nonnulls(user_id, service_account_id) = 1)
    )
  `.simple();
  await createIndexes(sql, "spaces.item_reactions", [
    { name: "idx_item_reactions_user", definition: "(item_id, emoji, user_id) WHERE user_id IS NOT NULL", unique: true },
    {
      name: "idx_item_reactions_service_account",
      definition: "(item_id, emoji, service_account_id) WHERE service_account_id IS NOT NULL",
      unique: true,
    },
    { name: "idx_item_reactions_item_emoji_created", definition: "(item_id, emoji, created_at)" },
  ]);
  await keepDeletedAccounts("item_reactions");

  await sql`
    CREATE OR REPLACE FUNCTION spaces.check_overlap(
      p_start TIMESTAMPTZ,
      p_end TIMESTAMPTZ,
      p_exclude_item_id UUID DEFAULT NULL
    ) RETURNS TABLE(
      item_id UUID,
      space_id UUID,
      space_name TEXT,
      title TEXT,
      starts_at TIMESTAMPTZ,
      ends_at TIMESTAMPTZ
    ) AS $$
    BEGIN
      RETURN QUERY
      SELECT i.id, s.id, s.name, i.title, i.starts_at, i.ends_at
      FROM spaces.items i
      JOIN spaces.spaces s ON i.space_id = s.id
      WHERE
        i.starts_at IS NOT NULL AND i.ends_at IS NOT NULL
        AND i.completed_at IS NULL
        AND tstzrange(i.starts_at, i.ends_at, '[]') && tstzrange(p_start, p_end, '[]')
        AND (p_exclude_item_id IS NULL OR i.id != p_exclude_item_id);
    END;
    $$ LANGUAGE plpgsql STABLE
  `.simple();
  console.log("  ✓ spaces.check_overlap function");

  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('cloud.spaces.short-id-backfill'))`;
    const shortIdTables: ShortIdTable[] = ["space", "column", "item", "attachment", "checklist", "comment", "tag", "wormhole"];
    for (const table of shortIdTables) {
      const filled = await backfillShortIds(table, tx);
      if (filled > 0) console.log(`  ✓ spaces short_id backfill: ${filled} ${table}(s)`);
    }
  });

  // One table at a time, each only when the catalog differs: the format check validates every row of its table.
  await addColumns(sql, "spaces.items", { created_by_workload: "BOOLEAN NOT NULL DEFAULT FALSE" });
  for (const table of ["spaces", "columns", "items", "comments", "tags", "wormholes"]) {
    await requireShortId(`spaces.${table}`, `${table}_short_id_format`);
  }
  // These only accelerate reads. All schema convergence finishes first, so the build never waits behind our own DDL.
  // A later start inspects the catalog before locking; calendar reads and writers work while these build.
  void buildConcurrentIndexesInBackground(CALENDAR_DUE_INDEXES, { log: logger("spaces:migrate"), purpose: "calendar due items" });
};
