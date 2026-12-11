import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertResourceOpenLink, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  type CapabilityActionDefinition,
  type CapabilityExecutionContext,
  type CapabilityQueryDefinition,
  capabilityResultSchema,
  type User,
} from "@k2b/cloud/contracts";
import { resolvePermissionSet } from "@k2b/cloud/server";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { testFor } from "../../../scripts/fixtures/test-infra";
import { venueCapabilities } from "./capabilities";
import { VenueListDataSchema } from "./capability-contracts";
import { newShortId } from "./lib/short-id";
import * as venuePermissions from "./permissions";
import { venueService } from "./service";

const testUser = (id: string, suffix: string): User => ({
  id,
  uid: `venue-capability-${suffix}`,
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Venue",
  sn: "Capability",
  displayName: "Venue Capability",
  mail: `venue-capability-${suffix}@example.test`,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});

const userContext = (user: User): CapabilityExecutionContext => ({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  user,
  locale: "en",
  requestId: "req-test",
  origin: "app",
  signal: new AbortController().signal,
});

test("keeps shift commitments on fresh approval", () => {
  const rememberable = (Object.values(venueCapabilities.actions) as CapabilityActionDefinition[]).filter(
    (action) => action.approval === "rememberable",
  );
  expect(rememberable).toEqual([]);
});

const invokeQuery = (localId: string, input: unknown, context: CapabilityExecutionContext) => {
  const operation = (venueCapabilities.queries as unknown as Readonly<Record<string, CapabilityQueryDefinition>>)[localId];
  if (!operation) throw new Error(`Missing Venue query ${localId}`);
  const parsed = operation.input.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid test input for ${localId}: ${parsed.error.message}`);
  return Promise.resolve(operation.run(parsed.data, context)).then((result) => {
    if (result.ok) {
      const validated = capabilityResultSchema(operation.data).safeParse(result.data);
      if (!validated.success) throw new Error(`Invalid test result for ${localId}: ${validated.error.message}`);
    }
    return result;
  });
};

const invokeAction = (localId: string, input: unknown, context: CapabilityExecutionContext) => {
  const operation = (venueCapabilities.actions as unknown as Readonly<Record<string, CapabilityActionDefinition>>)[localId];
  if (!operation) throw new Error(`Missing Venue action ${localId}`);
  const parsed = operation.input.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid test input for ${localId}: ${parsed.error.message}`);
  return Promise.resolve(operation.run(parsed.data, context)).then((result) => {
    if (result.ok) {
      const validated = capabilityResultSchema(operation.data).safeParse(result.data);
      if (!validated.success) throw new Error(`Invalid test result for ${localId}: ${validated.error.message}`);
    }
    return result;
  });
};

const futureDateForWeekday = (weekday: number): string => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 1);
  while (date.getUTCDay() !== weekday) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

const postgresTest = testFor("database");

const resourceReaders: Record<string, string> = {
  venue: "venue.read",
  assignment: "assignment.read",
};

test("every declared Type has a reader fixture", () => {
  expect(Object.keys(resourceReaders).sort()).toEqual(Object.keys(venueCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(venueCapabilities.types)) expect(resourceReaders[typeId]).toBe(type.reader);
});

describe("Venue capabilities", () => {
  test("declares the curated agent surface", () => {
    expect(venueCapabilities.protocolVersion).toBe(2);
    expect(Object.keys(venueCapabilities.types ?? {}).sort()).toEqual(["assignment", "venue"]);
    expect(Object.keys(venueCapabilities.queries ?? {}).sort()).toEqual([
      "assignment.mine",
      "assignment.read",
      "feedback.summary",
      "shift.list",
      "shift.read",
      "today",
      "venue.list",
      "venue.read",
      "venue.search",
      "venue.status",
    ]);
    expect(Object.keys(venueCapabilities.actions ?? {}).sort()).toEqual([
      "assignment.cancel",
      "assignment.signup",
      "assignment.signup_free",
    ]);
    expect(venueCapabilities.actions?.["assignment.cancel"]?.destructive).toBe(true);
    expect(venueCapabilities.actions?.["assignment.cancel"]?.review).toBeFunction();
    expect(venueCapabilities.actions["assignment.signup"].review).toBeFunction();
    expect(venueCapabilities.actions["assignment.signup_free"].review).toBeFunction();
    expect(venueCapabilities.queries["venue.list"].description).toContain("Normal entry for permission-scoped Venue work");
    expect(venueCapabilities.queries["venue.search"].description).toContain("when its ID is unknown");
    expect(venueCapabilities.queries["shift.list"].description).toContain("assignment.signup");
    expect(
      venueCapabilities.queries["shift.list"].input.safeParse({
        venueId: newShortId(),
        startDate: "2026-02-30",
        days: 1,
        limit: 25,
      }).success,
    ).toBeFalse();
    expect(venueCapabilities.queries["venue.read"].input.safeParse({ id: crypto.randomUUID() }).success).toBeFalse();
  });

  test("takes only public IDs as Venue resource inputs", () => {
    const venueId = newShortId();
    const idInputs: Record<string, Record<string, unknown>> = {
      "venue.read": { id: venueId },
      "venue.status": { venueId },
      "shift.list": { venueId, startDate: "2026-10-05", days: 1, limit: 25 },
      "shift.read": { venueId, templateId: newShortId(), date: "2026-10-05" },
      "assignment.mine": { venueId, days: 30, limit: 25 },
      "assignment.read": { id: newShortId() },
      "feedback.summary": { venueId },
      "assignment.signup": { templateId: newShortId(), date: "2026-10-05" },
      "assignment.signup_free": { startsAt: "2026-10-05T10:00:00Z", endsAt: "2026-10-05T11:00:00Z" },
      "assignment.cancel": { assignmentId: newShortId() },
    };
    const operations: Readonly<Record<string, CapabilityQueryDefinition | CapabilityActionDefinition>> = {
      ...(venueCapabilities.queries as unknown as Readonly<Record<string, CapabilityQueryDefinition>>),
      ...(venueCapabilities.actions as unknown as Readonly<Record<string, CapabilityActionDefinition>>),
    };
    expect([...Object.keys(idInputs), "today", "venue.list", "venue.search"].sort()).toEqual(Object.keys(operations).sort());
    for (const [localId, input] of Object.entries(idInputs)) {
      const schema = operations[localId]!.input;
      expect({ localId, success: schema.safeParse(input).success }).toEqual({ localId, success: true });
      for (const field of ["id", "venueId", "templateId", "assignmentId"].filter((key) => key in input)) {
        const internal = { ...input, [field]: crypto.randomUUID() };
        expect({ localId, field, success: schema.safeParse(internal).success }).toEqual({ localId, field, success: false });
      }
    }
  });

  test("accepts item-local links for navigable Venue lists", () => {
    const venueId = newShortId();
    const links = [{ rel: "open" as const, href: `/app/venue/${venueId}` }];
    expect(
      VenueListDataSchema.safeParse([
        {
          id: venueId,
          ref: { type: "venue.venue", id: venueId },
          slug: "venue",
          name: "Venue",
          icon: "ti ti-building",
          description: null,
          timezone: "Europe/Berlin",
          openMode: "regular",
          signupMode: "both",
          publicEnabled: true,
          feedbackEnabled: true,
          permission: "read",
          createdAt: "2026-08-04T00:00:00.000Z",
          updatedAt: "2026-08-04T00:00:00.000Z",
          links,
        },
      ]).success,
    ).toBeTrue();
  });

  postgresTest(
    "supports safe discovery, status, shift, assignment, and feedback workflows",
    async () => {
      const suffix = crypto.randomUUID();
      const venueId = crypto.randomUUID();
      const publicVenueId = crypto.randomUUID();
      const templateId = crypto.randomUUID();
      const secondTemplateId = crypto.randomUUID();
      const venueShortId = newShortId();
      const publicVenueShortId = newShortId();
      const templateShortId = newShortId();
      const secondTemplateShortId = newShortId();
      const [userRow] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`venue-capability-${suffix}`}, 'local', 'user', 'Venue capability test', ${`venue-capability-${suffix}@example.test`})
      RETURNING id
    `;
      const [otherUserRow] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`venue-capability-other-${suffix}`}, 'local', 'user', 'Venue capability other', ${`venue-capability-other-${suffix}@example.test`})
      RETURNING id
    `;
      if (!userRow || !otherUserRow) throw new Error("Failed to create Venue capability users");
      const user = testUser(userRow.id, suffix);
      const context = userContext(user);
      const otherContext = userContext(testUser(otherUserRow.id, `other-${suffix}`));
      const shiftDate = futureDateForWeekday(1);
      let accessId: string | null = null;

      try {
        await sql`
        INSERT INTO venue.venues (id, short_id, slug, name, description, timezone, signup_mode, public_enabled, feedback_enabled)
        VALUES (${venueId}::uuid, ${venueShortId}, ${`agent-venue-${suffix}`}, 'Agent Venue', 'Private capability fixture', 'Europe/Berlin', 'both', false, true)
      `;
        await sql`
        INSERT INTO venue.venues (id, short_id, slug, name, description, timezone, public_enabled)
        VALUES (${publicVenueId}::uuid, ${publicVenueShortId}, ${`public-agent-venue-${suffix}`}, 'Public Agent Venue', 'Public capability fixture', 'Europe/Berlin', true)
      `;
        const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${user.id}::uuid, 'write') RETURNING id
      `;
        if (!access) throw new Error("Failed to create Venue capability access");
        accessId = access.id;
        await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access.id}::uuid)`;
        await sql`
        INSERT INTO venue.opening_rules (short_id, venue_id, weekday, start_time, end_time, note)
        VALUES (${newShortId()}, ${venueId}::uuid, 1, '09:00', '17:00', 'Capability hours')
      `;
        await sql`
        INSERT INTO venue.shift_templates (id, short_id, venue_id, weekday, title, start_time, end_time, min_people, max_people, active)
        VALUES
          (${templateId}::uuid, ${templateShortId}, ${venueId}::uuid, 1, 'Agent shift', '10:00', '11:00', 1, 2, true),
          (${secondTemplateId}::uuid, ${secondTemplateShortId}, ${venueId}::uuid, 1, 'Second agent shift', '10:00', '11:00', 1, 2, true)
      `;
        await sql`
        INSERT INTO venue.feedback_entries (venue_id, rating, comment)
        VALUES (${venueId}::uuid, 5, 'Raw comment must not be exposed')
      `;

        const search = await invokeQuery("venue.search", { query: "Agent Venue", tags: [], limit: 10 }, context);
        expect(search.ok && search.data.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ ref: { type: "venue.venue", id: venueShortId } }),
            expect.objectContaining({ ref: { type: "venue.venue", id: publicVenueShortId } }),
          ]),
        );
        const list = await invokeQuery("venue.list", { limit: 25 }, context);
        expect(list.ok && list.data.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: venueShortId,
              links: [{ rel: "open", href: `/app/venue/${venueShortId}` }],
            }),
          ]),
        );
        expect(list.ok && list.data.data).toEqual([expect.objectContaining({ id: venueShortId, permission: "write" })]);
        const hiddenList = await invokeQuery("venue.list", { limit: 25 }, otherContext);
        expect(hiddenList.ok && hiddenList.data.data).toEqual([]);

        const meter = await meterSql();
        try {
          const counts: Record<string, number> = {};
          counts.read = (
            await meter.during(async () => {
              expect((await invokeQuery("venue.read", { id: venueShortId }, context)).ok).toBe(true);
            })
          ).length;
          counts.publicRead = (
            await meter.during(async () => {
              expect((await invokeQuery("venue.read", { id: publicVenueShortId }, otherContext)).ok).toBe(true);
            })
          ).length;
          counts.status = (
            await meter.during(async () => {
              expect((await invokeQuery("venue.status", { venueId: venueShortId }, context)).ok).toBe(true);
            })
          ).length;
          counts.shifts = (
            await meter.during(async () => {
              expect(
                (await invokeQuery("shift.list", { venueId: venueShortId, startDate: shiftDate, days: 1, limit: 25 }, context)).ok,
              ).toBe(true);
            })
          ).length;
          counts.shift = (
            await meter.during(async () => {
              expect(
                (await invokeQuery("shift.read", { venueId: venueShortId, templateId: templateShortId, date: shiftDate }, context)).ok,
              ).toBe(true);
            })
          ).length;
          expect(counts).toEqual({ read: 3, publicRead: 3, status: 7, shifts: 7, shift: 8 });
        } finally {
          await meter.close();
        }

        const publicVenue = await invokeQuery("venue.read", { id: publicVenueShortId }, otherContext);
        expect(publicVenue.ok && publicVenue.data.data).toMatchObject({
          id: publicVenueShortId,
          permission: null,
          publicEnabled: true,
          view: { permission: "read" },
        });
        if (publicVenue.ok) {
          expect(publicVenue.data.summary).toContain("Read Venue");
          expect(publicVenue.data.data).not.toHaveProperty("icalToken");
          expect(publicVenue.data.data).not.toHaveProperty("logoBase64");
          expect(publicVenue.data.links).toEqual([{ rel: "open", href: `/app/venue/public/${publicVenueShortId}` }]);
        }
        const hiddenVenue = await invokeQuery("venue.read", { id: venueShortId }, otherContext);
        const missingVenue = await invokeQuery("venue.read", { id: newShortId() }, otherContext);
        expect(hiddenVenue).toMatchObject({ ok: false, error: { code: "NOT_FOUND", status: 404 } });
        expect(missingVenue).toMatchObject({ ok: false, error: { code: "NOT_FOUND", status: 404 } });
        const status = await invokeQuery("venue.status", { venueId: venueShortId }, context);
        expect(status.ok && status.data.data).toMatchObject({ venueId: venueShortId, timezone: "Europe/Berlin" });
        if (status.ok) expect(status.data.summary).toContain("Agent Venue");

        const shifts = await invokeQuery("shift.list", { venueId: venueShortId, startDate: shiftDate, days: 1, limit: 25 }, context);
        expect(shifts.ok && shifts.data.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ templateId: templateShortId, date: shiftDate, assignedCount: 0, currentUserAssignmentId: null }),
            expect.objectContaining({
              templateId: secondTemplateShortId,
              date: shiftDate,
              assignedCount: 0,
              currentUserAssignmentId: null,
            }),
          ]),
        );
        if (shifts.ok) expect(shifts.data.data[0]).not.toHaveProperty("assignments");
        expect((await invokeQuery("shift.read", { venueId: venueShortId, templateId: templateShortId, date: shiftDate }, context)).ok).toBe(
          true,
        );

        const firstShiftPage = await invokeQuery("shift.list", { venueId: venueShortId, startDate: shiftDate, days: 1, limit: 1 }, context);
        if (!firstShiftPage.ok || !firstShiftPage.data.page?.hasMore) throw new Error("Expected a second shift page");
        const secondShiftPage = await invokeQuery(
          "shift.list",
          { venueId: venueShortId, startDate: shiftDate, days: 1, limit: 1, cursor: firstShiftPage.data.page.nextCursor },
          context,
        );
        expect(
          [firstShiftPage.data.data[0]?.templateId, secondShiftPage.ok ? secondShiftPage.data.data[0]?.templateId : undefined].sort(),
        ).toEqual([templateShortId, secondTemplateShortId].sort());

        const wrongDay = futureDateForWeekday(2);
        const rejectedWrongDay = await invokeAction(
          "assignment.signup",
          { templateId: templateShortId, date: wrongDay },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(rejectedWrongDay.ok).toBe(false);

        const deniedSignup = await invokeAction(
          "assignment.signup",
          { templateId: templateShortId, date: shiftDate },
          { ...otherContext, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(deniedSignup.ok).toBe(false);

        const signupReview = venueCapabilities.actions["assignment.signup"].review;
        if (!signupReview) throw new Error("Template signup review missing");
        const reviewedSignup = await signupReview(
          { templateId: templateShortId, date: shiftDate },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(reviewedSignup).toMatchObject({ ok: true, data: { message: "Take the shift “Agent shift” at Agent Venue." } });
        if (reviewedSignup.ok) {
          expect(reviewedSignup.data.details).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ label: "Starts", format: "date-time" }),
              expect.objectContaining({ label: "Ends", format: "date-time" }),
            ]),
          );
        }

        const signup = await invokeAction(
          "assignment.signup",
          { templateId: templateShortId, date: shiftDate },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(signup.ok && signup.data.data).toMatchObject({
          venueId: venueShortId,
          templateId: templateShortId,
          venueName: "Agent Venue",
        });
        expect(signup.ok && signup.data.summary).toBe("Took the shift “Agent shift” at Agent Venue.");
        if (!signup.ok) throw new Error(signup.error.message);
        const assignedShifts = await invokeQuery(
          "shift.list",
          { venueId: venueShortId, startDate: shiftDate, days: 1, limit: 25 },
          context,
        );
        expect(assignedShifts.ok && assignedShifts.data.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              templateId: templateShortId,
              date: shiftDate,
              assignedCount: 1,
              currentUserAssignmentId: signup.data.data.id,
            }),
          ]),
        );

        const freeStart = new Date(Date.now() + 14 * 86_400_000);
        freeStart.setUTCHours(14, 0, 0, 0);
        const freeEnd = new Date(freeStart.getTime() + 60 * 60 * 1_000);
        const freeSignupReview = venueCapabilities.actions["assignment.signup_free"].review;
        if (!freeSignupReview) throw new Error("Free signup review missing");
        const reviewedFreeSignup = await freeSignupReview(
          { startsAt: freeStart.toISOString(), endsAt: freeEnd.toISOString(), note: "Agent-created shift" },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(reviewedFreeSignup).toMatchObject({ ok: true, data: { message: "Add a free shift at Agent Venue." } });
        if (reviewedFreeSignup.ok) {
          expect(reviewedFreeSignup.data.details).toEqual(
            expect.arrayContaining([
              { label: "Starts", value: freeStart.toISOString(), format: "date-time" },
              { label: "Ends", value: freeEnd.toISOString(), format: "date-time" },
              { label: "Private note", value: "Agent-created shift", display: "block" },
            ]),
          );
        }
        const freeSignup = await invokeAction(
          "assignment.signup_free",
          { startsAt: freeStart.toISOString(), endsAt: freeEnd.toISOString(), note: "Agent-created shift" },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(freeSignup.ok && freeSignup.data.data).toMatchObject({
          venueId: venueShortId,
          templateId: null,
          note: "Agent-created shift",
        });
        expect(freeSignup.ok && freeSignup.data.summary).toBe("Added a free shift at Agent Venue.");
        const duplicateFree = await invokeAction(
          "assignment.signup_free",
          { startsAt: freeStart.toISOString(), endsAt: freeEnd.toISOString(), note: "Duplicate" },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(duplicateFree.ok).toBe(false);

        const mine = await invokeQuery("assignment.mine", { venueId: venueShortId, days: 366, limit: 25 }, context);
        expect(mine.ok && mine.data.links).toEqual([{ rel: "open", href: `/app/venue/${venueShortId}/my-shifts` }]);
        const assignmentMeter = await meterSql();
        try {
          const readable = await assignmentMeter.during(async () => {
            expect(await invokeQuery("assignment.read", { id: signup.data.data.id }, context)).toMatchObject({
              ok: true,
              data: { data: { id: signup.data.data.id, venueId: venueShortId, venueName: "Agent Venue" } },
            });
          });
          expect(readable).toHaveLength(6);
          const notOwned = await assignmentMeter.during(async () => {
            expect(await invokeQuery("assignment.read", { id: signup.data.data.id }, otherContext)).toMatchObject({
              ok: false,
              error: { status: 404, message: "Shift assignment not found" },
            });
          });
          expect(notOwned).toHaveLength(1);
          const [assignment] = await sql<{ id: string }[]>`
            SELECT id FROM venue.shift_assignments WHERE short_id = ${signup.data.data.id}
          `;
          if (!assignment) throw new Error("Missing owned assignment fixture");
          await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${publicVenueId}::uuid, ${access.id}::uuid)`;
          try {
            const ownVenue = await resolvePermissionSet(
              { accessSubject: context.accessSubject },
              { venue: sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${venueId}::uuid` },
            );
            const otherVenue = await resolvePermissionSet(
              { accessSubject: context.accessSubject },
              { venue: sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${publicVenueId}::uuid` },
            );
            expect(await venueService.venues.read({ id: publicVenueId, permissions: otherVenue })).toMatchObject({ ok: true });
            expect(await venueService.assignments.getPersonalById(venueId, ownVenue, assignment.id, user.id)).toMatchObject({
              ok: true,
              data: { id: assignment.id, venueId, userId: user.id },
            });
            const wrongParent = await assignmentMeter.during(async () => {
              expect(await venueService.assignments.getPersonalById(publicVenueId, otherVenue, assignment.id, user.id)).toMatchObject({
                ok: false,
                error: { code: "NOT_FOUND", message: "Shift assignment not found" },
              });
            });
            expect(wrongParent).toHaveLength(1);
          } finally {
            await sql`DELETE FROM venue.venue_access WHERE venue_id = ${publicVenueId}::uuid AND access_id = ${access.id}::uuid`;
          }
          await sql`DELETE FROM venue.venue_access WHERE venue_id = ${venueId}::uuid AND access_id = ${access.id}::uuid`;
          try {
            const denied = await assignmentMeter.during(async () => {
              expect(await invokeQuery("assignment.read", { id: signup.data.data.id }, context)).toMatchObject({
                ok: false,
                error: { status: 404, message: "Venue not found" },
              });
            });
            expect(denied).toHaveLength(2);
            expect(denied[0]).toStartWith("SELECT id, venue_id FROM venue.shift_assignments");
          } finally {
            await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access.id}::uuid)`;
          }
        } finally {
          await assignmentMeter.close();
        }
        expect(mine.ok && mine.data.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: signup.data.data.id, venueId: venueShortId }),
            expect.objectContaining({ id: freeSignup.ok ? freeSignup.data.data.id : "missing", venueId: venueShortId }),
          ]),
        );

        if (!signup.ok) throw new Error("Expected a readable assignment fixture");
        const resourceIds: Record<string, string> = { venue: venueShortId, assignment: signup.data.data.id };
        for (const [typeId, type] of Object.entries(venueCapabilities.types)) {
          const result = await invokeQuery(resourceReaders[typeId]!, { id: resourceIds[typeId] }, context);
          if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
          expect(resourceReaders[typeId]).toBe(type.reader);
          assertResourceOpenLink(result.data);
        }
        const feedback = await invokeQuery("feedback.summary", { venueId: venueShortId }, context);
        expect(feedback.ok && feedback.data.data).toMatchObject({ venueId: venueShortId, count: 1, averageRating: 5 });
        if (feedback.ok) {
          expect(feedback.data.data).not.toHaveProperty("entries");
          expect(feedback.data.summary).toBe("Read feedback for “Agent Venue”: 5 from 1 rating.");
        }

        const calendar = await venueService.ical.generateUser(user.id, "https://cloud.example", "en");
        expect(calendar).toContain(`URL:https://cloud.example/app/venue/${venueShortId}`);
        expect(calendar).toContain(`UID:venue-${signup.data.data.id}@stuve.cloud`);
        expect(calendar).not.toContain(venueId);

        const cancelReview = venueCapabilities.actions["assignment.cancel"].review;
        if (!cancelReview) throw new Error("Cancel review missing");
        expect(
          await cancelReview({ assignmentId: signup.data.data.id }, { ...context, target: { type: "venue.venue", id: venueShortId } }),
        ).toMatchObject({ ok: true });
        const cancelled = await invokeAction(
          "assignment.cancel",
          { assignmentId: signup.data.data.id },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(cancelled.ok && cancelled.data.data).toEqual({ assignmentId: signup.data.data.id, cancelled: true });
        expect(cancelled.ok && cancelled.data.summary).toBe("Left your shift at Agent Venue.");
        const successfulActions = [signup, freeSignup, cancelled];
        expect(successfulActions).toHaveLength(Object.keys(venueCapabilities.actions).length);
        for (const result of successfulActions) {
          expect(result.ok).toBeTrue();
          if (result.ok) expect(result.data.summary?.length).toBeGreaterThan(0);
        }
        const cancelledAgain = await invokeAction(
          "assignment.cancel",
          { assignmentId: signup.data.data.id },
          { ...context, target: { type: "venue.venue", id: venueShortId } },
        );
        expect(cancelledAgain.ok).toBe(false);
      } finally {
        await sql`DELETE FROM venue.venues WHERE id IN (${venueId}::uuid, ${publicVenueId}::uuid)`;
        if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
        await sql`DELETE FROM auth.users WHERE id IN (${user.id}::uuid, ${otherUserRow.id}::uuid)`;
      }
    },
    30_000,
  );

  postgresTest("confines resource-bound service accounts to their Venue", async () => {
    const suffix = crypto.randomUUID();
    const boundVenueId = crypto.randomUUID();
    const otherVenueId = crypto.randomUUID();
    const boundVenueShortId = newShortId();
    const otherVenueShortId = newShortId();
    const accessIds: string[] = [];
    const [serviceAccount] = await sql<{ id: string; createdAt: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Venue capability bound test', 'resource_bound', 'venue', 'venue', ${boundVenueId})
      RETURNING id::text AS id, created_at::text AS "createdAt"
    `;
    if (!serviceAccount) throw new Error("Failed to create resource-bound Venue fixture");

    try {
      await sql`
        INSERT INTO venue.venues (id, short_id, slug, name, public_enabled)
        VALUES
          (${boundVenueId}::uuid, ${boundVenueShortId}, ${`bound-agent-venue-${suffix}`}, 'Bound Agent Venue', false),
          (${otherVenueId}::uuid, ${otherVenueShortId}, ${`other-agent-venue-${suffix}`}, 'Other Public Agent Venue', true)
      `;
      for (const venueId of [boundVenueId, otherVenueId]) {
        const [access] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission)
          VALUES (${serviceAccount.id}::uuid, 'admin'::auth.permission_level)
          RETURNING id::text AS id
        `;
        if (!access) throw new Error("Failed to create resource-bound Venue access");
        accessIds.push(access.id);
        await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access.id}::uuid)`;
      }

      const context: CapabilityExecutionContext = {
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: serviceAccount.id,
            name: "Venue capability bound test",
            kind: "resource_bound",
            status: "active",
            delegatedUserId: null,
            appId: "venue",
            resourceType: "venue",
            resourceId: boundVenueId,
            createdBy: null,
            createdAt: serviceAccount.createdAt,
          },
          delegatedUser: null,
          scopes: ["read"],
        },
        accessSubject: { type: "service_account", serviceAccountId: serviceAccount.id },
        user: null,
        locale: "en",
        requestId: "req-test",
        origin: "app",
        signal: new AbortController().signal,
      };

      const listed = await invokeQuery("venue.list", { limit: 25 }, context);
      expect(listed.ok && listed.data.data).toEqual([expect.objectContaining({ id: boundVenueShortId, permission: "read" })]);
      const searched = await invokeQuery("venue.search", { query: "Agent Venue", tags: [], limit: 25 }, context);
      expect(searched.ok && searched.data.data).toEqual([expect.objectContaining({ ref: { type: "venue.venue", id: boundVenueShortId } })]);
      const crossVenue = await invokeQuery("venue.read", { id: otherVenueShortId }, context);
      expect(crossVenue).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
      const userOnlyAction = await invokeAction(
        "assignment.signup_free",
        { startsAt: new Date(Date.now() + 86_400_000).toISOString(), endsAt: new Date(Date.now() + 90_000_000).toISOString() },
        { ...context, target: { type: "venue.venue", id: boundVenueShortId } },
      );
      expect(userOnlyAction).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
    } finally {
      await sql`DELETE FROM venue.venues WHERE id IN (${boundVenueId}::uuid, ${otherVenueId}::uuid)`;
      for (const accessId of accessIds) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${serviceAccount.id}::uuid`;
    }
  });

  postgresTest("lets agent service accounts use their own Venue grants", async () => {
    const suffix = crypto.randomUUID();
    const grantedVenueId = crypto.randomUUID();
    const privateVenueId = crypto.randomUUID();
    const grantedVenueShortId = newShortId();
    const privateVenueShortId = newShortId();
    const [agent] = await sql<{ id: string; createdAt: string }[]>`
      INSERT INTO auth.service_accounts (name, kind)
      VALUES ('Venue capability agent test', 'agent')
      RETURNING id::text AS id, created_at::text AS "createdAt"
    `;
    if (!agent) throw new Error("Failed to create agent Venue fixture");
    let accessId: string | null = null;

    try {
      await sql`
        INSERT INTO venue.venues (id, short_id, slug, name, public_enabled)
        VALUES
          (${grantedVenueId}::uuid, ${grantedVenueShortId}, ${`granted-agent-venue-${suffix}`}, 'Granted Agent Venue', false),
          (${privateVenueId}::uuid, ${privateVenueShortId}, ${`private-agent-venue-${suffix}`}, 'Private Agent Venue', false)
      `;
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission)
        VALUES (${agent.id}::uuid, 'write'::auth.permission_level)
        RETURNING id::text AS id
      `;
      accessId = access!.id;
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${grantedVenueId}::uuid, ${accessId}::uuid)`;

      const context: CapabilityExecutionContext = {
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: agent.id,
            name: "Venue capability agent test",
            kind: "agent",
            status: "active",
            delegatedUserId: null,
            appId: null,
            resourceType: null,
            resourceId: null,
            createdBy: null,
            createdAt: agent.createdAt,
          },
          delegatedUser: null,
          scopes: ["read"],
        },
        accessSubject: { type: "service_account", serviceAccountId: agent.id },
        user: null,
        locale: "en",
        requestId: "req-test",
        origin: "app",
        signal: new AbortController().signal,
      };

      // The `write` grant is capped by the token's `read` scope.
      const listed = await invokeQuery("venue.list", { limit: 25 }, context);
      expect(listed.ok && listed.data.data).toEqual([expect.objectContaining({ id: grantedVenueShortId, permission: "read" })]);
      const read = await invokeQuery("venue.read", { id: grantedVenueShortId }, context);
      expect(read).toMatchObject({ ok: true, data: { data: { view: { permission: "read" } } } });
      await sql`UPDATE auth.access SET permission='admin' WHERE id=${accessId}::uuid`;
      if (context.actor.kind !== "service_account") throw new Error("Expected service-account fixture");
      const managedContext = { ...context, actor: { ...context.actor, scopes: ["admin"] } } satisfies CapabilityExecutionContext;
      expect(await invokeQuery("venue.read", { id: grantedVenueShortId }, managedContext)).toMatchObject({
        ok: true,
        data: { data: { view: { permission: "admin" } } },
      });
      expect(await invokeQuery("venue.read", { id: grantedVenueShortId }, context)).toMatchObject({
        ok: true,
        data: { data: { view: { permission: "read" } } },
      });
      const ungranted = await invokeQuery("venue.read", { id: privateVenueShortId }, context);
      expect(ungranted).toMatchObject({ ok: false, error: { status: 404 } });
    } finally {
      await sql`DELETE FROM venue.venues WHERE id IN (${grantedVenueId}::uuid, ${privateVenueId}::uuid)`;
      if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${agent.id}::uuid`;
    }
  });

  test("compiles the declared capability manifest", () => {
    expect(() => compileCapabilityManifest("venue", venueCapabilities)).not.toThrow();
  });
});

describe("Venue capability entry", () => {
  testFor("database")("Venue review and execution reject a template or assignment outside the target", async () => {
    const venue = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      slug: "harbor",
      name: "Harbor Cafe",
      icon: "ti ti-building",
      description: null,
      timezone: "Europe/Berlin",
      openMode: "regular" as const,
      signupMode: "both" as const,
      publicEnabled: false,
      feedbackEnabled: false,
      accentColor: "#123456",
      logoBase64: null,
      bannerBase64: null,
      permission: "write" as const,
      createdAt: "2026-10-01T10:00:00Z",
      updatedAt: "2026-10-01T10:00:00Z",
    };
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(permission) VALUES ('write') RETURNING id`;
    if (!grant) throw new Error("Missing grant");
    const permissions = await resolvePermissionSet({ accessSubject: null }, { venue: [grant.id] });
    const resolve = spyOn(venuePermissions, "resolveVenuePermissions").mockResolvedValue({ ok: true, data: { id: venue.id, permissions } });
    const read = spyOn(venueService.venues, "read").mockResolvedValue({ ok: true, data: venue });
    const owned = spyOn(venueService.publicResources, "resolveOwned").mockResolvedValue(null);
    const context = {
      ...userContext(testUser("11111111-1111-4111-8111-111111111111", "target")),
      target: { type: "venue.venue", id: "VenueA" },
    };
    try {
      for (const localId of ["assignment.signup", "assignment.cancel"] as const) {
        const action: CapabilityActionDefinition = venueCapabilities.actions[localId];
        const input = localId === "assignment.signup" ? { templateId: "FromB1", date: "2026-11-02" } : { assignmentId: "FromB2" };
        expect(await action.review!(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        expect(await action.run(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      }
      expect(owned.mock.calls.map(([table, id, resource]) => [table, id, resource])).toEqual([
        ["templates", venue.id, "FromB1"],
        ["templates", venue.id, "FromB1"],
        ["assignments", venue.id, "FromB2"],
        ["assignments", venue.id, "FromB2"],
      ]);
      expect(resolve.mock.calls.every(([id]) => id === "VenueA")).toBe(true);
    } finally {
      await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
      resolve.mockRestore();
      read.mockRestore();
      owned.mockRestore();
    }
  });

  testFor("database")("a Code account may read a public Venue but no non-public Venue without its own grant", async () => {
    setSystemTime(new Date("2026-11-04T12:00:00Z"));
    const id = "Venue1";
    const venue = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      slug: "public-fixture",
      name: "Public fixture",
      icon: "ti ti-building",
      description: null,
      timezone: "Europe/Berlin",
      openMode: "regular" as const,
      signupMode: "both" as const,
      publicEnabled: true,
      feedbackEnabled: false,
      accentColor: "#123456",
      logoBase64: null,
      bannerBase64: null,
      permission: "none" as const,
      createdAt: "2026-10-01T10:00:00Z",
      updatedAt: "2026-10-01T10:00:00Z",
    };
    const serviceAccountId = "11111111-1111-4111-8111-111111111111";
    const context: CapabilityExecutionContext = {
      actor: {
        kind: "service_account",
        serviceAccount: {
          id: serviceAccountId,
          name: "Code fixture",
          kind: "code",
          status: "active",
          delegatedUserId: null,
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: "2026-10-01T10:00:00Z",
        },
        delegatedUser: null,
        scopes: ["read", "write"],
      },
      accessSubject: { type: "service_account", serviceAccountId },
      user: null,
      locale: "en",
      requestId: "code-public-venue",
      origin: "app",
      signal: new AbortController().signal,
    };
    const permissions = await resolvePermissionSet({ accessSubject: null }, { venue: [] });
    const resolve = spyOn(venuePermissions, "resolveVenuePermissions").mockResolvedValue({ ok: true, data: { id: venue.id, permissions } });
    const read = spyOn(venueService.venues, "read").mockResolvedValue({ ok: true, data: venue });
    const status = spyOn(venueService, "status").mockResolvedValue({
      ok: true,
      data: {
        venue,
        open: false,
        spontaneousOpen: false,
        statusLabel: "Closed",
        todayLabel: "Closed today",
        nextOpeningLabel: null,
        activeWindowLabel: null,
        upcomingOpenings: [],
        upcomingExceptions: [],
        now: { date: "2026-08-11", state: "closed", until: null, today: [], tomorrow: [], next: null, exception: null, regular: [] },
        openingRules: [],
        sections: [],
      },
    });
    try {
      for (const localId of ["venue.read", "venue.status"] as const) {
        const input = localId === "venue.read" ? { id } : { venueId: id };
        expect((await invokeQuery(localId, input, context)).ok).toBe(true);
        read.mockResolvedValueOnce({ ok: true, data: { ...venue, publicEnabled: false } });
        const denied = await invokeQuery(localId, input, context);
        expect(denied).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        expect(denied).not.toHaveProperty("data");
      }
      expect(status).toHaveBeenCalledTimes(1);
      expect(
        resolve.mock.calls.every(
          ([, scope]) =>
            "subject" in scope && scope.subject?.type === "service_account" && scope.subject.serviceAccountId === serviceAccountId,
        ),
      ).toBe(true);
    } finally {
      resolve.mockRestore();
      read.mockRestore();
      status.mockRestore();
      setSystemTime();
    }
  });
});
