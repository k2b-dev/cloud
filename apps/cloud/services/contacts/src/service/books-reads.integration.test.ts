import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

const database = testInfra.database ? await useMigratedDatabase("contacts_books_reads") : undefined;
const { otherPeoplesEntries } = await import("../../../../../../scripts/fixtures/access-plans");
const { findReadableByName, list, listPage } = await import("./books");
const { search } = await import("./contacts");
setDefaultTimeout(60_000);
afterAll(() => database?.drop());

databaseSuite()("What the lists of Contacts read", () => {
  test("only the entries that lead to the reader, however many other people have", async () => {
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile) VALUES (${crypto.randomUUID()}, 'local', 'user') RETURNING id`;
    const books = await sql<{ id: string }[]>`
      INSERT INTO contacts.books (short_id, name) SELECT lpad(to_hex(n), 6, '0'), 'Book ' || n FROM generate_series(1, 1000) n RETURNING id`;
    await sql`INSERT INTO contacts.contacts (book_id, short_id, label, last_name)
      SELECT id, short_id, 'Contact', 'Lind' FROM contacts.books`;
    const [entry] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${person!.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${books[7]!.id}::uuid, ${entry!.id}::uuid)`;

    const reader = { subject: { type: "user" as const, userId: person!.id }, boundBookId: null };
    const others = await otherPeoplesEntries();
    try {
      await others.share({ table: "contacts.book_access", column: "book_id", ids: books.map((book) => book.id) });
      expect(await others.wholeReads(() => list(reader))).toEqual([]);
      expect(await others.wholeReads(() => listPage(reader))).toEqual([]);
      expect(await others.wholeReads(() => findReadableByName({ ...reader, name: "Book 8", limit: 2 }))).toEqual([]);
      expect(await others.wholeReads(() => search({ ...reader, filter: { query: "Lind" } }))).toEqual([]);
      expect((await list(reader)).map((book) => book.id)).toEqual([books[7]!.id]);
    } finally {
      await others.close();
    }
  });
});
