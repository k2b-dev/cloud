import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";

const database = testInfra.database ? await useMigratedDatabase("venue_reads") : undefined;
const { otherPeoplesEntries } = await import("../../../../../scripts/fixtures/access-plans");
const { testUser } = await import("./permissions.test-fixture");
const { venueService } = await import("./service");
setDefaultTimeout(60_000);
afterAll(() => database?.drop());

databaseSuite()("What the list of Venue reads", () => {
  test("only the entries that lead to the reader, however many other people have", async () => {
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile) VALUES (${crypto.randomUUID()}, 'local', 'user') RETURNING id`;
    const venues = await sql<{ id: string }[]>`
      INSERT INTO venue.venues (short_id, name, slug) SELECT lpad(to_hex(n), 6, '0'), 'Venue ' || n, 'venue-' || n FROM generate_series(1, 1000) n
      RETURNING id`;
    const [entry] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${person!.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venues[7]!.id}::uuid, ${entry!.id}::uuid)`;

    const list = () => venueService.venues.list(testUser(person!.id, "reads"), { limit: 50 });
    const others = await otherPeoplesEntries();
    try {
      await others.share({ table: "venue.venue_access", column: "venue_id", ids: venues.map((venue) => venue.id) });
      expect(await others.wholeReads(list)).toEqual([]);
      expect((await list()).map((venue) => venue.name)).toEqual(["Venue 8"]);
    } finally {
      await others.close();
    }
  });
});
