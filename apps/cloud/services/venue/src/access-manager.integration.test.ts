import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { Result } from "@k2b/cloud/server";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, initializeTestPlatform, testInfra } from "../../../../../scripts/fixtures/test-infra";
import { PublicSectionInputSchema } from "./contracts";
import { newShortId } from "./lib/short-id";
import { venueTestPermissions } from "./permissions.test-fixture";
import { venueService } from "./service";
import * as menuImages from "./service/menu-images";

// Only the application itself can end its objects.
if (testInfra.database) await initializeTestPlatform("venue");

const suite = databaseSuite();
const created = { venues: [] as string[], users: [] as string[], serviceAccounts: [] as string[] };

afterEach(async () => {
  setSystemTime();
  for (const venueId of created.venues.splice(0)) {
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM venue.venue_access WHERE venue_id = ${venueId}::uuid)`;
    await sql`DELETE FROM venue.venues WHERE id = ${venueId}::uuid`;
  }
  for (const id of created.serviceAccounts.splice(0)) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  for (const id of created.users.splice(0)) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
});

const insertVenue = async (): Promise<string> => {
  const id = crypto.randomUUID();
  const suffix = crypto.randomUUID().slice(0, 8);
  await sql`
    INSERT INTO venue.venues (id, short_id, slug, name, public_enabled)
    VALUES (${id}::uuid, ${newShortId()}, ${`manager-${suffix}`}, ${`Manager ${suffix}`}, false)
  `;
  created.venues.push(id);
  return id;
};

/** Binds an admin grant for a new person, or for a key bound to the venue; returns the grant and its principal. */
const bindAdmin = async (venueId: string, kind: "user" | "key"): Promise<{ access: string; id: string }> => {
  const suffix = crypto.randomUUID();
  const [principal] =
    kind === "user"
      ? await sql<{ id: string }[]>`
          INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${`venue-manager-${suffix}`}, 'local', 'user', 'Venue manager')
          RETURNING id`
      : await sql<{ id: string }[]>`
          INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
          SELECT 'Venue key', 'resource_bound', 'venue', 'venue', short_id FROM venue.venues WHERE id = ${venueId}::uuid RETURNING id`;
  (kind === "user" ? created.users : created.serviceAccounts).push(principal!.id);
  const [access] =
    kind === "user"
      ? await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission) VALUES (${principal!.id}::uuid, 'admin') RETURNING id`
      : await sql<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission) VALUES (${principal!.id}::uuid, 'admin') RETURNING id`;
  await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access!.id}::uuid)`;
  return { access: access!.id, id: principal!.id };
};

/** Holds the venue row and the grants the changes write. */
const holdVenue = (venueId: string) => async (holder: typeof sql) => {
  await holder`SELECT id FROM venue.venues WHERE id = ${venueId}::uuid FOR UPDATE`;
  await holder`SELECT va.access_id FROM venue.venue_access va JOIN auth.access a ON a.id = va.access_id WHERE va.venue_id = ${venueId}::uuid FOR UPDATE OF a`;
};

const expectLastManager = (result: { ok: boolean; error?: { code: string; status: number; message: string } }) => {
  expect(result.ok).toBe(false);
  expect(result.error).toMatchObject({ code: "LAST_MANAGER", status: 409 });
};

suite("Venue keeps a manager", () => {
  test("the last manager can neither be lowered nor removed, even next to a venue-bound key", async () => {
    const venueId = await insertVenue();
    const own = await bindAdmin(venueId, "user");
    await bindAdmin(venueId, "key");

    const lowered = await venueService.access.update(venueId, venueTestPermissions(own.id), own.access, "write", own, "de");
    expectLastManager(lowered);
    expect(lowered.ok === false && lowered.error.message).toContain("„Admin“");
    expectLastManager(await venueService.access.revoke(venueId, venueTestPermissions(own.id), own.access, own));

    const second = await bindAdmin(venueId, "user");
    expect((await venueService.access.update(venueId, venueTestPermissions(own.id), own.access, "write", own)).ok).toBe(true);
    expectLastManager(await venueService.access.revoke(venueId, venueTestPermissions(second.id), second.access, second));
  });

  test("ordinary venue sharing switches Code View/Edit and refuses Manage", async () => {
    const venueId = await insertVenue();
    const manager = await bindAdmin(venueId, "user");
    const { id: codeId } = await insertCodeAccount(`venue.venue:${venueId}`);
    created.serviceAccounts.push(codeId);
    const createdGrant = await venueService.access.grant(
      venueId,
      venueTestPermissions(manager.id),
      { type: "service_account", serviceAccountId: codeId },
      "read",
      manager,
    );
    expect(createdGrant.ok).toBe(true);
    if (!createdGrant.ok) throw new Error(createdGrant.error.message);
    const access = createdGrant.data;
    for (const permission of ["read", "write"] as const) {
      expect((await venueService.access.update(venueId, venueTestPermissions(manager.id), access.id, permission, manager)).ok).toBe(true);
      expect(await sql<{ permission: string }[]>`SELECT permission FROM auth.access WHERE id = ${access.id}::uuid`).toEqual([
        { permission },
      ]);
    }
    expect(await venueService.access.update(venueId, venueTestPermissions(manager.id), access.id, "admin", manager)).toMatchObject({
      ok: false,
      error: { status: 400 },
    });
    expect((await venueService.access.revoke(venueId, venueTestPermissions(manager.id), access.id, manager)).ok).toBe(true);
  });

  test("of two managers removing themselves at once, exactly one succeeds", async () => {
    const venueId = await insertVenue();
    const first = await bindAdmin(venueId, "user");
    const second = await bindAdmin(venueId, "user");

    const results = await inLockOrder(holdVenue(venueId), [
      async () => venueService.access.revoke(venueId, venueTestPermissions(first.id), first.access, first),
      async () => venueService.access.revoke(venueId, venueTestPermissions(second.id), second.access, second),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expectLastManager(results.find((result) => !result.ok)!);
    expect(
      (
        await sql<
          { permission: string }[]
        >`SELECT a.permission FROM auth.access a JOIN venue.venue_access va ON va.access_id = a.id WHERE va.venue_id = ${venueId}::uuid`
      ).filter((entry) => entry.permission === "admin"),
    ).toHaveLength(1);
  });

  for (const weekly of [false, true]) {
    test(
      weekly ? "losing Write at the second slot rolls back the first week" : "signup rechecks Write after waiting for the slot",
      async () => {
        setSystemTime(new Date("2026-01-01T12:00:00Z"));
        const venueId = await insertVenue();
        const person = await bindAdmin(venueId, "user");
        const permissions = venueTestPermissions(person.id);
        const venue = await venueService.venues.read({ id: venueId, permissions });
        if (!venue.ok) throw new Error(venue.error.message);
        const templateId = crypto.randomUUID();
        await sql`INSERT INTO venue.shift_templates (id, short_id, venue_id, weekday, title, start_time, end_time)
        VALUES (${templateId}::uuid, ${newShortId()}, ${venueId}::uuid, 1, 'Monday', '10:00', '11:00')`;
        const date = "2026-01-05";
        // The uncommitted downgrade becomes visible only once signup reaches this slot in Berlin.
        const slot = weekly ? "2026-01-12T09:00:00.000Z" : "2026-01-05T09:00:00.000Z";
        const [result] = await inLockOrder<Result<unknown>>(
          async (db) => {
            await db`SELECT pg_advisory_xact_lock(hashtext(${templateId}), hashtext(${slot}))`;
            await db`UPDATE auth.access SET permission = 'read' WHERE id = ${person.access}::uuid`;
          },
          [
            () =>
              weekly
                ? venueService.assignments.signupTemplateWeeks(venue.data, permissions, templateId, date, 2, person)
                : venueService.assignments.signupTemplate(venue.data, permissions, templateId, { date }, person),
          ],
        );
        expect(result).toMatchObject({ ok: false, error: { status: 403 } });
        expect(await sql`SELECT id FROM venue.shift_assignments WHERE venue_id = ${venueId}::uuid`).toHaveLength(0);
      },
    );
  }

  test("a manager demoted while waiting for the venue lock cannot change grants, add a section or delete the venue", async () => {
    const venueId = await insertVenue();
    const [first, second, third] = [await bindAdmin(venueId, "user"), await bindAdmin(venueId, "user"), await bindAdmin(venueId, "user")];

    const section = PublicSectionInputSchema.parse({ kind: "notice", title: "Pending", content: {} });
    // The notice has no images. Supplying its path keeps this lock test database-only.
    const location = spyOn(menuImages, "menuImageLocation").mockImplementation(async (venueShortId) => ({
      venueShortId,
      prefix: menuImages.menuImagePrefix(venueShortId),
      path: "/public/storage/",
    }));
    const [lowered, stale, added, deleted] = await inLockOrder<Result<unknown>>(holdVenue(venueId), [
      async () => venueService.access.update(venueId, venueTestPermissions(first.id), second.access, "read", first),
      async () => venueService.access.update(venueId, venueTestPermissions(second.id), third.access, "read", second),
      () => venueService.sections.create(venueId, venueTestPermissions(second.id), section),
      () => venueService.venues.delete(venueId, venueTestPermissions(second.id)),
    ]).finally(() => location.mockRestore());
    expect(lowered!.ok).toBe(true);
    for (const result of [stale, added, deleted]) expect(result).toMatchObject({ ok: false, error: { status: 403 } });
    expect(await sql`SELECT id FROM venue.public_sections WHERE venue_id=${venueId}::uuid`).toHaveLength(0);
    expect(await sql`SELECT id FROM venue.venues WHERE id=${venueId}::uuid`).toHaveLength(1);
    expect((await sql<{ permission: string }[]>`SELECT permission FROM auth.access WHERE id = ${third.access}::uuid`)[0]?.permission).toBe(
      "admin",
    );
  });

  test("the accounts of a venue may manage it and end with it", async () => {
    const venueId = await insertVenue();
    const manager = await bindAdmin(venueId, "user");
    const key = await bindAdmin(venueId, "key");
    // Its own account may manage it, because the application names the object.
    const permissions = venueTestPermissions(manager.id);
    const principal = { type: "service_account" as const, serviceAccountId: key.id };
    expect(await venueService.access.update(venueId, permissions, key.access, "admin", manager)).toMatchObject({ ok: true });
    expect(await venueService.access.revoke(venueId, permissions, key.access, manager)).toMatchObject({ ok: true });
    expect(await venueService.access.grant(venueId, permissions, principal, "admin", manager)).toMatchObject({ ok: true });
    expect(await venueService.venues.delete(venueId, venueTestPermissions(manager.id))).toMatchObject({ ok: true });
    expect(await sql`SELECT id FROM auth.service_accounts WHERE id = ${key.id}::uuid`).toHaveLength(0);
  });
});
