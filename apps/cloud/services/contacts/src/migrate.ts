import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { buildConcurrentIndexesInBackground, type ConcurrentIndex } from "@k2b/cloud/services/concurrent-index";
import { addColumns, createIndexes, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";

const directoryName = "lower(coalesce(nullif(last_name,''),nullif(company_name,''),nullif(first_name,''),label,''))";
const directoryIndexes: ConcurrentIndex[] = [
  // Empty after the upgrade. A restart can then check for unfinished batches without scanning the directory.
  {
    table: "contacts.contacts",
    name: "idx_contacts_directory_pending",
    definition: "(id) WHERE email_count IS NULL OR phone_count IS NULL",
  },
  {
    table: "contacts.contacts",
    name: "idx_contacts_book_companies",
    definition: `(book_id,${directoryName},short_id) WHERE nullif(trim(company_name),'') IS NOT NULL AND nullif(trim(first_name),'') IS NULL AND nullif(trim(last_name),'') IS NULL`,
  },
  {
    table: "contacts.contacts",
    name: "idx_contacts_without_email",
    definition: `(book_id,${directoryName},short_id) WHERE coalesce(email_count,0)=0`,
  },
  {
    table: "contacts.contacts",
    name: "idx_contacts_without_phone",
    definition: `(book_id,${directoryName},short_id) WHERE coalesce(phone_count,0)=0`,
  },
  { table: "contacts.contacts", name: "idx_contacts_book_directory", definition: `(book_id,${directoryName},short_id)` },
  {
    table: "contacts.contacts",
    name: "idx_contacts_book_directory_company",
    definition: "(book_id,lower(coalesce(company_name,'')),short_id)",
  },
  {
    table: "contacts.contacts",
    name: "idx_contacts_book_directory_updated",
    definition: "(book_id,(-extract(epoch from updated_at AT TIME ZONE 'UTC')),short_id)",
  },
  {
    table: "contacts.contacts",
    name: "idx_contacts_book_directory_created",
    definition: "(book_id,(-extract(epoch from created_at AT TIME ZONE 'UTC')),short_id)",
  },
  // Match searchFields one column at a time. A substring must not span field boundaries.
  {
    table: "contacts.contacts",
    name: "idx_contacts_search_trgm",
    definition: `USING gin (
      lower(label) gin_trgm_ops, lower(first_name) gin_trgm_ops, lower(last_name) gin_trgm_ops,
      lower(company_name) gin_trgm_ops, lower(department) gin_trgm_ops, lower(job_title) gin_trgm_ops,
      lower(vat_id) gin_trgm_ops, lower(salutation) gin_trgm_ops, lower(pronouns) gin_trgm_ops,
      lower(preferred_language) gin_trgm_ops
    )`,
  },
  {
    table: "contacts.contact_emails",
    name: "idx_contacts_email_trgm",
    definition: "USING gin (lower(email) gin_trgm_ops)",
  },
  {
    table: "contacts.contact_phones",
    name: "idx_contacts_phone_trgm",
    definition: "USING gin (lower(phone) gin_trgm_ops)",
  },
  {
    table: "contacts.contact_addresses",
    name: "idx_contacts_address_trgm",
    definition: "USING gin (lower(line1) gin_trgm_ops, lower(postal_code) gin_trgm_ops, lower(city) gin_trgm_ops)",
  },
];

/** A release that still assigns missing short IDs at startup; every release from v0.7.0 did. */
const SHORT_ID_BRIDGE_RELEASE = "v0.45.0";

/**
 * Creates the four short-ID tables of a fresh installation in one transaction, so a
 * replica starting at the same time never sees half of them. An existing schema must
 * already have required short IDs: startup does no per-row work and refuses an
 * unfinished database before any other DDL touches it.
 */
const ensureShortIdSchema = async (): Promise<void> => {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('cloud.contacts.short-id-schema', 0))`;
    const [state] = await tx<{ fresh: boolean }[]>`
      SELECT to_regclass('contacts.books') IS NULL
        AND to_regclass('contacts.contacts') IS NULL
        AND to_regclass('contacts.contact_notes') IS NULL
        AND to_regclass('contacts.tags') IS NULL AS fresh
    `;
    if (state?.fresh) {
      await tx`
        CREATE TABLE IF NOT EXISTS contacts.books (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name TEXT NOT NULL,
          description TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          short_id TEXT NOT NULL CONSTRAINT contacts_books_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$')
        )
      `.simple();
      await tx`CREATE UNIQUE INDEX idx_contacts_books_short_id ON contacts.books(short_id)`.simple();
      await tx`
        CREATE TABLE IF NOT EXISTS contacts.contacts (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          book_id UUID NOT NULL REFERENCES contacts.books(id) ON DELETE CASCADE,
          label TEXT,
          first_name TEXT,
          last_name TEXT,
          company_name TEXT,
          department TEXT,
          job_title TEXT,
          vat_id TEXT,
          website TEXT,
          birthday DATE,
          note TEXT,
          source TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          short_id TEXT NOT NULL CONSTRAINT contacts_contacts_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$')
        )
      `.simple();
      await tx`CREATE UNIQUE INDEX idx_contacts_contacts_short_id ON contacts.contacts(short_id)`.simple();
      await tx`
        CREATE TABLE IF NOT EXISTS contacts.contact_notes (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
          author_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
          author_display_name TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          short_id TEXT NOT NULL CONSTRAINT contacts_notes_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$')
        )
      `.simple();
      await tx`CREATE UNIQUE INDEX idx_contacts_notes_short_id ON contacts.contact_notes(short_id)`.simple();
      await tx`
        CREATE TABLE IF NOT EXISTS contacts.tags (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          book_id UUID NOT NULL REFERENCES contacts.books(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          color TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          short_id TEXT NOT NULL CONSTRAINT contacts_tags_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$'),
          UNIQUE (book_id, name)
        )
      `.simple();
      await tx`CREATE UNIQUE INDEX idx_contacts_tags_short_id ON contacts.tags(short_id)`.simple();
      return;
    }

    const [finalized] = await tx<{ ready: boolean }[]>`
      SELECT
        COUNT(*) FILTER (WHERE is_nullable = 'NO') = 4
        AND to_regclass('contacts.idx_contacts_books_short_id') IS NOT NULL
        AND to_regclass('contacts.idx_contacts_contacts_short_id') IS NOT NULL
        AND to_regclass('contacts.idx_contacts_tags_short_id') IS NOT NULL
        AND to_regclass('contacts.idx_contacts_notes_short_id') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_books_short_id_format')
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_contacts_short_id_format')
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_tags_short_id_format')
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_notes_short_id_format') AS ready
      FROM information_schema.columns
      WHERE table_schema = 'contacts'
        AND table_name IN ('books', 'contacts', 'tags', 'contact_notes')
        AND column_name = 'short_id'
    `;
    if (!finalized?.ready) {
      throw new Error(
        `Contacts cannot start: this database never finished assigning short IDs to books, contacts, tags, and notes. This release no longer does that at startup. Start Contacts once on Cloud ${SHORT_ID_BRIDGE_RELEASE}, which still finishes them, wait until it reports ready, then upgrade to this release. See /en/docs/reference/deprecations-and-migrations#contacts-requires-finished-short-ids`,
      );
    }
  });
};

// A negative filter otherwise visits every contact in books with no matches. Keep the two
// counts in the same transaction as the child rows, including writes from an older replica.
// NULL means the contact predates this migration. Arithmetic leaves it NULL until it is counted.
const installDirectoryCounts = async () => {
  await withTableLock(sql, ["contacts.contacts", "contacts.contact_emails", "contacts.contact_phones"], async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('contacts.directory-counts', 0))`;
    const added = await addColumns(tx, "contacts.contacts", { email_count: "INTEGER", phone_count: "INTEGER" });
    if (added.length) {
      await tx`ALTER TABLE contacts.contacts ALTER COLUMN email_count SET DEFAULT 0, ALTER COLUMN phone_count SET DEFAULT 0`.simple();
    }
    await tx`
      CREATE OR REPLACE FUNCTION contacts.count_directory_values() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.contact_id = OLD.contact_id THEN RETURN NULL; END IF;
        IF TG_OP <> 'INSERT' THEN
          IF TG_TABLE_NAME = 'contact_emails' THEN
            UPDATE contacts.contacts SET email_count=email_count-1 WHERE id=OLD.contact_id;
          ELSE
            UPDATE contacts.contacts SET phone_count=phone_count-1 WHERE id=OLD.contact_id;
          END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          IF TG_TABLE_NAME = 'contact_emails' THEN
            UPDATE contacts.contacts SET email_count=email_count+1 WHERE id=NEW.contact_id;
          ELSE
            UPDATE contacts.contacts SET phone_count=phone_count+1 WHERE id=NEW.contact_id;
          END IF;
        END IF;
        RETURN NULL;
      END $$`.simple();
    for (const table of ["contacts.contact_emails", "contacts.contact_phones"]) {
      await replaceTrigger(
        tx,
        table,
        "directory_counts",
        `CREATE TRIGGER directory_counts AFTER INSERT OR DELETE OR UPDATE OF contact_id ON ${table} FOR EACH ROW EXECUTE FUNCTION contacts.count_directory_values()`,
      );
    }
  });
};

export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS contacts`.simple();
  await ensureShortIdSchema();
  console.log("  ✓ contacts schema");

  console.log("  ✓ contacts.books table");

  await sql`
    CREATE TABLE IF NOT EXISTS contacts.book_access (
      book_id UUID NOT NULL REFERENCES contacts.books(id) ON DELETE CASCADE,
      access_id UUID NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (book_id, access_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_book_access_access
    ON contacts.book_access(access_id)
  `.simple();
  console.log("  ✓ contacts.book_access table");

  // A second replica can start while the first is building the directory indexes. On a
  // current schema it must not request a conflicting table lock just to find nothing to do.
  await addColumns(sql, "contacts.contacts", {
    memo: "TEXT",
    parent_contact_id: "UUID NULL REFERENCES contacts.contacts(id) ON DELETE SET NULL",
    salutation: "TEXT",
    pronouns: "TEXT",
    preferred_language: "TEXT",
  });
  await createIndexes(sql, "contacts.contacts", [
    { name: "idx_contacts_contacts_book", definition: "(book_id)" },
    { name: "idx_contacts_contacts_book_label", definition: "(book_id, label)" },
    { name: "idx_contacts_contacts_vat_id", definition: "(vat_id) WHERE vat_id IS NOT NULL" },
    { name: "idx_contacts_contacts_parent", definition: "(parent_contact_id) WHERE parent_contact_id IS NOT NULL" },
  ]);
  await sql`CREATE TABLE IF NOT EXISTS contacts.photos (
    id UUID PRIMARY KEY,
    contact_id UUID UNIQUE REFERENCES contacts.contacts(id) ON DELETE SET NULL,
    unlinked_at TIMESTAMPTZ
  )`.simple();
  await createIndexes(sql, "contacts.photos", [
    { name: "idx_contacts_photos_unlinked", definition: "(unlinked_at,id) WHERE contact_id IS NULL" },
  ]);
  console.log("  ✓ contacts.contacts table");

  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_emails (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
      label TEXT,
      email TEXT NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (contact_id, position)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_emails_contact
    ON contacts.contact_emails(contact_id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_emails_normalized
    ON contacts.contact_emails(LOWER(BTRIM(email)), contact_id)
  `.simple();
  console.log("  ✓ contacts.contact_emails table");

  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_phones (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
      label TEXT,
      phone TEXT NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (contact_id, position)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_phones_contact
    ON contacts.contact_phones(contact_id)
  `.simple();
  await installDirectoryCounts();
  console.log("  ✓ contacts.contact_phones table");

  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_addresses (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
      label TEXT,
      recipient_name TEXT,
      company_name TEXT,
      line1 TEXT NOT NULL,
      line2 TEXT,
      postal_code TEXT NOT NULL,
      city TEXT NOT NULL,
      state_region TEXT,
      country_code CHAR(2) NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (contact_id, position)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_addresses_contact
    ON contacts.contact_addresses(contact_id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_addresses_postal
    ON contacts.contact_addresses(postal_code, city)
  `.simple();
  // Location of the address text in geo_hash: found (point and provenance) or not found (point null).
  // A changed address never matches its old hash, so it is looked up again.
  await sql`
    ALTER TABLE contacts.contact_addresses
      ADD COLUMN IF NOT EXISTS geo_hash TEXT,
      ADD COLUMN IF NOT EXISTS geo_lat DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS geo_lon DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS geo_provenance JSONB,
      ADD COLUMN IF NOT EXISTS geo_checked_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS geo_lookup_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS geo_lookup_hash TEXT
  `.simple();
  console.log("  ✓ contacts.contact_addresses table");

  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_notes_contact_created
    ON contacts.contact_notes(contact_id, created_at DESC)
  `.simple();
  console.log("  ✓ contacts.contact_notes table");

  // Tags scoped per book — vocabulary stays separated between e.g. customers
  // and suppliers. Junction is composite PK (one row per tag per contact).
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_tags_book
    ON contacts.tags(book_id)
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_tag_assignments (
      contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
      tag_id UUID NOT NULL REFERENCES contacts.tags(id) ON DELETE CASCADE,
      PRIMARY KEY (contact_id, tag_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_tag_assignments_tag
    ON contacts.contact_tag_assignments(tag_id)
  `.simple();
  console.log("  ✓ contacts.tags + contact_tag_assignments tables");

  // Multiple websites per contact (label + url) replace the legacy single
  // `website` column. Schema break — no data carried over since the feature
  // was not in production use.
  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_websites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
      label TEXT,
      url TEXT NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (contact_id, position)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_websites_contact
    ON contacts.contact_websites(contact_id)
  `.simple();
  // The notes timeline and the website list replaced these single-value columns.
  const legacy = await sql`SELECT 1 FROM pg_attribute WHERE attrelid='contacts.contacts'::regclass
    AND attname IN ('note','website') AND NOT attisdropped LIMIT 1`;
  if (legacy.length) {
    await withTableLock(sql, "contacts.contacts", async (tx) => {
      await tx`ALTER TABLE contacts.contacts DROP COLUMN IF EXISTS note, DROP COLUMN IF EXISTS website`.simple();
    });
  }
  console.log("  ✓ contacts.contact_websites table");

  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_bank_accounts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      contact_id UUID NOT NULL REFERENCES contacts.contacts(id) ON DELETE CASCADE,
      label TEXT,
      account_holder_name TEXT NOT NULL,
      iban TEXT NOT NULL,
      bic TEXT,
      bank_name TEXT,
      note TEXT,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (contact_id, position)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_bank_accounts_contact
    ON contacts.contact_bank_accounts(contact_id)
  `.simple();
  console.log("  ✓ contacts.contact_bank_accounts table");

  // Favorites are personal UI state. `book_id` remains text for compatibility
  // with the existing table shape, but Contacts now stores only book UUIDs.
  await sql`
    CREATE TABLE IF NOT EXISTS contacts.contact_favorites (
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      book_id TEXT NOT NULL,
      contact_id UUID NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, book_id, contact_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_favorites_user_created
    ON contacts.contact_favorites(user_id, created_at DESC)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_contact_favorites_book_contact
    ON contacts.contact_favorites(book_id, contact_id)
  `.simple();
  console.log("  ✓ contacts.contact_favorites table");

  // Who wrote a note for its author. The ID stays after the account is deleted, so its name can still be shown.
  await addColumns(sql, "contacts.contact_notes", { author_service_account_id: "UUID" });

  await sql`
    CREATE TABLE IF NOT EXISTS contacts.capability_action_results (
      actor_key TEXT NOT NULL,
      action_id TEXT NOT NULL,
      idempotency_key_hash TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      -- Keep replay records even when a user later deletes the created contact.
      contact_id UUID NOT NULL,
      result_label TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (actor_key, action_id, idempotency_key_hash)
    )
  `.simple();
  await sql`
    ALTER TABLE contacts.capability_action_results
    ADD COLUMN IF NOT EXISTS result_label TEXT
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_contacts_capability_action_results_created
    ON contacts.capability_action_results(created_at)
  `.simple();
  console.log("  ✓ contacts.capability_action_results table");

  // The former virtual IPA book was never durable Contacts data. Remove only
  // its stale personal UI references; auth-owned users remain untouched.
  await sql`DELETE FROM contacts.contact_favorites WHERE book_id = 'system'`.simple();

  // The directory also works while a large existing address book is indexed beside live writes.
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`.simple();
  void buildConcurrentIndexesInBackground(directoryIndexes, { log: logger("contacts:migrate"), purpose: "contact directory" });
};
