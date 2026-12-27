import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate as migrateOutgoingMail } from "./outgoing-mail";
import { migrate } from "./outgoing-mail-access";

databaseSuite()("stored mail that carries access", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("outgoing_mail_access");
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });
  /** The table as an earlier version left it: no marker, no trigger, nothing recorded. */
  const earlierVersion = async () => {
    await sql`DROP TRIGGER outgoing_mail_messages_protect_access ON outgoing_mail.messages`.simple();
    await sql`DROP FUNCTION outgoing_mail.protect_access_mail()`.simple();
    await sql`ALTER TABLE outgoing_mail.messages DROP COLUMN carries_access`.simple();
    await sql`DELETE FROM settings.migrations WHERE name = 'outgoing-mail-access-v1'`;
  };
  beforeEach(async () => {
    await sql`DELETE FROM outgoing_mail.messages`;
    await sql`DELETE FROM notifications.events`;
  });
  const deliveryOf = async (definitionId: string) => {
    const [appId, kind] = definitionId.split(".") as [string, string];
    await sql`INSERT INTO notifications.definitions(id, app_id, kind, label, description, recipient_kind)
      VALUES (${definitionId}, ${appId}, ${kind}, ${kind}, ${kind}, 'email') ON CONFLICT DO NOTHING`;
    const [event] = await sql<
      { id: string }[]
    >`INSERT INTO notifications.events(definition_id, recipient_email, recipient_key, idempotency_key, title)
      VALUES (${definitionId}, 'reader@example.test', 'email:reader@example.test', ${crypto.randomUUID()}, 'Title') RETURNING id`;
    const [delivery] = await sql<
      { id: string }[]
    >`INSERT INTO notifications.deliveries(event_id, channel, destination_key, destination_label, status)
      VALUES (${event!.id}::uuid, 'email', 'key', 'r***@example.test', 'delivered') RETURNING id`;
    return `notification-delivery:${delivery!.id}`;
  };
  /** Writes a mail as an earlier version does, without naming the marker. */
  const store = async (key: string | null, status = "sent", appId = "core") => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO outgoing_mail.messages(id, app_id, profile_key, lane, idempotency_key, to_addresses, recipient_count, subject,
        text_body, html_body, headers, message_id_header, status, deadline_at)
      VALUES (${id}::uuid, ${appId}, 'sender', 'immediate', ${key}, ARRAY['reader@example.test'], 1, 'Subject',
        'text', '<p>html</p>', '{"x-example":"1"}', ${id}, ${status}, now() + INTERVAL '1 day')`;
    return id;
  };
  type Stored = { subject: string; status: string; text_body: string | null; html_body: string | null; headers: unknown; purged: boolean };
  const read = async (id: string) => {
    const [row] = await sql<Stored[]>`SELECT subject, status, text_body, html_body, headers, content_purged_at IS NOT NULL AS purged
      FROM outgoing_mail.messages WHERE id = ${id}::uuid`;
    return row!;
  };
  const removed = (status: string) => ({ subject: "Subject", status, text_body: null, html_body: null, headers: null, purged: true });
  const complete = (status: string) =>
    expect.objectContaining({ subject: "Subject", status, text_body: "text", html_body: "<p>html</p>", purged: false });

  test("an update removes the content of exactly these mails, keeps their entries, and does so once", async () => {
    await earlierVersion();
    const link = await store(await deliveryOf("core.magicLink"));
    const password = await store(await deliveryOf("accounts.freeIpaWelcome"), "failed");
    const waiting = await store(await deliveryOf("core.passwordReset"), "queued");
    const notice = await store(await deliveryOf("core.newBrowserSignIn"));
    const message = await store(await deliveryOf("accounts.administrativeMessage"), "queued");
    const batch = await store(null);
    // Another application may choose any key for its own mail.
    const foreign = await store(await deliveryOf("core.loginLink"), "sent", "inventory");

    const lines: unknown[][] = [];
    const print = spyOn(console, "log").mockImplementation((...line) => void lines.push(line));
    try {
      await migrateOutgoingMail();
      await migrate();
    } finally {
      print.mockRestore();
    }
    expect(lines).toContainEqual([
      "[core:outgoing-mail]",
      "Removing the content of stored mail that carries access",
      { mails: 3, withContent: 3 },
    ]);
    expect(await read(link)).toEqual(removed("sent"));
    expect(await read(password)).toEqual(removed("failed"));
    expect(await read(waiting)).toEqual(complete("queued"));
    for (const [id, status] of [
      [notice, "sent"],
      [message, "queued"],
      [batch, "sent"],
      [foreign, "sent"],
    ] as const)
      expect(await read(id)).toEqual(complete(status));
    const marked = await sql<{ id: string }[]>`SELECT id FROM outgoing_mail.messages WHERE carries_access`;
    expect(marked.map((row) => row.id).sort()).toEqual([link, password, waiting].sort());

    const state = () => sql`SELECT * FROM outgoing_mail.messages ORDER BY id`;
    const before = await state();
    await migrateOutgoingMail();
    await migrate();
    expect(await state()).toEqual(before);

    // The waiting mail still goes out complete, and loses its content with that.
    await sql`UPDATE outgoing_mail.messages SET status = 'sending' WHERE id = ${waiting}::uuid`;
    expect(await read(waiting)).toEqual(complete("sending"));
    await sql`UPDATE outgoing_mail.messages SET status = 'sent' WHERE id = ${waiting}::uuid`;
    expect(await read(waiting)).toEqual(removed("sent"));
  });

  test("a process of the earlier version stores such a mail, and it is marked all the same", async () => {
    const link = await store(await deliveryOf("accounts.loginLink"), "queued");
    const notice = await store(await deliveryOf("core.deviceEnrollment"), "queued");
    const marked = await sql<{ id: string }[]>`SELECT id FROM outgoing_mail.messages WHERE carries_access`;
    expect(marked.map((row) => row.id)).toEqual([link]);
    await sql`UPDATE outgoing_mail.messages SET status = 'cancelled'`;
    expect(await read(link)).toEqual(removed("cancelled"));
    expect(await read(notice)).toEqual(complete("cancelled"));
  });

  test("an interrupted update finishes on the next start", async () => {
    await earlierVersion();
    const first = await store(await deliveryOf("core.magicLink"));
    const second = await store(await deliveryOf("core.magicLink"));
    await migrateOutgoingMail();
    await sql`UPDATE outgoing_mail.messages SET carries_access = true WHERE id = ${first}::uuid`;
    await migrate();
    for (const id of [first, second]) expect(await read(id)).toEqual(removed("sent"));
  });
});
