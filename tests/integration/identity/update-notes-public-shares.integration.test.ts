// The query in the update notes that finds the public shares above View. The key of an object could write through them
// before the update, and only reads through them afterwards.

import { afterAll, expect, test } from "bun:test";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import type { PermissionLevel } from "../../../packages/cloud/src/server";
import { suiteFor, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const notes = new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url);

suiteFor(
  "database",
  "valkey",
  "nats",
)("the public shares that the update notes look for", () => {
  test("every one above View is in the list, with the name of its object, and no other share", async () => {
    const database = await useMigratedDatabase("public_shares");
    afterAll(() => database.drop());
    const query = /```sql\n(SELECT share\.permission[^`]*)```/.exec(await Bun.file(notes).text())?.[1];
    if (!query) throw new Error("The update notes have no query for public shares");

    const share = async (level: PermissionLevel, signedIn = false) => {
      const [access] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access (authenticated_only, permission) VALUES (${signedIn}, ${level}) RETURNING id`;
      return access!.id;
    };
    const [book] = await sql<{ id: string }[]>`INSERT INTO contacts.books (name, short_id) VALUES ('Suppliers', 'Public') RETURNING id`;
    const edit = await share("write");
    for (const id of [edit, await share("read"), await share("write", true)])
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${book!.id}::uuid, ${id}::uuid)`;
    // The dialog of a base offers no public share, but its API accepts one.
    const [base] = await sql<{ id: string }[]>`INSERT INTO grids.bases (name) VALUES ('Stock') RETURNING id`;
    const manage = await share("admin");
    await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${base!.id}::uuid, ${manage}::uuid)`;
    const elsewhere = await share("admin");

    const listed = await sql.unsafe<object[]>(query);
    expect(listed.map((row) => ({ ...row }))).toEqual([
      { permission: "write", app: "Contacts", name: "Suppliers", share_id: edit },
      { permission: "admin", app: "Grids", name: "Stock", share_id: manage },
      { permission: "admin", app: null, name: null, share_id: elsewhere },
    ]);

    // An operator removes the line of every application that never ran: each one alone, and all but one.
    const lines = query.split("\n");
    const appLines = lines.flatMap((line) => /^ *UNION ALL SELECT '(\w+)'/.exec(line)?.[1] ?? []);
    expect(appLines).toEqual(["Contacts", "Grids", "Notebooks", "Pulse", "Spaces", "Venue"]);
    const expected = { [edit]: "Contacts", [manage]: "Grids", [elsewhere]: null };
    for (const kept of appLines.flatMap((app) => [appLines.filter((other) => other !== app), [app]])) {
      const shorter = lines.filter((line) => !appLines.some((app) => !kept.includes(app) && line.includes(`SELECT '${app}'`)));
      const rows = await sql.unsafe<{ share_id: string; app: string | null }[]>(shorter.join("\n"));
      expect(Object.fromEntries(rows.map((row) => [row.share_id, row.app])), `with ${kept.join(", ")}`).toEqual(
        Object.fromEntries(Object.entries(expected).map(([id, app]) => [id, app && kept.includes(app) ? app : null])),
      );
    }
  });
});
