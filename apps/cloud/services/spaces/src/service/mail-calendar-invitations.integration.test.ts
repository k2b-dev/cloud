import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import * as capabilityServer from "@k2b/cloud/capabilities/server";
import { type CapabilityExecutionContext, type CapabilityInvocationResult, capabilityResultSchema, type User } from "@k2b/cloud/contracts";
import { err, fail, type Result } from "@k2b/stdlib";
import { withAuthority } from "@/permissions.test-fixture";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../../../mail/src/lib/short-id";
import type { MailRequestContext } from "../../../mail/src/service/auth";
import { createResponseDraft, importToSpace, preview } from "../../../mail/src/service/calendar-invitations";
import { createMailbox } from "../../../mail/src/service/mailboxes";
import { storeReadableBlob } from "../../../mail/src/service/message-blobs";
import { spacesCapabilities } from "../capabilities";
import {
  CalendarDestinationListInputSchema,
  CalendarInvitationImportCapabilityInputSchema,
  CalendarInvitationPreviewCapabilityInputSchema,
  CalendarInvitationResponseCommitCapabilityInputSchema,
  CalendarInvitationResponsePrepareInputSchema,
} from "../capability-contracts";
import { type FixtureEvent, invitationText, spacesEvents } from "./calendar-file.test-fixture";

// Spaces owns the invitation parser. Run with its aliases and Mail's isolated database/Sync fixture.
import "../../../mail/test/integration-preload";

const exchangeInvitation = readFileSync(
  new URL("../../../../../../scripts/fixtures/exchange-invitation.ics", import.meta.url),
  "utf8",
).replaceAll("\n", "\r\n");

const suite = suiteFor("database", "nats", "valkey");
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const at = "2026-12-03T08:00:00.000Z";

suite("Mail Exchange invitations through the Spaces capability contract", () => {
  let user: User;
  let context: MailRequestContext;
  let mailboxId: string;
  let spaceId: string;
  let spacePublicId: string;
  const blobIds: string[] = [];
  const accessIds: string[] = [];
  let transport: ReturnType<typeof spyOn>;

  beforeAll(async () => {
    const uid = `exchange-fixture-${newShortId()}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${uid}, 'local', 'user', 'Fixture Attendee', 'attendee@example.test') RETURNING id`;
    if (!row) throw new Error("Missing fixture user");
    user = {
      id: row.id,
      uid,
      provider: "local",
      profile: "user",
      roles: ["user"],
      displayName: "Fixture Attendee",
      givenname: "Fixture",
      sn: "Attendee",
      mail: "attendee@example.test",
      avatarHash: null,
      accountExpires: null,
      lastLoginLocal: null,
      ipa: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    context = { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
    mailboxId = value(await createMailbox(context, { name: `Exchange fixture ${newShortId()}` })).id;
    await sql`INSERT INTO mail.sender_identities
      (short_id, mailbox_id, label, display_name, from_address, automation_policy, status, is_default)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Fixture', 'Fixture Attendee', 'attendee@example.test', 'disabled', 'verified', true)`;
    spacePublicId = newShortId();
    const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name, color)
      VALUES (${spacePublicId}, 'Exchange fixture', '#3b82f6') RETURNING id`;
    if (!space) throw new Error("Missing fixture Space");
    spaceId = space.id;
    const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${user.id}::uuid, 'write') RETURNING id`;
    if (!access) throw new Error("Missing fixture grant");
    accessIds.push(access.id);
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access.id}::uuid)`;
    await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done)
      VALUES (${newShortId()}, ${spaceId}::uuid, 'Calendar', 1024, false)`;

    // Replace only the cross-process transport. Real producer inputs, handlers,
    // permissions, persistence and consumer result schemas remain in the path.
    transport = spyOn(capabilityServer, "invokeCapabilityWithDataSchema").mockImplementation(async (call, schema) => {
      const execution: CapabilityExecutionContext = withAuthority({
        ...context,
        user,
        locale: "de",
        requestId: "exchange-fixture-request",
        origin: "app",
        signal: new AbortController().signal,
        target: call.target,
      });
      let result: CapabilityInvocationResult<unknown>;
      switch (call.capabilityId) {
        case "calendar-destination.list":
          result = await spacesCapabilities.queries[call.capabilityId].run(CalendarDestinationListInputSchema.parse(call.input), execution);
          break;
        case "calendar-invitation.preview":
          result = await spacesCapabilities.queries[call.capabilityId].run(
            CalendarInvitationPreviewCapabilityInputSchema.parse(call.input),
            execution,
          );
          break;
        case "calendar-invitation.import":
          result = await spacesCapabilities.actions[call.capabilityId].run(
            CalendarInvitationImportCapabilityInputSchema.parse(call.input),
            execution,
          );
          break;
        case "calendar-invitation.response.prepare":
          result = await spacesCapabilities.queries[call.capabilityId].run(
            CalendarInvitationResponsePrepareInputSchema.parse(call.input),
            execution,
          );
          break;
        case "calendar-invitation.response.commit":
          result = await spacesCapabilities.actions[call.capabilityId].run(
            CalendarInvitationResponseCommitCapabilityInputSchema.parse(call.input),
            execution,
          );
          break;
        default:
          return fail(err.badInput(`Unexpected fixture capability: ${call.capabilityId}`));
      }
      return result.ok ? { ok: true, data: capabilityResultSchema(schema).parse(result.data) } : result;
    });
  });

  afterAll(async () => {
    transport?.mockRestore();
    const mailboxGrants = await sql<
      { access_id: string }[]
    >`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
    await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    await sql`DELETE FROM spaces.spaces WHERE id = ${spaceId}::uuid`;
    for (const id of [...accessIds, ...mailboxGrants.map((grant) => grant.access_id)])
      await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    for (const id of blobIds) await sql`DELETE FROM mail.message_part_blobs WHERE id = ${id}::uuid`;
    if (user) await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  });

  const message = async (calendar: string) => {
    const blob = await storeReadableBlob(Readable.from([Buffer.from(calendar)]));
    blobIds.push(blob.id);
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Partner planning', ${at}) RETURNING id`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${newShortId()}@example.test>`}, 'Partner planning', ${at},
        ${blob.byteLength}, ${blob.contentHash}, 'complete') RETURNING id`;
    if (!conversation || !message) throw new Error("Missing fixture message");
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation.id}::uuid, ${message.id}::uuid, 0, 'headers')`;
    const [part] = await sql<{ id: string }[]>`INSERT INTO mail.message_parts
      (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
      VALUES (${message.id}::uuid, '1', 'text/calendar', 'attachment', 'invite.ics', ${blob.byteLength}, ${blob.id}::uuid, 'complete') RETURNING id`;
    if (!part) throw new Error("Missing fixture attachment");
    await sql`INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, size_bytes, blob_id)
      VALUES (${newShortId()}, ${message.id}::uuid, ${part.id}::uuid, 'invite.ics', 'text/calendar', 'attachment', ${blob.byteLength}, ${blob.id}::uuid)`;
    return { context, mailboxId, messageId: message.id, request: {} };
  };

  test("previews, imports idempotently and responds using the linked writable Space without a mailbox default", async () => {
    setSystemTime(new Date(at));
    try {
      const params = await message(exchangeInvitation);
      expect(value(await preview(params))).toMatchObject({
        invitation: { startsAt: "2026-12-10T08:00:00.000Z", endsAt: "2026-12-10T09:00:00.000Z", recurrenceRule: null },
        existing: null,
      });
      const imported = value(await importToSpace({ ...params, spaceId: spacePublicId }));
      expect(imported).toMatchObject({ outcome: "created", spaceId: spacePublicId });
      expect(value(await importToSpace({ ...params, spaceId: spacePublicId }))).toMatchObject({
        outcome: "unchanged",
        itemId: imported.itemId,
      });
      const draft = value(await createResponseDraft({ ...params, participationStatus: "accepted", idempotencyKey: crypto.randomUUID() }));
      expect(draft.to).toEqual([{ name: "Fixture Organizer", address: "organizer@example.test" }]);
      expect(draft.attachments).toHaveLength(1);
      const [attachment] = await sql<{ bytes: Uint8Array }[]>`SELECT chunk.bytes FROM mail.draft_attachments attachment
        JOIN mail.message_part_chunks chunk ON chunk.blob_id = attachment.blob_id
        WHERE attachment.draft_id = ${draft.id}::uuid ORDER BY chunk.position`;
      if (!attachment) throw new Error("Missing response attachment");
      const response = Buffer.from(attachment.bytes).toString("utf8");
      expect(response).toContain("METHOD:REPLY");
      expect(response).toContain("PARTSTAT=ACCEPTED");
      expect(response).toContain("UID:exchange-teams-fixture@example.test");
      expect(response).toContain("DTSTART:20261210T080000Z");
      expect(value(await preview(params))).toMatchObject({ response: { participationStatus: "accepted", state: "drafted" } });
    } finally {
      setSystemTime();
    }
  });

  test("reports the real unsupported zone for preview, import and response, even without a destination", async () => {
    const params = await message(
      exchangeInvitation
        .replaceAll("W. Europe Standard Time", "Unknown Partner Time")
        .replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r?\n/u, ""),
    );
    for (const result of [
      await preview(params),
      await importToSpace({ ...params, spaceId: spacePublicId }),
      await createResponseDraft({ ...params, participationStatus: "accepted", idempotencyKey: crypto.randomUUID() }),
    ]) {
      expect(result).toMatchObject({
        ok: false,
        error: { status: 400, message: "Die Kalender-Zeitzone wird nicht unterstützt: Unknown Partner Time" },
      });
    }
  });

  test("requires a destination for a new invitation and accepts an explicit writable Space", async () => {
    setSystemTime(new Date(at));
    try {
      const params = await message(exchangeInvitation.replace("exchange-teams-fixture@example.test", "explicit-space@example.test"));
      const response = { ...params, participationStatus: "accepted" as const, idempotencyKey: crypto.randomUUID() };
      expect(await createResponseDraft(response)).toMatchObject({
        ok: false,
        error: { status: 400, message: "Choose a destination Space or set the mailbox calendar default before responding" },
      });
      expect(value(await createResponseDraft({ ...response, spaceId: spacePublicId })).attachments).toHaveLength(1);
    } finally {
      setSystemTime();
    }
  });

  test("reports invalid custom time zone definitions for preview, import and response", async () => {
    const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", "Custom Partner Time");
    for (const invalid of [
      calendar.replaceAll(/RRULE:[^\r\n]+/gu, "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30"),
      calendar.replace("BEGIN:STANDARD", "not-a-property\r\nBEGIN:STANDARD"),
    ]) {
      const params = await message(invalid);
      for (const result of [
        await preview(params),
        await importToSpace({ ...params, spaceId: spacePublicId }),
        await createResponseDraft({ ...params, participationStatus: "accepted", idempotencyKey: crypto.randomUUID() }),
      ]) {
        expect(result).toMatchObject({
          ok: false,
          error: { status: 400, message: "Die Zeitzonendefinition der Kalendereinladung ist ungültig." },
        });
      }
    }
  });

  const morning = { startsAt: "2027-01-04T08:00:00Z", endsAt: "2027-01-04T09:00:00Z" };
  const wholeDay = { startsAt: "2027-01-04T23:00:00Z", endsAt: "2027-01-05T22:59:59.999Z", allDay: true };
  test.each<[string, FixtureEvent]>([
    ["single event", morning],
    ["daily event", { ...morning, rrule: "FREQ=DAILY;COUNT=5" }],
    ["weekly event", { ...morning, rrule: "FREQ=WEEKLY" }],
    ["weekly event with days", { ...morning, rrule: "FREQ=WEEKLY;BYDAY=SU,MO,WE;UNTIL=20270630T215959Z" }],
    ["event on Sunday and Monday of every second week", { ...morning, rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO" }],
    ["monthly event", { ...morning, rrule: "FREQ=MONTHLY" }],
    ["yearly event", { ...morning, rrule: "FREQ=YEARLY" }],
    ["all-day event", wholeDay],
    ["weekly all-day event", { ...wholeDay, rrule: "FREQ=WEEKLY;UNTIL=20270630T215959Z" }],
    ["all-day event on Sunday and Tuesday of every second week", { ...wholeDay, rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU" }],
    ["monthly all-day event", { ...wholeDay, rrule: "FREQ=MONTHLY" }],
    ["yearly all-day event", { ...wholeDay, rrule: "FREQ=YEARLY" }],
  ])("takes the invitation, update and cancellation that Spaces sends for a %s", async (name, event) => {
    const timeZone = "Europe/Berlin";
    const uid = `${name.replaceAll(" ", "-")}@spaces.cloud`;
    const attendees = [{ name: "Fixture Attendee", address: "attendee@example.test" }];
    const later = (date: string) => new Date(Date.parse(date) + 7 * 86_400_000).toISOString();
    const moved = { ...event, startsAt: later(event.startsAt), endsAt: later(event.endsAt) };
    const send = (sent: FixtureEvent, sequence: number, method: "request" | "cancel" = "request") =>
      message(invitationText(timeZone, sent, { uid, sequence, method, attendees }));
    const saved = async () => {
      const [item] = await sql<{ starts_at: Date; ends_at: Date; all_day: boolean; recurrence_rrule: string | null }[]>`
        SELECT item.starts_at, item.ends_at, item.all_day, item.recurrence_rrule
        FROM spaces.items item JOIN spaces.calendar_invitation_sources link ON link.item_id = item.id
        WHERE link.calendar_uid = ${uid}`;
      if (!item) throw new Error("Missing imported event");
      const read = { startsAt: item.starts_at.toISOString(), endsAt: item.ends_at.toISOString(), allDay: item.all_day };
      const zone = item.all_day ? "UTC" : timeZone;
      return spacesEvents(zone, { ...read, rrule: item.recurrence_rrule ?? undefined }, "2027-01-01", "2029-01-01");
    };
    const sentDates = (sent: FixtureEvent) => spacesEvents(timeZone, sent, "2027-01-01", "2029-01-01");

    setSystemTime(new Date(at));
    try {
      const request = await send(event, 0);
      expect(value(await importToSpace({ ...request, spaceId: spacePublicId }))).toMatchObject({ outcome: "created" });
      expect(await saved()).toEqual(sentDates(event));
      for (const participationStatus of ["accepted", "tentative", "declined"] as const)
        expect(
          value(await createResponseDraft({ ...request, participationStatus, idempotencyKey: crypto.randomUUID() })).attachments,
        ).toHaveLength(1);

      expect(value(await importToSpace({ ...(await send(moved, 1)), spaceId: spacePublicId }))).toMatchObject({ outcome: "updated" });
      expect(await saved()).toEqual(sentDates(moved));

      const cancellation = await send(moved, 2, "cancel");
      expect(value(await importToSpace({ ...cancellation, spaceId: spacePublicId }))).toMatchObject({ outcome: "cancelled" });
    } finally {
      setSystemTime();
    }
  });

  test("rechecks write access when following an invitation's existing Space", async () => {
    const params = await message(exchangeInvitation.replace("exchange-teams-fixture@example.test", "revoked-space@example.test"));
    value(await importToSpace({ ...params, spaceId: spacePublicId }));
    await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${accessIds[0]}::uuid`;
    try {
      expect(await createResponseDraft({ ...params, participationStatus: "accepted", idempotencyKey: crypto.randomUUID() })).toMatchObject({
        ok: false,
        // The Spaces capability hides targets without the required write access.
        error: { status: 404 },
      });
    } finally {
      await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${accessIds[0]}::uuid`;
    }
  });
});
