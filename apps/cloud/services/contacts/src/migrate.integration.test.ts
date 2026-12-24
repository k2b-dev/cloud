import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { fillDirectoryCounts } from "./directory-counts";
import { newShortId } from "./lib/short-id";
import { migrate } from "./migrate";

const suite = databaseSuite();

suite("Contacts short-ID migration", () => {
  let db: SQL;
  let disposable: Awaited<ReturnType<typeof useMigratedDatabase>>;

  beforeAll(async () => {
    // Keep Core’s identity and logging tables for the background index builds. Each test starts without Contacts.
    disposable = await useMigratedDatabase("contacts_migrate");
    db = new SQL(disposable.url);
  });

  beforeEach(async () => {
    await db`DROP SCHEMA IF EXISTS contacts CASCADE`.simple();
  });

  afterEach(async () => {
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
  });

  afterAll(async () => {
    await db?.close();
    await disposable?.drop();
  });

  test("creates required short IDs with format checks and unique indexes and is idempotent", async () => {
    await migrate();
    const columns = await db<{ table_name: string; is_nullable: string }[]>`
      SELECT table_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'contacts' AND column_name = 'short_id'
      ORDER BY table_name
    `;
    expect(columns).toEqual([
      { table_name: "books", is_nullable: "NO" },
      { table_name: "contact_notes", is_nullable: "NO" },
      { table_name: "contacts", is_nullable: "NO" },
      { table_name: "tags", is_nullable: "NO" },
    ]);
    const constraints = await db<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE connamespace = 'contacts'::regnamespace
        AND conname IN ('contacts_books_short_id_format', 'contacts_contacts_short_id_format',
          'contacts_tags_short_id_format', 'contacts_notes_short_id_format')
        AND contype = 'c' AND convalidated
      ORDER BY conname
    `;
    expect(constraints.map((row) => row.conname)).toEqual([
      "contacts_books_short_id_format",
      "contacts_contacts_short_id_format",
      "contacts_notes_short_id_format",
      "contacts_tags_short_id_format",
    ]);
    const indexes = await db<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
      WHERE c.relnamespace = 'contacts'::regnamespace
        AND c.relname IN ('idx_contacts_books_short_id', 'idx_contacts_contacts_short_id',
          'idx_contacts_tags_short_id', 'idx_contacts_notes_short_id')
        AND i.indisunique AND i.indisvalid
      ORDER BY c.relname
    `;
    expect(indexes.map((row) => row.relname)).toEqual([
      "idx_contacts_books_short_id",
      "idx_contacts_contacts_short_id",
      "idx_contacts_notes_short_id",
      "idx_contacts_tags_short_id",
    ]);
    await expect(Promise.resolve(db`INSERT INTO contacts.books (name, short_id) VALUES ('Null ID', NULL)`)).rejects.toMatchObject({
      errno: "23502",
    });
    await expect(Promise.resolve(db`INSERT INTO contacts.books (name, short_id) VALUES ('Malformed ID', 'bad!')`)).rejects.toMatchObject({
      errno: "23514",
      constraint: "contacts_books_short_id_format",
    });
    await migrate();
  });

  test("the directory indexes become valid and a restart leaves them in place", async () => {
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    const indexes = () => db<{ relname: string; oid: number; indisvalid: boolean }[]>`
      SELECT c.relname, c.oid, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
      WHERE (i.indrelid='contacts.contacts'::regclass
        AND c.relname IN ('idx_contacts_book_companies', 'idx_contacts_book_directory', 'idx_contacts_book_directory_company',
          'idx_contacts_book_directory_created', 'idx_contacts_book_directory_updated', 'idx_contacts_search_trgm',
          'idx_contacts_without_email', 'idx_contacts_without_phone', 'idx_contacts_directory_pending'))
        OR (i.indrelid='contacts.contact_emails'::regclass AND c.relname='idx_contacts_email_trgm')
        OR (i.indrelid='contacts.contact_phones'::regclass AND c.relname='idx_contacts_phone_trgm')
        OR (i.indrelid='contacts.contact_addresses'::regclass AND c.relname='idx_contacts_address_trgm')
      ORDER BY c.relname`;
    const initial = await indexes();
    expect(initial).toHaveLength(12);
    expect(initial.every((index) => index.indisvalid)).toBeTrue();
    // A restart while a writer holds its transaction must skip DDL on the contacts table.
    await db.begin(async (tx) => {
      await tx`LOCK TABLE contacts.contacts IN ROW EXCLUSIVE MODE`.simple();
      await migrate();
    });
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    expect(await indexes()).toEqual(initial);
  });

  test("email and phone counts follow removal, reassignment, rollback and old records without changing contact versions", async () => {
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    await db`INSERT INTO contacts.books (name,short_id) VALUES ('Book','Book01')`;
    await db`INSERT INTO contacts.contacts (book_id,short_id)
      SELECT b.id,code FROM contacts.books b CROSS JOIN (VALUES ('First1'),('Other2')) AS codes(code)`;
    const [one, two] = await db<{ id: string }[]>`SELECT id FROM contacts.contacts ORDER BY short_id`;
    if (!one || !two) throw new Error("Missing contacts");
    const counts = () => db<{ email_count: number | null; phone_count: number | null }[]>`
      SELECT email_count,phone_count FROM contacts.contacts ORDER BY short_id`;
    const versions = () => db`SELECT id,updated_at FROM contacts.contacts ORDER BY id`;
    const before = await versions();
    await db`INSERT INTO contacts.contact_emails(contact_id,email,position)
      VALUES (${one.id},'one@example.org',0),(${one.id},'two@example.org',1)`;
    await db`INSERT INTO contacts.contact_phones(contact_id,phone) VALUES (${two.id},'123')`;
    expect(await counts()).toEqual([
      { email_count: 2, phone_count: 0 },
      { email_count: 0, phone_count: 1 },
    ]);
    await db`UPDATE contacts.contact_emails SET contact_id=${two.id} WHERE position=1`;
    await db`DELETE FROM contacts.contact_emails WHERE position=0`;
    await expect(
      db.begin(async (tx) => {
        await tx`DELETE FROM contacts.contact_phones`;
        throw new Error("cancel");
      }),
    ).rejects.toThrow("cancel");
    const empty = { email_count: 0, phone_count: 0 };
    const expected = [empty, { email_count: 1, phone_count: 1 }];
    expect(await counts()).toEqual(expected);
    // Simulate an upgrade in place. Old contacts stay readable while a writer holds one.
    await db`ALTER TABLE contacts.contacts DROP COLUMN email_count CASCADE, DROP COLUMN phone_count CASCADE`.simple();
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    await db.begin(async (tx) => {
      await tx`SELECT id FROM contacts.contacts WHERE id=${two.id} FOR UPDATE`;
      expect(await fillDirectoryCounts(db)).toBeFalse();
      expect(await counts()).toEqual([empty, { email_count: null, phone_count: null }]);
    });
    expect(await fillDirectoryCounts(db)).toBeTrue();
    expect(await counts()).toEqual(expected);
    expect(await versions()).toEqual(before);
    await db`DELETE FROM contacts.contacts WHERE id=${two.id}`;
    expect(await counts()).toEqual([empty]);
  });

  test("two workers finish multiple batches while an older replica changes a pending contact", async () => {
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    await db`INSERT INTO contacts.books (name,short_id) VALUES ('Book','Book01')`;
    await db`INSERT INTO contacts.contacts (book_id,short_id,email_count,phone_count)
      SELECT b.id,lpad(n::text,6,'0'),NULL,NULL FROM contacts.books b CROSS JOIN generate_series(1,1001) n`;
    await db.begin(async (tx) => {
      await tx`INSERT INTO contacts.contact_emails(contact_id,email)
        SELECT id,'pending@example.org' FROM contacts.contacts WHERE short_id='000001'`;
      expect(await Promise.all([fillDirectoryCounts(db), fillDirectoryCounts(db)])).toEqual([false, false]);
    });
    expect(await fillDirectoryCounts(db)).toBeTrue();
    const [totals] = await db`SELECT count(*)::int AS ready, sum(email_count)::int AS emails FROM contacts.contacts
      WHERE email_count IS NOT NULL AND phone_count=0`;
    expect(totals).toEqual({ ready: 1001, emails: 1 });
  });

  test("leaves finalized rows and their short IDs unchanged on startup", async () => {
    await migrate();
    const [book] = await db<{ id: string }[]>`
      INSERT INTO contacts.books (name, short_id) VALUES ('Book', ${newShortId()}) RETURNING id
    `;
    if (!book) throw new Error("Missing book fixture");
    const [contact] = await db<{ id: string }[]>`
      INSERT INTO contacts.contacts (book_id, short_id) VALUES (${book.id}, ${newShortId()}) RETURNING id
    `;
    if (!contact) throw new Error("Missing contact fixture");
    await db`
      INSERT INTO contacts.tags (book_id, name, color, short_id)
      VALUES (${book.id}, 'Tag', '#112233', ${newShortId()})
    `;
    await db`
      INSERT INTO contacts.contact_notes (contact_id, author_display_name, content, short_id)
      VALUES (${contact.id}, 'Author', 'Note', ${newShortId()})
    `;
    const snapshot = () => db<{ resource: string; id: string; short_id: string; xmin: string }[]>`
      SELECT 'book' AS resource, id, short_id, xmin::text FROM contacts.books
      UNION ALL SELECT 'contact', id, short_id, xmin::text FROM contacts.contacts
      UNION ALL SELECT 'tag', id, short_id, xmin::text FROM contacts.tags
      UNION ALL SELECT 'note', id, short_id, xmin::text FROM contacts.contact_notes
      ORDER BY resource, id
    `;
    const before = await snapshot();
    expect(before).toHaveLength(4);
    await migrate();
    expect(await snapshot()).toEqual(before);
  });

  test("refuses nullable short IDs without changing the schema or filling NULL rows", async () => {
    await migrate();
    await db`ALTER TABLE contacts.tags ALTER COLUMN short_id DROP NOT NULL`.simple();
    const [book] = await db<{ id: string }[]>`
      INSERT INTO contacts.books (name, short_id) VALUES ('Book', ${newShortId()}) RETURNING id
    `;
    if (!book) throw new Error("Missing book fixture");
    await db`INSERT INTO contacts.tags (book_id, name, color, short_id) VALUES (${book.id}, 'Unfinished', '#112233', NULL)`;
    await expect(migrate()).rejects.toThrow(/v0\.45\.0/);
    await expect(migrate()).rejects.toThrow(/short IDs/);
    const [column] = await db<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'contacts' AND table_name = 'tags' AND column_name = 'short_id'
    `;
    expect(column?.is_nullable).toBe("YES");
    const tags = await db<{ short_id: string | null }[]>`SELECT short_id FROM contacts.tags`;
    expect(tags).toEqual([{ short_id: null }]);
  });

  test.each([
    ["missing table", "DROP TABLE contacts.contact_notes"],
    ["missing column", "ALTER TABLE contacts.tags DROP COLUMN short_id"],
    ["missing index", "DROP INDEX contacts.idx_contacts_tags_short_id"],
    ["missing constraint", "ALTER TABLE contacts.tags DROP CONSTRAINT contacts_tags_short_id_format"],
  ])("refuses an unfinished schema with a %s", async (_state, change) => {
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    await db.unsafe(change).simple();
    // A later migration would re-add this column if the guard did not run first.
    await db`ALTER TABLE contacts.contacts DROP COLUMN salutation`.simple();
    await expect(migrate()).rejects.toThrow(/short IDs/);
    const [column] = await db<{ exists: boolean }[]>`
      SELECT EXISTS (SELECT FROM information_schema.columns
        WHERE table_schema = 'contacts' AND table_name = 'contacts' AND column_name = 'salutation') AS exists
    `;
    expect(column?.exists).toBe(false);
  });

  test("refuses the pre-short-ID baseline without adding columns or tables", async () => {
    await db`
      CREATE SCHEMA contacts;
      CREATE TABLE contacts.books (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      INSERT INTO contacts.books (name) VALUES ('Baseline book')
    `.simple();
    await expect(migrate()).rejects.toThrow(/v0\.45\.0/);
    await expect(migrate()).rejects.toThrow(/short IDs/);
    const columns = await db<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'contacts' AND table_name = 'books' AND column_name = 'short_id'
    `;
    expect(columns).toHaveLength(0);
    const tables = await db<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'contacts' ORDER BY table_name
    `;
    expect(tables).toEqual([{ table_name: "books" }]);
    const books = await db<{ name: string }[]>`SELECT name FROM contacts.books`;
    expect(books).toEqual([{ name: "Baseline book" }]);
  });
});
