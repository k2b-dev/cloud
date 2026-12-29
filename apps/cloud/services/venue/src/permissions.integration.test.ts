import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { Result } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, initializeTestPlatform, testInfra } from "../../../../../scripts/fixtures/test-infra";
import type { VenueAccessScope, VenuePermissions } from "./access-control";
import "../../../../../scripts/fixtures/authorization-preload";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { OpeningRuleInputSchema, PublicSectionInputSchema, ShiftTemplateInputSchema, VenueInputSchema } from "./contracts";
import { resolveVenuePermissions, venueRule } from "./permissions";
import { venueTestPermissions } from "./permissions.test-fixture";
import { venueService } from "./service";
import { listVenueApiKeys, loadVenueSettingsContext } from "./service/settings-context";

// Only the application itself can end its objects.
if (testInfra.database) await initializeTestPlatform("venue");

databaseSuite()("Venue permission entry", () => {
  test("a read service checks the exact target without querying grants again", async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile)
      VALUES ('venue-permission-set-reader', 'local', 'user') RETURNING id`;
    const shortId = testShortId();
    const [venue] = await sql<{ id: string }[]>`INSERT INTO venue.venues(short_id, slug, name)
      VALUES (${shortId}, 'permission-set-venue', 'Fixture') RETURNING id`;
    if (!person || !venue) throw new Error("Missing fixture");
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id, permission)
      VALUES (${person.id}::uuid, 'write') RETURNING id`;
    if (!grant) throw new Error("Missing grant");
    const scope = (): VenueAccessScope => ({
      permissions: venueTestPermissions(person.id),
      user: null,
      subject: { type: "user" as const, userId: person.id },
      serviceAccountResourceId: null,
      credentialCeiling: "admin",
    });
    const meter = await meterSql();
    try {
      await sql`INSERT INTO venue.venue_access(venue_id, access_id) VALUES (${venue.id}::uuid, ${grant.id}::uuid)`;
      const entryStatements = await meter.during(async () => {
        const entry = await resolveVenuePermissions(shortId, scope());
        if (!entry.ok) throw new Error(entry.error.message);
        expect((await venueService.venues.read(entry.data)).ok).toBe(true);
      });
      expect(entryStatements).toHaveLength(3);
      const resolved = await resolveVenuePermissions(shortId, scope());
      if (!resolved.ok) throw new Error(resolved.error.message);
      const resource = await venueService.venues.read(resolved.data);
      if (!resource.ok) throw new Error(resource.error.message);
      const denied = venueTestPermissions("11111111-1111-4111-8111-111111111111");
      expect((await denied.require(venueRule, venue.id, "read")).ok).toBeFalse();
      expect(
        await meter.during(async () => {
          expect(await venueService.venues.read({ ...resolved.data, id: person.id })).toMatchObject({ ok: false, error: { status: 403 } });
        }),
      ).toHaveLength(1);
      const id = venue.id;
      const user = { id: person.id };
      const rule = OpeningRuleInputSchema.parse({ weekday: 1, startTime: "09:00", endTime: "10:00" });
      const template = ShiftTemplateInputSchema.parse({ ...rule, title: "Fixture" });
      const section = PublicSectionInputSchema.parse({ kind: "notice", title: "Fixture", content: {} });
      const input = VenueInputSchema.parse({ name: "Fixture", slug: "fixture" });
      const operations: {
        name: string;
        minimum: "read" | "write" | "admin";
        run: (permissions: VenuePermissions) => Promise<Result<unknown>>;
      }[] = [
        { name: "venue read", minimum: "read", run: (p) => venueService.venues.read({ id, permissions: p }) },
        { name: "dashboard", minimum: "read", run: (p) => venueService.dashboard(resource.data, p, null) },
        { name: "opening rule list", minimum: "read", run: (p) => venueService.openingRules.list(id, p) },
        { name: "override list", minimum: "read", run: (p) => venueService.overrides.list(id, p) },
        { name: "template list", minimum: "read", run: (p) => venueService.templates.list(id, p) },
        { name: "template range", minimum: "read", run: (p) => venueService.templates.listRange(resource.data, p, {}) },
        { name: "template read", minimum: "read", run: (p) => venueService.templates.get(id, p, id) },
        { name: "shift summaries", minimum: "read", run: (p) => venueService.shifts.listSummary(resource.data, p, {}) },
        { name: "private status", minimum: "read", run: (p) => venueService.status({ ...resource.data, publicEnabled: false }, p) },
        { name: "public preview", minimum: "admin", run: (p) => venueService.preview(resource.data, p, new Date("2026-11-25T09:00:00Z")) },
        { name: "navigation facts", minimum: "read", run: (p) => venueService.navFacts(resource.data, p, null) },
        { name: "venue update", minimum: "admin", run: (p) => venueService.venues.update(id, p, input) },
        { name: "venue delete", minimum: "admin", run: (p) => venueService.venues.delete(id, p) },
        { name: "access list", minimum: "admin", run: (p) => venueService.access.list(id, p) },
        {
          name: "access grant",
          minimum: "admin",
          run: (p) => venueService.access.grant(id, p, { type: "user", userId: user.id }, "read", user),
        },
        { name: "access update", minimum: "admin", run: (p) => venueService.access.update(id, p, grant.id, "read", user) },
        { name: "access revoke", minimum: "admin", run: (p) => venueService.access.revoke(id, p, grant.id, user) },
        { name: "opening rule create", minimum: "admin", run: (p) => venueService.openingRules.create(id, p, rule) },
        { name: "opening rule update", minimum: "admin", run: (p) => venueService.openingRules.update(id, p, id, rule) },
        { name: "opening rule delete", minimum: "admin", run: (p) => venueService.openingRules.delete(id, p, id) },
        {
          name: "override upsert",
          minimum: "admin",
          run: (p) => venueService.overrides.upsert(id, p, { date: "2026-11-25", kind: "closed" }),
        },
        {
          name: "override update",
          minimum: "admin",
          run: (p) => venueService.overrides.update(id, p, id, { date: "2026-11-25", kind: "closed" }),
        },
        { name: "override delete", minimum: "admin", run: (p) => venueService.overrides.delete(id, p, id) },
        { name: "template create", minimum: "admin", run: (p) => venueService.templates.create(id, p, template) },
        { name: "template batch create", minimum: "admin", run: (p) => venueService.templates.createMany(id, p, [template]) },
        { name: "template update", minimum: "admin", run: (p) => venueService.templates.update(id, p, id, template) },
        { name: "template delete", minimum: "admin", run: (p) => venueService.templates.delete(id, p, id) },
        { name: "personal assignment", minimum: "read", run: (p) => venueService.assignments.getPersonal(id, p, id, user.id) },
        { name: "personal assignment by ID", minimum: "read", run: (p) => venueService.assignments.getPersonalById(id, p, id, user.id) },
        {
          name: "template signup",
          minimum: "write",
          run: (p) => venueService.assignments.signupTemplate(resource.data, p, id, { date: "2026-11-25" }, user),
        },
        {
          name: "weekly signup",
          minimum: "write",
          run: (p) => venueService.assignments.signupTemplateWeeks(resource.data, p, id, "2026-11-25", 1, user),
        },
        {
          name: "free signup",
          minimum: "write",
          run: (p) =>
            venueService.assignments.signupFree(id, p, { startsAt: "2026-11-25T09:00:00Z", endsAt: "2026-11-25T10:00:00Z" }, user),
        },
        { name: "assignment cancel", minimum: "read", run: (p) => venueService.assignments.cancel(id, p, id, user) },
        { name: "section create", minimum: "admin", run: (p) => venueService.sections.create(id, p, section) },
        { name: "section update", minimum: "admin", run: (p) => venueService.sections.update(id, p, id, {}) },
        { name: "section reorder", minimum: "admin", run: (p) => venueService.sections.reorder(id, p, []) },
        { name: "section delete", minimum: "admin", run: (p) => venueService.sections.delete(id, p, id) },
        { name: "feedback entries", minimum: "write", run: (p) => venueService.feedback.entries(resource.data, p, {}) },
        { name: "feedback summary", minimum: "write", run: (p) => venueService.feedback.summary(resource.data, p) },
        { name: "settings context", minimum: "read", run: (p) => loadVenueSettingsContext(resource.data, p) },
        { name: "API key list", minimum: "admin", run: (p) => listVenueApiKeys(id, p) },
      ];
      await sql`UPDATE auth.access SET permission='read' WHERE id=${grant.id}::uuid`;
      const reader = scope().permissions;
      expect((await reader.require(venueRule, venue.id, "read")).ok).toBeTrue();

      const deniedStatements = await meter.during(async () => {
        for (const operation of operations) {
          expect({ name: operation.name, result: await operation.run(denied) }).toMatchObject({
            result: { ok: false, error: { status: 403 } },
          });
          if (operation.minimum !== "read") expect(await operation.run(reader)).toMatchObject({ ok: false, error: { status: 403 } });
          if (operation.minimum === "admin")
            expect(await operation.run(resolved.data.permissions)).toMatchObject({ ok: false, error: { status: 403 } });
        }
      });
      expect(deniedStatements).toHaveLength(0);
      const dashboard = await venueService.dashboard({ ...resource.data, permission: "admin" }, reader, null);
      expect(dashboard).toMatchObject({ ok: true, data: { venue: { permission: "read" }, feedback: null, sections: [] } });
      const [other] = await sql<
        { id: string }[]
      >`INSERT INTO venue.venues(short_id,slug,name) VALUES (${testShortId()},'other-venue-grant','Other') RETURNING id`;
      if (!other) throw new Error("Missing second venue");
      const [otherGrant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${person.id}::uuid,'write') RETURNING id`;
      if (!otherGrant) throw new Error("Missing second grant");
      try {
        await sql`INSERT INTO venue.venue_access(venue_id,access_id) VALUES (${other.id}::uuid,${otherGrant.id}::uuid)`;
        const mutable = { ...resource.data };
        const nav = venueService.navFacts(mutable, reader, null);
        const page = venueService.dashboard(mutable, reader, null);
        mutable.id = other.id;
        expect(await nav).toMatchObject({ ok: true, data: { feedback: null } });
        expect(await page).toMatchObject({ ok: true, data: { venue: { id: venue.id, permission: "read" }, feedback: null, sections: [] } });
      } finally {
        await sql`DELETE FROM auth.access WHERE id=${otherGrant.id}::uuid`;
        await sql`DELETE FROM venue.venues WHERE id=${other.id}::uuid`;
      }
      await sql`UPDATE auth.access SET permission='admin' WHERE id=${grant.id}::uuid`;
      const [holder] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Venue key', 'resource_bound', 'venue', 'venue', ${venue.id}) RETURNING id`;
      try {
        const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: holder!.id, name: "Import", scopes: ["read"] });
        if (!key.ok) throw new Error(key.error.message);
        // a disabled account stops the key, and the list says so
        for (const [status, state] of [
          ["active", "active"],
          ["disabled", "account_disabled"],
        ] as const) {
          await sql`UPDATE auth.service_accounts SET status = ${status} WHERE id = ${holder!.id}::uuid`;
          const manager = scope().permissions;
          expect((await manager.require(venueRule, venue.id, "admin")).ok).toBe(true);
          expect(await listVenueApiKeys(id, manager)).toMatchObject({ ok: true, data: [{ name: "Import", state }] });
        }
      } finally {
        await sql`DELETE FROM auth.service_accounts WHERE id = ${holder!.id}::uuid`;
      }
      const mutationStatements = await meter.during(async () => {
        const entry = await resolveVenuePermissions(shortId, scope(), "admin");
        if (!entry.ok) throw new Error(entry.error.message);
        const read = await venueService.venues.read(entry.data);
        if (!read.ok) throw new Error(read.error.message);
        expect((await venueService.venues.update(id, entry.data.permissions, input)).ok).toBe(true);
      });
      expect(mutationStatements).toHaveLength(4);
      await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
      expect(
        await venueService.assignments.signupTemplateWeeks(resource.data, resolved.data.permissions, id, "2026-11-25", 2, user),
      ).toMatchObject({ ok: false, error: { status: 403 } });
      const statements = await meter.during(async () => {
        const read = await venueService.venues.read(resolved.data);
        expect(read).toMatchObject({ ok: true, data: { id: venue.id, permission: "write" } });
      });
      expect(statements).toHaveLength(1);
      expect(statements[0]).toStartWith("SELECT v.id, v.slug");
      expect(await resolveVenuePermissions(shortId, scope())).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await resolveVenuePermissions(testShortId(), scope())).toMatchObject({ ok: false, error: { status: 404 } });
      expect(await resolveVenuePermissions(shortId, { ...scope(), serviceAccountResourceId: person.id })).toMatchObject({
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
