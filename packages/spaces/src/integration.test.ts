import { describe, expect, test } from "bun:test";
import { CalendarInvitationImportResultSchema, CalendarInvitationPreviewSchema, SpacesMailDestinationContextSchema } from "./integration";

const legacyUuid = "11111111-1111-4111-8111-111111111111";

describe("Mail invitation integration contracts", () => {
  test("uses short IDs for Spaces and Mail resources", () => {
    const existing = {
      invitation: {
        method: "request",
        uid: "planning@example.com",
        sequence: 1,
        status: "confirmed",
        title: "Planning",
        description: null,
        location: null,
        url: null,
        startsAt: "2026-08-11T08:00:00.000Z",
        endsAt: "2026-08-11T09:00:00.000Z",
        allDay: false,
        recurrenceRule: null,
        organizer: null,
        attendees: [],
      },
      response: null,
      existing: {
        itemId: "event1",
        spaceId: "space1",
        href: "/app/spaces/space1?item=event1",
        sequence: 1,
        method: "request",
      },
    };
    expect(CalendarInvitationPreviewSchema.safeParse(existing).success).toBeTrue();
    expect(
      CalendarInvitationPreviewSchema.safeParse({ ...existing, existing: { ...existing.existing, itemId: legacyUuid } }).success,
    ).toBeFalse();
    expect(
      CalendarInvitationPreviewSchema.safeParse({
        ...existing,
        existing: { ...existing.existing, href: `/app/spaces/${legacyUuid}?item=${legacyUuid}` },
      }).success,
    ).toBeFalse();
    expect(
      CalendarInvitationImportResultSchema.safeParse({
        itemId: "event1",
        spaceId: "space1",
        href: "/app/spaces/space1?item=event1",
        outcome: "created",
      }).success,
    ).toBeTrue();
    expect(
      CalendarInvitationImportResultSchema.safeParse({
        itemId: "event1",
        spaceId: "space1",
        href: "/app/spaces/space1?item=other1",
        outcome: "created",
      }).success,
    ).toBeFalse();
    expect(
      SpacesMailDestinationContextSchema.safeParse({
        selectedSpaceId: "space1",
        items: [{ id: "space1", name: "Planning", color: "#3b82f6" }],
      }).success,
    ).toBeTrue();
    expect(SpacesMailDestinationContextSchema.safeParse({ selectedSpaceId: legacyUuid, items: [] }).success).toBeFalse();
  });
});
