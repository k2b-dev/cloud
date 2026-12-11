import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../scripts/fixtures/test-infra";
import "../../../scripts/fixtures/authorization-preload";
import { testShortId } from "../../../scripts/fixtures/test-short-id";
import { resolveVenuePermissions } from "./permissions";
import { venueService } from "./service";

databaseSuite()("Venue permission entry", () => {
  test("a read service consumes the exact snapshot without querying grants again", async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile)
      VALUES ('venue-permission-set-reader', 'local', 'user') RETURNING id`;
    const shortId = testShortId();
    const [venue] = await sql<{ id: string }[]>`INSERT INTO venue.venues(short_id, slug, name)
      VALUES (${shortId}, 'permission-set-venue', 'Fixture') RETURNING id`;
    if (!person || !venue) throw new Error("Missing fixture");
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id, permission)
      VALUES (${person.id}::uuid, 'write') RETURNING id`;
    if (!grant) throw new Error("Missing grant");
    const scope = {
      user: null,
      subject: { type: "user" as const, userId: person.id },
      serviceAccountResourceId: null,
      serviceAccountScopes: [],
    };
    const meter = await meterSql();
    try {
      await sql`INSERT INTO venue.venue_access(venue_id, access_id) VALUES (${venue.id}::uuid, ${grant.id}::uuid)`;
      const entryStatements = await meter.during(async () => {
        const entry = await resolveVenuePermissions(shortId, scope);
        if (!entry.ok) throw new Error(entry.error.message);
        expect((await venueService.venues.read(entry.data)).ok).toBe(true);
      });
      expect(entryStatements).toHaveLength(3);
      const resolved = await resolveVenuePermissions(shortId, scope);
      if (!resolved.ok) throw new Error(resolved.error.message);
      await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
      const statements = await meter.during(async () => {
        const read = await venueService.venues.read(resolved.data);
        expect(read).toMatchObject({ ok: true, data: { id: venue.id, permission: "write" } });
      });
      expect(statements).toHaveLength(1);
      expect(statements[0]).toContain("FROM venue.venues");
      expect(await resolveVenuePermissions(shortId, scope)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await resolveVenuePermissions(testShortId(), scope)).toMatchObject({ ok: false, error: { status: 404 } });
      expect(await resolveVenuePermissions(shortId, { ...scope, serviceAccountResourceId: person.id })).toMatchObject({
        ok: false,
        error: { status: 403 },
      });
    } finally {
      await meter.close();
      await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
      await sql`DELETE FROM venue.venues WHERE id=${venue.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${person.id}::uuid`;
    }
  });
});
