import { sql } from "@k2b/cloud";
import { createIndexes, replaceTrigger } from "@k2b/cloud/services/migration-ddl";

/** Additive startup migration; running it again changes nothing. */
export const migrate = async (): Promise<void> => {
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
  await createIndexes(sql, "files.storages", [
    { name: "storages_deleted_idx", definition: "(deleted_at, id) WHERE deleted_at IS NOT NULL" },
  ]);
  await createIndexes(sql, "files.activity", [{ name: "activity_storage_idx", definition: "(storage_id, id DESC)" }]);
};
