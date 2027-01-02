// The query in the update notes that finds the accounts whose object is gone or in the trash. Their keys end when their
// application takes over its accounts.

import { afterAll, expect, test } from "bun:test";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { suiteFor, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

type Row = {
  application: string;
  type: string;
  object: string;
  account_id: string;
  name: string;
  valid_keys: number;
  last_used: Date | null;
};

const notes = new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url);

suiteFor(
  "database",
  "valkey",
  "nats",
)("the accounts of missing objects that the update notes look for", () => {
  test("every one of an application of Cloud is in the list, with its valid keys, and no account of a living object", async () => {
    const database = await useMigratedDatabase("missing_objects");
    afterAll(() => database.drop());
    const query = /```sql\n(SELECT account\.app_id AS application[^`]*)```/.exec(await Bun.file(notes).text())?.[1];
    if (!query) throw new Error("The update notes have no query for accounts of missing objects");

    let count = 0;
    const shortId = () => `Miss${String(++count).padStart(2, "0")}`;
    const idOf = async (rows: Promise<{ id: string }[]>) => (await rows)[0]!.id;
    const base = (deleting: boolean) =>
      idOf(sql`INSERT INTO pulse.bases (short_id, name, deletion_started_at)
        VALUES (${shortId()}, 'Plant', ${deleting ? new Date("2026-05-01T08:00:00Z") : null}) RETURNING id`);
    const source = async (baseId: string, deleted: boolean) =>
      idOf(sql`INSERT INTO pulse.sources (short_id, base_id, kind, name, deleted)
        VALUES (${shortId()}, ${baseId}::uuid, 'http_ingest', 'Station', ${deleted}) RETURNING short_id AS id`);
    const trashed = new Date("2026-05-02T08:00:00Z");
    const plant = await base(false);
    /** By application: its type of object, one that is there, and those that are gone, in the trash or about to be deleted. */
    const objects: Record<string, { type: string; living: string; missing: string[] }> = {
      contacts: {
        type: "contact_book",
        living: await idOf(sql`INSERT INTO contacts.books (name, short_id) VALUES ('Suppliers', ${shortId()}) RETURNING id`),
        missing: [crypto.randomUUID()],
      },
      grids: {
        type: "base",
        living: await idOf(sql`INSERT INTO grids.bases (name) VALUES ('Stock') RETURNING id`),
        missing: [
          crypto.randomUUID(),
          await idOf(sql`INSERT INTO grids.bases (name, deleted_at) VALUES ('Old stock', ${trashed}) RETURNING id`),
        ],
      },
      mail: {
        type: "mailbox",
        living: await idOf(sql`INSERT INTO mail.mailboxes (short_id, name) VALUES (${shortId()}, 'Office') RETURNING id`),
        missing: [
          crypto.randomUUID(),
          await idOf(
            sql`INSERT INTO mail.mailboxes (short_id, name, deleted_at) VALUES (${shortId()}, 'Old office', ${trashed}) RETURNING id`,
          ),
        ],
      },
      notebooks: {
        type: "notebook",
        living: await idOf(sql`INSERT INTO notebooks.notebooks (short_id, name) VALUES (${shortId()}, 'Handbook') RETURNING id`),
        missing: [crypto.randomUUID()],
      },
      pulse: {
        type: "pulse_source",
        living: await source(plant, false),
        missing: ["Gone01", await source(plant, true), await source(await base(true), false)],
      },
      spaces: {
        type: "space",
        living: await idOf(sql`INSERT INTO spaces.spaces (short_id, name) VALUES (${shortId()}, 'Project') RETURNING id`),
        missing: [crypto.randomUUID()],
      },
      venue: {
        type: "venue",
        living: await idOf(sql`INSERT INTO venue.venues (short_id, slug, name) VALUES (${shortId()}, 'hall', 'Hall') RETURNING id`),
        missing: [crypto.randomUUID()],
      },
    };
    const account = (app: string, type: string, object: string) =>
      idOf(sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Old keys', 'resource_bound', ${app}, ${type}, ${object}) RETURNING id`);
    const expected: Pick<Row, "application" | "type" | "object" | "account_id">[] = [];
    // Notebooks also knows the public ID, and a UUID in capitals is the same ID. In other letters a public ID is another one.
    await sql`INSERT INTO notebooks.notebooks (short_id, name) VALUES ('hArb28', 'Archive')`;
    for (const object of ["hArb28", objects.notebooks!.living.toUpperCase()]) await account("notebooks", "notebook", object);
    objects.notebooks!.missing.push("HARB28", crypto.randomUUID().toUpperCase());
    for (const [application, { type, living, missing }] of Object.entries(objects)) {
      await account(application, type, living);
      for (const object of missing) expected.push({ application, type, object, account_id: await account(application, type, object) });
    }
    // A UUID in capitals is the same ID, and Venue also knows the public ID. In other letters that one is another ID.
    const [hall] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO venue.venues (short_id, slug, name) VALUES ('hArb27', 'harbour', 'Harbour') RETURNING id::text, short_id`;
    const spellings = [hall!.id.toUpperCase(), hall!.short_id];
    for (const object of spellings) await account("venue", "venue", object);
    await account("spaces", "space", objects.spaces!.living.toUpperCase());
    // The same holds for Contacts.
    const [members] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO contacts.books (name, short_id) VALUES ('Members', 'mEmb27') RETURNING id::text, short_id`;
    for (const object of [members!.id.toUpperCase(), members!.short_id]) await account("contacts", "contact_book", object);
    const otherLetters = { application: "contacts", type: "contact_book", object: members!.short_id.toUpperCase() };
    expected.push({ ...otherLetters, account_id: await account("contacts", "contact_book", otherLetters.object) });
    for (const object of [crypto.randomUUID().toUpperCase(), hall!.short_id.toUpperCase()])
      expected.push({ application: "venue", type: "venue", object, account_id: await account("venue", "venue", object) });
    // An account of a source that is gone is in the list, also if a base has the same public ID.
    const [twin] = await sql<{ short_id: string }[]>`INSERT INTO pulse.bases (short_id, name) VALUES ('tWin27', 'Twin') RETURNING short_id`;
    await account("pulse", "pulse_base", twin!.short_id);
    const gone = { application: "pulse", type: "pulse_source", object: twin!.short_id };
    expected.push({ ...gone, account_id: await account("pulse", gone.type, gone.object) });
    // The metrics are no object that can be deleted, and of an application from elsewhere the query knows nothing.
    await account("gateway-ops", "metrics", "cloud");
    await account("inventory", "item", "item-1");
    const [first] = expected;
    for (const [name, status, expires, used] of [
      ["Import", "active", null, "2026-05-03T08:00:00Z"],
      ["Backup", "active", null, null],
      ["Expired", "active", "2001-02-03T04:05:00Z", "2026-05-04T08:00:00Z"],
      ["Revoked", "revoked", null, "2026-05-05T08:00:00Z"],
    ] as const)
      await sql`INSERT INTO auth.service_account_credentials
          (service_account_id, name, kind, token_prefix, secret_hash, scopes, status, revoked_at, expires_at, last_used_at)
        VALUES (${first!.account_id}::uuid, ${name}, 'api_token', ${`missing-${name}`}, 'sha256:x', '{read}', ${status},
          ${status === "revoked" ? used : null}::timestamptz, ${expires}::timestamptz, ${used}::timestamptz)`;

    const listed = (await sql.unsafe<Row[]>(query)).map((row) => ({ ...row }));
    const facts = ({ application, type, object, account_id }: Row) => ({ application, type, object, account_id });
    expect(listed).toHaveLength(expected.length);
    expect(listed.map(facts)).toEqual(expect.arrayContaining(expected));
    expect(listed.find((row) => row.account_id === first!.account_id)).toMatchObject({
      name: "Old keys",
      valid_keys: 2,
      last_used: new Date("2026-05-03T08:00:00Z"),
    });
    expect(
      listed.filter((row) => row.account_id !== first!.account_id).every((row) => row.valid_keys === 0 && row.last_used === null),
    ).toBe(true);

    // An operator removes every line of an application that never ran, which then has no accounts either.
    const lines = query.split("\n");
    const apps = [...new Set(lines.flatMap((line) => /^ *UNION ALL SELECT '(\w+)'/.exec(line)?.[1] ?? []))];
    expect(apps).toEqual(Object.keys(objects));
    for (const removed of apps) {
      const rows = await sql.unsafe<Row[]>(lines.filter((line) => !line.includes(`SELECT '${removed}'`)).join("\n"));
      expect(
        rows
          .filter((row) => row.application !== removed)
          .map((row) => row.account_id)
          .sort(),
      ).toEqual(
        expected
          .filter((row) => row.application !== removed)
          .map((row) => row.account_id)
          .sort(),
      );
    }
  });
});
