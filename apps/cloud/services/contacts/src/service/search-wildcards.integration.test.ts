import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import { migrate } from "../migrate";
import { adminSummary, listAdmin } from "./books";
import { list } from "./contacts";

// A search reads %, _ and \ as text (#6030): "50%" finds what is named with it, not everything that goes on after 50.
const suite = suiteFor("database", "nats", "valkey");
const token = crypto.randomUUID();
const names = [`${token} 50% done`, `${token} 50 done`, `${token} 5x0 done`];
const bookIds = names.map(() => crypto.randomUUID());

const expectTextMatches = async (found: (search: string) => Promise<string[]>) => {
  expect(await found(`${token} 50%`)).toEqual([`${token} 50% done`]);
  expect(await found(`${token} 5_0`)).toEqual([]);
  expect(await found(`${token} 50\\`)).toEqual([]);
  expect(await found(`${token} 50`)).toEqual([`${token} 50 done`, `${token} 50% done`]);
};

suite("Contacts search wildcards", () => {
  beforeAll(async () => {
    await migrate();
    for (const [index, name] of names.entries()) {
      await sql`INSERT INTO contacts.books (id, short_id, name) VALUES (${bookIds[index]!}::uuid, ${testShortId()}, ${name})`;
      await sql`INSERT INTO contacts.contacts (book_id, short_id, first_name) VALUES (${bookIds[0]!}::uuid, ${testShortId()}, ${name})`;
    }
  }, 30_000);
  afterAll(async () => {
    await sql`DELETE FROM contacts.books WHERE id = ANY(${toPgUuidArray(bookIds)}::uuid[])`;
  });

  test("a contact search reads %, _ and \\ as text, not as wildcards", async () => {
    await expectTextMatches(async (query) =>
      (await list({ bookId: bookIds[0]!, filter: { query }, pagination: { page: 1, perPage: 10 } })).items
        .map((contact) => contact.firstName ?? "")
        .sort(),
    );
  });

  test("the address book administration search reads %, _ and \\ as text", async () => {
    await expectTextMatches(async (search) =>
      (await listAdmin({ search, pagination: { limit: 10, offset: 0 } })).items.map((book) => book.name).sort(),
    );
    expect((await adminSummary({ search: `${token} 50%` })).total).toBe(1);
    expect((await adminSummary({ search: `${token} 5_0` })).total).toBe(0);
  });
});
