import { sql } from "@k2b/cloud";
import { addColumns, createIndexes, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * An application of the operator's own with the ID `files` probably keeps its data in a schema of that name. The new
 * Files would put its tables beside that data, so it stops instead. An empty schema, prepared by an operator, is fine.
 */
const refuseForeignSchema = async (): Promise<void> => {
  const [foreign] = await sql`
    SELECT 1 FROM pg_namespace space
    WHERE space.nspname = 'files'
      AND NOT EXISTS (
        SELECT 1 FROM pg_constraint own
        JOIN pg_class link ON link.oid = own.conrelid
        WHERE link.relnamespace = space.oid AND link.relname = 'storage_access' AND own.conname = 'storage_access_one_storage')
      AND (EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = space.oid)
        OR EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = space.oid)
        OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = space.oid))`;
  if (foreign)
    throw new Error(
      'The database schema "files" belongs to another application, so Files did not start and changed nothing. Stop that application, rename its schema, for example with ALTER SCHEMA files RENAME TO my_files, and use the new name in that application. Then start Files again.',
    );
};

/** Additive startup migration; running it again changes nothing. */
export const migrate = async (): Promise<void> => {
  await refuseForeignSchema();
  await sql`
    CREATE SCHEMA IF NOT EXISTS files;

    -- A personal storage names its person and has no name; a normal storage has a name and names no person.
    -- owner_id has no foreign key on purpose: deleting an account neither waits for this table nor fails because of it.
    -- owner_name and owner_uid keep the storage recognizable for the 30 days after the account is gone.
    CREATE TABLE IF NOT EXISTS files.storages (
      id uuid PRIMARY KEY,
      personal boolean NOT NULL DEFAULT false,
      name text,
      owner_id uuid CONSTRAINT storages_one_per_person UNIQUE,
      owner_name text,
      owner_uid text,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz,
      CONSTRAINT storages_name_length CHECK (char_length(name) BETWEEN 1 AND 120),
      CONSTRAINT storages_kind CHECK (
        CASE WHEN personal
          THEN name IS NULL AND owner_id IS NOT NULL AND owner_name IS NOT NULL AND owner_uid IS NOT NULL
          ELSE name IS NOT NULL AND owner_id IS NULL AND owner_name IS NULL AND owner_uid IS NULL
        END
      )
    );

    CREATE TABLE IF NOT EXISTS files.storage_access (
      storage_id uuid NOT NULL REFERENCES files.storages(id) ON DELETE CASCADE,
      access_id uuid NOT NULL CONSTRAINT storage_access_one_storage UNIQUE REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (storage_id, access_id)
    );

    -- What happened, kept after the storage and the people are gone; therefore no foreign keys.
    -- Without an actor, Cloud did it itself.
    CREATE TABLE IF NOT EXISTS files.activity (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      operation_id uuid NOT NULL,
      happened_at timestamptz NOT NULL DEFAULT now(),
      actor_type text CHECK (actor_type IN ('user', 'service_account')),
      actor_id uuid,
      actor_name text,
      action text NOT NULL,
      storage_id uuid NOT NULL,
      before jsonb,
      after jsonb,
      CHECK (num_nulls(actor_type, actor_id, actor_name) IN (0, 3))
    );

    -- Folders and files. An entry names the folder it is in, never its path. The top folder of a storage carries the ID
    -- of the storage and has no name; a row without a version is a folder.
    -- storage_id has no foreign key on purpose: a storage is removed at once, and its entries follow in steps.
    CREATE TABLE IF NOT EXISTS files.entries (
      id uuid PRIMARY KEY,
      storage_id uuid NOT NULL,
      parent_id uuid,
      name text COLLATE "C",
      version_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      -- The order of the columns in these two matters. Of all indexes only the second one begins with the storage, so the
      -- database does not look for the children of a folder by reading the whole storage. It would do that for every row
      -- that moves or goes, as long as its statistics do not know a new storage.
      CONSTRAINT entries_place UNIQUE (id, storage_id),
      -- The same as one name in each folder, because everything in a folder is in the storage of the folder.
      CONSTRAINT entries_one_name UNIQUE (storage_id, parent_id, name),
      CONSTRAINT entries_same_storage FOREIGN KEY (parent_id, storage_id) REFERENCES files.entries (id, storage_id),
      CONSTRAINT entries_top_folder CHECK (
        CASE WHEN id = storage_id
          THEN parent_id IS NULL AND name IS NULL AND version_id IS NULL
          ELSE parent_id IS NOT NULL AND name IS NOT NULL
        END
      ),
      CONSTRAINT entries_name CHECK (octet_length(name) BETWEEN 1 AND 255 AND strpos(name, '/') = 0)
    );

    -- A version never changes. Several versions may share one content, which is how a copy costs no space.
    CREATE TABLE IF NOT EXISTS files.versions (
      entry_id uuid NOT NULL REFERENCES files.entries (id) ON DELETE CASCADE,
      id uuid NOT NULL,
      content_id uuid NOT NULL,
      size bigint NOT NULL CHECK (size >= 0),
      fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (entry_id, id)
    );

    -- Contents that are deleted from object storage when they are due and no version uses them. Two things write here: an
    -- upload before it sends the first byte, and the database whenever a version goes. The second kind gets its date in the
    -- next run, because the delay is a setting that the database cannot read.
    CREATE TABLE IF NOT EXISTS files.content_deletions (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      content_id uuid NOT NULL,
      queued_at timestamptz NOT NULL DEFAULT now(),
      due_at timestamptz,
      attempts integer NOT NULL DEFAULT 0,
      last_error text
    );

    CREATE OR REPLACE FUNCTION files.create_top_folder() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO files.entries (id, storage_id) VALUES (NEW.id, NEW.id);
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION files.queue_content_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO files.content_deletions (content_id) VALUES (OLD.content_id);
      RETURN NULL;
    END $$;

    -- Whoever removes a link removes the entry of the shared access list with it, also through a deleted storage.
    CREATE OR REPLACE FUNCTION files.drop_access_entry() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM auth.access WHERE id = OLD.access_id;
      RETURN NULL;
    END $$;
  `.simple();

  await replaceTrigger(
    sql,
    "files.storage_access",
    "drop_access_entry",
    "CREATE TRIGGER drop_access_entry AFTER DELETE ON files.storage_access FOR EACH ROW EXECUTE FUNCTION files.drop_access_entry()",
  );
  await addColumns(sql, "files.activity", { entry_id: "uuid" });
  // The default is a constant, so PostgreSQL notes it once and touches no row, however many storages there are.
  // creation_key is the key that a request to create the storage brought: a second one with it finds this storage.
  // creation_wish is the digest of what that request asked for, so that one which asks for something else is told.
  await addColumns(sql, "files.storages", {
    icon: "text NOT NULL DEFAULT 'folders'",
    creator_id: "uuid",
    creation_key: "uuid",
    creation_wish: "text",
  });
  // The two tables name each other, so one of the two references comes after both. The current version is one of this file.
  if (
    (await sql`SELECT 1 FROM pg_constraint WHERE conname = 'entries_current_version' AND conrelid = 'files.entries'::regclass`).length === 0
  )
    await withTableLock(sql, ["files.entries", "files.versions"], (tx) =>
      tx`
        ALTER TABLE files.entries ADD CONSTRAINT entries_current_version
          FOREIGN KEY (id, version_id) REFERENCES files.versions (entry_id, id)`.simple(),
    );
  await replaceTrigger(
    sql,
    "files.versions",
    "queue_content_deletion",
    "CREATE TRIGGER queue_content_deletion AFTER DELETE ON files.versions FOR EACH ROW EXECUTE FUNCTION files.queue_content_deletion()",
  );
  await replaceTrigger(
    sql,
    "files.storages",
    "create_top_folder",
    "CREATE TRIGGER create_top_folder AFTER INSERT ON files.storages FOR EACH ROW EXECUTE FUNCTION files.create_top_folder()",
  );
  // Statistics from a time when each storage held one entry make the database look for an entry by reading its whole
  // storage. With this it always expects a tenth of the table there, and takes the index with the IDs.
  if (
    (
      await sql`
        SELECT 1 FROM pg_attribute WHERE attrelid = 'files.entries'::regclass AND attname = 'storage_id' AND 'n_distinct=10' = ANY(attoptions)`
    ).length === 0
  )
    await withTableLock(sql, ["files.entries"], (tx) =>
      tx`ALTER TABLE files.entries ALTER COLUMN storage_id SET (n_distinct = 10)`.simple(),
    );
  // Storages from before there were folders. From the trigger on, none is without one.
  await sql`
    INSERT INTO files.entries (id, storage_id)
    SELECT id, id FROM files.storages storage WHERE NOT EXISTS (SELECT 1 FROM files.entries top WHERE top.id = storage.id)
    ON CONFLICT DO NOTHING`;
  await createIndexes(sql, "files.entries", [
    { name: "entries_top_idx", definition: "(id) WHERE parent_id IS NULL" },
    { name: "entries_folders_idx", definition: "(parent_id) WHERE version_id IS NULL" },
  ]);
  await createIndexes(sql, "files.versions", [{ name: "versions_content_idx", definition: "(content_id)" }]);
  await createIndexes(sql, "files.content_deletions", [
    { name: "content_deletions_due_idx", definition: "(due_at)" },
    { name: "content_deletions_content_idx", definition: "(content_id)" },
  ]);
  await createIndexes(sql, "files.storages", [
    { name: "storages_deleted_idx", definition: "(deleted_at, id) WHERE deleted_at IS NOT NULL" },
    { name: "storages_creation_idx", definition: "(creator_id, creation_key) WHERE creation_key IS NOT NULL", unique: true },
  ]);
  await createIndexes(sql, "files.activity", [
    { name: "activity_storage_idx", definition: "(storage_id, id DESC)" },
    { name: "activity_entry_idx", definition: "(entry_id, id DESC) WHERE entry_id IS NOT NULL" },
  ]);
  // The order a person expects of names: "Plan 2" before "Plan 10", and "Übersicht" beside "Umbau". No index uses it.
  await sql`CREATE COLLATION IF NOT EXISTS files.natural_order (provider = icu, locale = 'und-u-kn-true')`;
};
