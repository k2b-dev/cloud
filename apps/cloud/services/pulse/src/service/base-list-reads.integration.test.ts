import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

const database = testInfra.database ? await useMigratedDatabase("pulse_base_reads") : undefined;
const { otherPeoplesEntries } = await import("../../../../../../scripts/fixtures/access-plans");
const { accessScopeFor, hasBaseAdminRecipient, listBaseIdsVisibleTo } = await import("./access-control");
const { baseNav } = await import("./base-nav");
const { adminFixtureIdentity } = await import("../store/admin-identity.test-fixture");
setDefaultTimeout(60_000);
afterAll(() => database?.drop());

databaseSuite()("What the lists of Pulse read", () => {
  test("only the entries that lead to the reader, however many other people have", async () => {
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile) VALUES (${crypto.randomUUID()}, 'local', 'user') RETURNING id`;
    const bases = await sql<{ id: string }[]>`
      INSERT INTO pulse.bases (short_id, name) SELECT lpad(to_hex(n), 6, '0'), 'Base ' || n FROM generate_series(1, 1000) n RETURNING id`;
    const [entry] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${person!.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${bases[7]!.id}::uuid, ${entry!.id}::uuid)`;

    const identity = adminFixtureIdentity(person!.id, false);
    const scope = accessScopeFor(identity.actor, identity.accessSubject);
    if (!scope.ok) throw new Error("Missing access scope");
    const others = await otherPeoplesEntries();
    try {
      await others.share({ table: "pulse.base_access", column: "base_id", ids: bases.map((base) => base.id) });
      expect(await others.wholeReads(() => listBaseIdsVisibleTo(scope.data))).toEqual([]);
      expect(await others.wholeReads(() => baseNav(scope.data))).toEqual([]);
      expect(await others.wholeReads(() => hasBaseAdminRecipient(person!.id))).toEqual([]);
      expect(await listBaseIdsVisibleTo(scope.data)).toEqual([bases[7]!.id]);
    } finally {
      await others.close();
    }
  });
});
