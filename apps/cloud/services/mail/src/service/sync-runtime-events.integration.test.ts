import { beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import type { AppEventEnvelope } from "@k2b/cloud/events";
import { appEventFixture, createAppEventTestHarness, deliverAppEvent } from "@k2b/cloud/events/testing";
import { accounts } from "@k2b/cloud/services";
import { createAppEventBroker } from "@k2b/cloud/services/app-events";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import { withAuthority } from "../permissions.test-fixture";
import type { ConnectorEnvelope } from "./connectors";
import { publishOwedReceivedEvent } from "./received-event";
import { ingestEnvelope } from "./sync-runtime";

const suite = suiteFor("database", "nats");

suite("Mail receipt events at the sync and event-service seams", () => {
  let mailboxId: string;
  let mailboxShortId: string;
  let remoteResourceId: string;
  const folders = new Map<string, string>();

  beforeAll(async () => {
    await migrate();
    createAppEventTestHarness("mail", mailCapabilities);
    const [mailbox] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Receipt event fixture') RETURNING id, short_id
    `;
    if (!mailbox) throw new Error("Mailbox fixture missing");
    mailboxId = mailbox.id;
    mailboxShortId = mailbox.short_id;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"e".repeat(64)}) RETURNING id
    `;
    if (!resource) throw new Error("Resource fixture missing");
    remoteResourceId = resource.id;
    for (const role of ["inbox", "all", "archive", "trash", "junk", "sent"]) {
      const [folder] = await sql<{ id: string }[]>`
        INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
        VALUES (${newShortId()}, ${remoteResourceId}::uuid, ${role}, ${role}, ${role}, 'current') RETURNING id
      `;
      if (!folder) throw new Error("Folder fixture missing");
      folders.set(role, folder.id);
    }
    await sql`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, from_address, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Own sender', 'own@example.test', 'verified')
    `;
    // The Mail integration preload owns and drops this entire disposable database.
  });

  const envelope = (uid: number, from = "sender@example.test"): ConnectorEnvelope => ({
    remoteRef: { kind: "imap", folderStableKey: "fixture", uidValidity: "1", uid: String(uid), modseq: "1" },
    providerMessageId: `receipt-${uid}`,
    providerThreadId: null,
    messageId: `<receipt-${uid}@example.test>`,
    inReplyTo: null,
    references: [],
    subject: `Private subject ${uid}`,
    sentAt: new Date("2026-11-01T12:00:00Z"),
    internalDate: new Date("2026-11-01T12:00:00Z"),
    sizeBytes: 100,
    flags: [],
    labels: [],
    addresses: {
      from: [{ name: "Private sender", address: from }],
      to: [{ name: null, address: "own@example.test" }],
      cc: [],
      bcc: [],
      replyTo: [],
    },
    mimeStructure: { type: "text/plain", part: "1" },
  });
  const folderId = (role: string): string => {
    const id = folders.get(role);
    if (!id) throw new Error(`Missing ${role} folder`);
    return id;
  };
  const ingest = (message: ConnectorEnvelope, role = "inbox", captureWorkflowTriggers = true) =>
    sql.begin((tx) => ingestEnvelope({ db: tx, mailboxId, remoteResourceId, folderId: folderId(role), message, captureWorkflowTriggers }));
  const pending = async (messageId: string): Promise<AppEventEnvelope[]> => {
    const [message] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.message_contents WHERE id = ${messageId}::uuid`;
    if (!message) throw new Error("Message fixture missing");
    return (
      await sql<{ payload: AppEventEnvelope }[]>`
      SELECT payload FROM events.outbox WHERE app_id = 'mail' AND kind = 'event'
        AND payload->'subject'->>'id' = ${message.short_id} ORDER BY seq
    `
    ).map((row) => row.payload);
  };

  test("historical selection excludes unsuitable copies and source resolution requires current mailbox read access", async () => {
    const incoming = await ingest(envelope(700), "inbox", false);
    await ingest(envelope(700), "archive", false);
    const excluded = await Promise.all([
      ingest(envelope(701), "junk", false),
      ingest(envelope(702, "own@example.test"), "inbox", false),
      ingest(envelope(703), "all", false),
      ingest(envelope(704), "sent", false),
    ]);
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,admin)
      VALUES(${`mail-code-${crypto.randomUUID()}`},'local','user',false) RETURNING id`;
    const user = await accounts.users.get({ id: person!.id });
    if (!user) throw new Error("Missing historical Mail reader");
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission)
      VALUES(${user.id}::uuid,'read') RETURNING id`;
    if (!grant) throw new Error("Missing historical mailbox grant");
    await sql`INSERT INTO mail.mailbox_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${grant.id}::uuid)`;
    const context: CapabilityExecutionContext = withAuthority({
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: user.id },
      user,
      locale: "en",
      requestId: "mail-code-history",
      origin: "app",
      signal: new AbortController().signal,
      target: { type: "mail.mailbox", id: mailboxShortId },
    });
    const selected = await mailCapabilities.queries["message.catchup"].run({ cutoffAt: "9999-01-01T00:00:00Z" }, context);
    if (!selected.ok) throw new Error(`Historical selection refused: ${selected.error.code}: ${selected.error.message}`);
    const [message] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.message_contents WHERE id=${incoming}::uuid`;
    const excludedRows = await sql<
      { short_id: string }[]
    >`SELECT short_id FROM mail.message_contents WHERE id=ANY(${`{${excluded.join(",")}}`}::uuid[])`;
    const ids = selected.data.data.items.map((item) => item.event.subject.id);
    expect(ids.filter((id) => id === message!.short_id)).toHaveLength(1);
    for (const row of excludedRows) expect(ids).not.toContain(row.short_id);
    const resolved = await mailCapabilities.queries["message.event"].run({ id: message!.short_id }, context);
    expect(resolved).toMatchObject({ ok: true, data: { data: { subject: { id: message!.short_id }, place: { id: mailboxShortId } } } });
    const outside = await mailCapabilities.queries["message.catchup"].run({ from: "2027-01-01T00:00:00Z" }, context);
    expect(outside).toMatchObject({ ok: true, data: { data: { items: [], nextCursor: null } } });
    // Administrator status is not mailbox read access. Exercise revocation of the actual grant.
    await sql`DELETE FROM mail.mailbox_access WHERE mailbox_id=${mailboxId}::uuid AND access_id=${grant.id}::uuid`;
    const denied = await mailCapabilities.queries["message.event"].run({ id: message!.short_id }, context);
    expect(denied).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await mailCapabilities.queries["message.event"].run({ id: newShortId() }, context)).toEqual(denied);
    expect(await mailCapabilities.queries["message.catchup"].run({ cutoffAt: "9999-01-01T00:00:00Z" }, context)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
  });

  /** The public ID of the conversation in which a message is stored now. */
  const conversationOf = async (messageId: string): Promise<string> => {
    const [row] = await sql<{ short_id: string }[]>`
      SELECT conversation.short_id FROM mail.conversation_messages link JOIN mail.conversations conversation ON conversation.id = link.conversation_id
      WHERE link.message_id = ${messageId}::uuid
    `;
    if (!row) throw new Error("Conversation fixture missing");
    return row.short_id;
  };
  /** A person moves a message alone into a new conversation. */
  const moveToNewConversation = async (messageId: string): Promise<string> => {
    const shortId = newShortId();
    await sql.begin(async (tx) => {
      const [conversation] = await tx<{ id: string }[]>`
        INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
        VALUES (${shortId}, ${mailboxId}::uuid, 'Moved', '2026-11-01T12:00:00Z') RETURNING id
      `;
      await tx`UPDATE mail.conversation_messages SET conversation_id = ${conversation!.id}::uuid, added_by = 'manual' WHERE message_id = ${messageId}::uuid`;
    });
    return shortId;
  };
  const accessFor = async (principal: { user: string } | { account: string }, scope: "mailbox" | "assigned"): Promise<void> => {
    const [grant] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${"user" in principal ? principal.user : null}::uuid, ${"account" in principal ? principal.account : null}::uuid, 'read') RETURNING id
    `;
    if (scope === "mailbox")
      await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${grant!.id}::uuid)`;
    else await sql`INSERT INTO mail.mailbox_assigned_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${grant!.id}::uuid)`;
  };
  const personContext = async (): Promise<CapabilityExecutionContext & { user: NonNullable<CapabilityExecutionContext["user"]> }> => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, admin)
      VALUES (${`mail-event-${crypto.randomUUID()}`}, 'local', 'user', false) RETURNING id`;
    const user = await accounts.users.get({ id: person!.id });
    if (!user) throw new Error("Person fixture missing");
    return withAuthority({
      actor: { kind: "user" as const, user },
      accessSubject: { type: "user" as const, userId: user.id },
      user,
      locale: "en" as const,
      requestId: "mail-event-reader",
      origin: "app" as const,
      signal: new AbortController().signal,
      target: { type: "mail.mailbox", id: mailboxShortId },
    });
  };

  test("whoever may read the mail opens the conversation that its event names, and nobody else", async () => {
    const id = await ingest(envelope(800));
    const [event] = await pending(id);
    expect(event!.group).toEqual({ type: "mail.conversation", id: await conversationOf(id) });
    const [whole, assigned, elsewhere] = [await personContext(), await personContext(), await personContext()];
    await accessFor({ user: whole.user.id }, "mailbox");
    await accessFor({ user: assigned.user.id }, "assigned");
    await accessFor({ user: elsewhere.user.id }, "assigned");
    await sql`
      INSERT INTO mail.conversation_assignees (conversation_id, user_id)
      SELECT id, ${assigned.user.id}::uuid FROM mail.conversations WHERE short_id = ${event!.group!.id}
    `;
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES ('Mailbox reader', 'standalone') RETURNING id
    `;
    await accessFor({ account: account!.id }, "mailbox");
    const machine: CapabilityExecutionContext = withAuthority({
      ...whole,
      user: null,
      actor: {
        kind: "service_account" as const,
        delegatedUser: null,
        scopes: ["read"],
        credentialExpiresAt: "2099-01-01T00:00:00.000Z",
        serviceAccount: {
          id: account!.id,
          name: "Mailbox reader",
          kind: "standalone" as const,
          status: "active" as const,
          delegatedUserId: null,
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      },
      accessSubject: { type: "service_account" as const, serviceAccountId: account!.id },
    });
    for (const [reader, context, opens] of [
      ["the whole mailbox", whole, true],
      ["only this conversation", assigned, true],
      ["a service account", machine, true],
      ["other conversations only", elsewhere, false],
      ["no access", await personContext(), false],
    ] as const) {
      const message = await mailCapabilities.queries["message.read"].run({ id: event!.subject.id, waitForHydration: false }, context);
      const conversation = await mailCapabilities.queries["conversation.read"].run({ id: event!.group!.id }, context);
      expect({ reader, message: message.ok, conversation: conversation.ok }).toEqual({ reader, message: opens, conversation: opens });
      if (message.ok) expect(message.data.data.conversationId).toBe(event!.group!.id);
    }
  });

  test("older mail for Code names the conversation of today, and the event that was sent keeps its own", async () => {
    const id = await ingest(envelope(810));
    const context = await personContext();
    await accessFor({ user: context.user.id }, "mailbox");
    const [sent] = await pending(id);
    const envelopes = async (): Promise<AppEventEnvelope[]> => {
      const resolved = await mailCapabilities.queries["message.event"].run({ id: sent!.subject.id }, context);
      const selected = await mailCapabilities.queries["message.catchup"].run({ cutoffAt: "9999-01-01T00:00:00Z" }, context);
      const preview = await mailCapabilities.queries["message.event-preview"].run({ messageId: sent!.subject.id }, context);
      if (!resolved.ok || !selected.ok || !preview.ok) throw new Error("Older mail was refused");
      return [
        resolved.data.data,
        ...selected.data.data.items.filter((item) => item.event.subject.id === sent!.subject.id).map((item) => item.event),
        preview.data.data.event,
      ];
    };
    const { id: _id, time: _time, ...facts } = sent!;
    const before = await envelopes();
    expect(before).toHaveLength(3);
    for (const envelope of before) expect(envelope).toMatchObject(facts);
    const moved = await moveToNewConversation(id);
    expect(moved).not.toBe(sent!.group!.id);
    expect(await envelopes()).toEqual(before.map((envelope) => ({ ...envelope, group: { type: "mail.conversation", id: moved } })));
    expect(await pending(id)).toEqual([sent!]);
    // Damaged data: the mail still comes, without a group.
    await sql`DELETE FROM mail.conversation_messages WHERE message_id = ${id}::uuid`;
    expect(await envelopes()).toEqual(before.map(({ group: _group, ...envelope }) => envelope));
  });

  test("a message without a conversation keeps owing its event, and its next copy starts it", async () => {
    const message = envelope(820);
    const id = await ingest(message, "all");
    const lost = await conversationOf(id);
    await sql`DELETE FROM mail.conversations WHERE short_id = ${lost}`;
    await sql.begin(async (tx) => {
      const [ref] = await tx<{ id: string }[]>`
        INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        VALUES (${folderId("inbox")}::uuid, ${id}::uuid, 2, 820) RETURNING id
      `;
      await tx`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id)
        VALUES (${ref!.id}::uuid, ${folderId("inbox")}::uuid, ${id}::uuid)`;
      await publishOwedReceivedEvent(tx, id);
    });
    expect(await pending(id)).toEqual([]);
    expect(await sql<{ receipt_pending: boolean }[]>`SELECT receipt_pending FROM mail.message_contents WHERE id = ${id}::uuid`).toEqual([
      { receipt_pending: true },
    ]);
    await ingest(message, "archive");
    await ingest(message, "archive");
    const events = await pending(id);
    expect(events.map((event) => event.group)).toEqual([{ type: "mail.conversation", id: await conversationOf(id) }]);
  });

  test("a message that somebody else puts into a conversation in the meantime names that conversation", async () => {
    const message = envelope(825);
    const id = await ingest(message, "all");
    await sql`DELETE FROM mail.conversations WHERE short_id = ${await conversationOf(id)}`;
    const theirs = newShortId();
    const linked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const other = sql.begin(async (tx) => {
      const [conversation] = await tx<{ id: string }[]>`
        INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
        VALUES (${theirs}, ${mailboxId}::uuid, 'Theirs', '2026-11-01T12:00:00Z') RETURNING id
      `;
      await tx`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
        VALUES (${conversation!.id}::uuid, ${id}::uuid, 0, 'heuristic')`;
      linked.resolve();
      await release.promise;
    });
    await Promise.race([linked.promise, other]);
    // This copy sees no conversation yet, chooses its own, and then waits for the other transaction.
    const arriving = ingest(message);
    const waits = async () =>
      (
        await sql`SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND query LIKE '%INSERT INTO mail.conversation_messages%'`
      ).length > 0;
    try {
      const deadline = performance.now() + 10_000;
      while (!(await waits())) {
        if (performance.now() > deadline) throw new Error("The arriving copy never waited");
        await Bun.sleep(20);
      }
    } finally {
      release.resolve();
    }
    await other;
    await arriving;
    expect(await conversationOf(id)).toBe(theirs);
    expect((await pending(id)).map((event) => event.group)).toEqual([{ type: "mail.conversation", id: theirs }]);
  });

  test("one receipt survives sync retry, labels and moves with public refs and the original placement identity", async () => {
    const message = envelope(1);
    const id = await ingest(message);
    expect(await ingest(message)).toBe(id);
    expect(await ingest({ ...message, labels: ["Later"] }, "archive")).toBe(id);
    const events = await pending(id);
    expect(events).toHaveLength(1);
    const [event] = events;
    const [stored] = await sql<{ short_id: string; receipt_id: string }[]>`
      SELECT message.short_id, ref.id AS receipt_id FROM mail.message_contents message
      JOIN mail.remote_message_refs ref ON ref.message_id = message.id
      WHERE message.id = ${id}::uuid AND ref.folder_id = ${folderId("inbox")}::uuid
    `;
    expect(event).toMatchObject({
      type: "mail.message.received",
      version: 1,
      source: "mail",
      subject: { type: "mail.message", id: stored!.short_id },
      place: { type: "mail.mailbox", id: mailboxShortId },
      group: { type: "mail.conversation", id: await conversationOf(id) },
      data: { receiptId: stored!.receipt_id },
    });
    expect(event!.data).toEqual({ receiptId: stored!.receipt_id });
    expect(JSON.stringify(event)).not.toContain("Private");
    await expect(deliverAppEvent(mailCapabilities, event!.type, event!)).rejects.toThrow("resource_events_unsupported");

    // Core validates the real Mail declaration and deduplicates broker redelivery by event ID.
    const broker = createAppEventBroker({
      db: sql,
      registry: async () => [
        {
          appId: "mail",
          appName: "Mail",
          appDescription: "Mail",
          appIcon: "mail",
          endpoint: "http://mail.test",
          manifest: compileCapabilityManifest("mail", mailCapabilities),
        },
      ],
    });
    await broker.accept(event, 1);
    await broker.accept(event, 2);
    expect(
      await sql<{ state: string; code: string | null }[]>`SELECT state, code FROM events.app_events WHERE id = ${event!.id}::uuid`,
    ).toEqual([{ state: "accepted", code: null }]);
    const fixture = appEventFixture(mailCapabilities, "message.received", {
      subject: "Msg123",
      place: "Box123",
      group: "Cnv123",
      data: { receiptId: stored!.receipt_id },
    });
    const [size] = await sql<{ bytes: number }[]>`SELECT octet_length(${JSON.stringify(fixture)}::text::jsonb::text) AS bytes`;
    expect(size?.bytes).toBe(370);
  });

  test("All Mail waits for the first non-All-Mail copy and never receives later copies again", async () => {
    const message = envelope(2);
    const id = await ingest(message, "all");
    expect(await pending(id)).toEqual([]);
    await ingest(message, "all");
    expect(await pending(id)).toEqual([]);
    await ingest(message, "inbox");
    await ingest(message, "archive");
    expect(await pending(id)).toHaveLength(1);
    const [ref] = await sql<{ id: string }[]>`
      SELECT id FROM mail.remote_message_refs WHERE message_id = ${id}::uuid AND folder_id = ${folderId("inbox")}::uuid
    `;
    expect((await pending(id))[0]!.data).toEqual({ receiptId: ref!.id });
  });

  test("concurrent copies claim one pending receipt", async () => {
    const message = envelope(3);
    const id = await ingest(message, "all");
    await Promise.all([ingest(message, "inbox"), ingest(message, "archive")]);
    expect(await pending(id)).toHaveLength(1);
  });

  for (const role of ["trash", "junk"]) {
    test(`${role} never emits a receipt, including an All Mail pending copy and later restoration`, async () => {
      for (const firstInAll of [false, true]) {
        const message = envelope((role === "trash" ? 10 : 20) + Number(firstInAll));
        const id = await ingest(message, firstInAll ? "all" : role);
        await ingest(message, role);
        await ingest(message, "inbox");
        expect(await pending(id)).toEqual([]);
      }
    });
  }

  test("outbound and self-sender messages do not receive, including when first seen in All Mail", async () => {
    for (const [uid, role] of [
      [30, "sent"],
      [31, "inbox"],
      [32, "all"],
    ] as const) {
      const message = envelope(uid, "OWN@example.test");
      const id = await ingest(message, role);
      await ingest(message, "inbox");
      expect(await pending(id)).toEqual([]);
    }
  });

  test("provider backfill/reconcile imports never become new receipts on retry or a later placement", async () => {
    for (const [uid, role] of [
      [40, "inbox"],
      [41, "all"],
    ] as const) {
      const message = envelope(uid);
      const id = await ingest(message, role, false);
      await ingest(message, role, true);
      await ingest(message, "archive", true);
      expect(await pending(id)).toEqual([]);
    }
    // A pending incremental receipt consumed by a non-triggering import stays consumed.
    const message = envelope(42);
    const id = await ingest(message, "all");
    await ingest(message, "inbox", false);
    await ingest(message, "archive", true);
    expect(await pending(id)).toEqual([]);
  });

  test("domain rollback rolls back publication and the receipt claim; retry publishes once", async () => {
    const message = envelope(50);
    const id = await ingest(message, "all");
    await expect(
      sql.begin(async (tx) => {
        await ingestEnvelope({ db: tx, mailboxId, remoteResourceId, folderId: folderId("inbox"), message, captureWorkflowTriggers: true });
        throw new Error("receipt rollback");
      }),
    ).rejects.toThrow("receipt rollback");
    expect(await pending(id)).toEqual([]);
    expect(await sql<{ receipt_pending: boolean }[]>`SELECT receipt_pending FROM mail.message_contents WHERE id = ${id}::uuid`).toEqual([
      { receipt_pending: true },
    ]);
    await ingest(message);
    await ingest(message);
    expect(await pending(id)).toHaveLength(1);
  });
});
