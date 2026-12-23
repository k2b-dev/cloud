import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { grantMailboxAccess, revokeMailboxAccess } from "./access";
import { MAIL_ATTACHMENT_EXTRACTOR_VERSION } from "./attachment-extraction";
import { createMailbox } from "./mailboxes";
import { storeReadableBlob } from "./message-blobs";

const suite = suiteFor("database", "nats", "valkey");
const MESSAGES = 20;

/**
 * Mail answers a lookup of known mails, such as the ones a person opened recently, as the same search limited to
 * those mails. Its statements grow with the mailboxes involved, never with the mails: one asked mail and twenty in
 * one mailbox cost the same.
 */
suite("Mail looks up known mails with a fixed number of statements", () => {
  const suffix = newShortId();
  let owner: CapabilityExecutionContext;
  let outsider: CapabilityExecutionContext;
  let mailboxId = "";
  const shortIds: string[] = [];
  const userIds: string[] = [];
  const blobIds: string[] = [];

  const createUser = async (name: string): Promise<CapabilityExecutionContext> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail, admin)
      VALUES (${`mail-lookup-${name}-${suffix}`}, 'local', 'user', ${name}, ${`${name}-${suffix}@internal.test`}, false) RETURNING id`;
    if (!row) throw new Error("Missing lookup fixture user");
    userIds.push(row.id);
    const user = await accounts.users.get({ id: row.id });
    if (!user) throw new Error("Missing lookup fixture user");
    return withAuthority({
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: row.id },
      user,
      requestId: `mail-lookup-${name}`,
      origin: "assistant",
      locale: "en",
      signal: new AbortController().signal,
    });
  };

  beforeAll(async () => {
    owner = await createUser("owner");
    outsider = await createUser("outsider");
    const mailbox = unwrap(
      await createMailbox(
        { actor: owner.actor, accessSubject: owner.accessSubject, requestId: owner.requestId },
        { name: `Lookup ${suffix}` },
      ),
    );
    mailboxId = mailbox.id;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}, 'active')
      RETURNING id
    `;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'lookup-projects', 'Projects', 'other', 'current')
      RETURNING id
    `;
    const [archive] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'lookup-archive', 'Archive', 'archive', 'current') RETURNING id
    `;
    const [connection] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_connections (owner_mailbox_id, name, email, username, imap_host, imap_port, imap_tls_mode,
        smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret)
      VALUES (${mailboxId}::uuid, 'Lookup test transport', 'team@example.test', 'team', 'imap.example.test', 993, 'implicit',
        'smtp.example.test', 465, 'implicit', 'password', 'test-only') RETURNING id
    `;
    const [binding] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_bindings (remote_resource_id, connection_id, state, remote_locator, verified_scope_fingerprint)
      VALUES (${resource!.id}::uuid, ${connection!.id}::uuid, 'active', '{}', ${"f".repeat(64)}) RETURNING id
    `;
    await sql`INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, effective_rights)
      VALUES (${binding!.id}::uuid, ${folder!.id}::uuid, 'Projects', 1, ARRAY['read', 'move', 'insert']::text[]),
        (${binding!.id}::uuid, ${archive!.id}::uuid, 'Archive', 1, ARRAY['read', 'move', 'insert']::text[])`;
    for (let item = 0; item < MESSAGES; item++) shortIds.push(newShortId());
    await sql`
      INSERT INTO mail.message_contents (
        short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash,
        hydration_status, plain_text, normalized_subject
      )
      SELECT short_id.value, ${mailboxId}::uuid, '<lookup-' || short_id.position || '@example.com>',
        'Lookup ' || short_id.position, '2026-12-01T10:00:00Z'::timestamptz - make_interval(mins => short_id.position::int), 128,
        lpad(to_hex(short_id.position), 64, '0'), 'complete', 'Lookup body ' || short_id.position,
        'lookup ' || short_id.position
      FROM jsonb_array_elements_text(${shortIds}::jsonb) WITH ORDINALITY AS short_id(value, position)
    `;
    await sql`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      SELECT ${folder!.id}::uuid, id, 1, row_number() OVER (ORDER BY internal_date, id)
      FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords)
      SELECT id, folder_id, message_id, ARRAY['\\Seen']::text[], ARRAY[]::text[]
      FROM mail.remote_message_refs WHERE folder_id = ${folder!.id}::uuid
    `;
    const [conversation] = await sql<{ id: string }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Lookup', '2026-12-01T10:00:00Z') RETURNING id
    `;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      SELECT ${conversation!.id}::uuid, id, row_number() OVER (ORDER BY id), 'headers'
      FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid`;
    await sql`INSERT INTO mail.sender_identities (short_id, mailbox_id, label, from_address, status, is_default)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Team', 'team@example.test', 'verified', true)`;
  }, 60_000);

  afterAll(async () => {
    if (mailboxId) {
      await sql`DELETE FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
    if (userIds.length)
      await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
    if (blobIds.length)
      await sql`DELETE FROM mail.message_part_blobs WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${blobIds}::jsonb))`;
  });

  const lookup = (context: CapabilityExecutionContext, ids: readonly string[]) =>
    mailCapabilities.queries.search.run(
      { query: "", tags: [], limit: ids.length, refs: ids.map((id) => ({ type: "mail.message" as const, id })) },
      context,
    );

  test("one mail and twenty cost the same statements; each comes back as its search row, with its folder", async () => {
    // a first lookup warms the per-process caches, so both measured windows start alike
    await lookup(owner, shortIds.slice(0, 1));
    const meter = await meterSql();
    try {
      let one: Awaited<ReturnType<typeof lookup>> | undefined;
      let twenty: Awaited<ReturnType<typeof lookup>> | undefined;
      const single = await meter.during(async () => {
        one = await lookup(owner, shortIds.slice(0, 1));
      });
      const all = await meter.during(async () => {
        twenty = await lookup(owner, shortIds);
      });
      // Includes the new batched availability read, role resolution and provider execution checks.
      expect(single).toHaveLength(21);
      expect(all).toHaveLength(single.length);
      if (!one?.ok || !twenty?.ok) throw new Error("Expected lookups to answer");
      expect(one.data.data.map((row) => row.ref.id)).toEqual(shortIds.slice(0, 1));
      expect(new Set(twenty.data.data.map((row) => row.ref.id))).toEqual(new Set(shortIds));
      expect(twenty.data.data[0]?.metadata).toContainEqual({ label: "Folder", value: "Projects" });
      expect(twenty.data.data[0]?.location).toBe(`Lookup ${suffix}`);
      for (const row of twenty.data.data) {
        expect(row.actions?.map((action) => action.action)).toEqual(["message.reply", "message.forward", "message.archive"]);
        expect(row.actions?.[0]?.primary).toBe(true);
      }
    } finally {
      await meter.close();
    }
  });

  test("a person without access to the mailbox gets none of its mails", async () => {
    expect(await lookup(outsider, shortIds)).toMatchObject({ ok: true, data: { data: [] } });
  });

  test("read access finds mails without offering mutations, and revoked write removes the actions", async () => {
    const reader = await createUser("reader");
    if (reader.accessSubject.type !== "user") throw new Error("Expected a user");
    const principal = { type: "user" as const, userId: reader.accessSubject.userId };
    const read = unwrap(await grantMailboxAccess({ context: owner, mailboxId, principal, permission: "read" }));
    const found = unwrap(await lookup(reader, shortIds.slice(0, 1)));
    expect(found.data).toHaveLength(1);
    expect(found.data[0]?.actions).toBeUndefined();
    unwrap(await revokeMailboxAccess({ context: owner, mailboxId, accessId: read.id }));
    const write = unwrap(await grantMailboxAccess({ context: owner, mailboxId, principal, permission: "write" }));
    expect(unwrap(await lookup(reader, shortIds.slice(0, 1))).data[0]?.actions).toHaveLength(3);
    unwrap(await revokeMailboxAccess({ context: owner, mailboxId, accessId: write.id }));
    expect(unwrap(await lookup(reader, shortIds.slice(0, 1))).data).toEqual([]);
  });

  test("search has a fixed statement budget with draft and archive availability", async () => {
    const run = (limit: number) => mailCapabilities.queries.search.run({ query: "Lookup", tags: [], limit }, owner);
    await run(1);
    const meter = await meterSql();
    try {
      const single = await meter.during(async () => {
        expect(unwrap(await run(1)).data).toHaveLength(1);
      });
      const all = await meter.during(async () => {
        expect(unwrap(await run(MESSAGES)).data).toHaveLength(MESSAGES);
      });
      expect(single).toHaveLength(22);
      expect(all).toHaveLength(single.length);
    } finally {
      await meter.close();
    }
  });

  test("a message matching by subject and multiple attachments remains one actionable message ref", async () => {
    const [message] = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents WHERE short_id = ${shortIds[0]!}`;
    const text = "Lookup attachment content";
    const blob = await storeReadableBlob(Readable.from(text), Buffer.byteLength(text));
    blobIds.push(blob.id);
    await sql`INSERT INTO mail.attachment_extractions (blob_id, extractor_version, status, format, markdown, completed_at)
      VALUES (${blob.id}::uuid, ${MAIL_ATTACHMENT_EXTRACTOR_VERSION}, 'complete', 'text', ${text}, '2026-12-01T10:00:00Z')`;
    for (const filename of ["first.txt", "second.txt"]) {
      const [part] = await sql<{ id: string }[]>`INSERT INTO mail.message_parts
        (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
        VALUES (${message!.id}::uuid, ${filename}, 'text/plain', 'attachment', ${filename}, ${blob.byteLength}, ${blob.id}::uuid, 'complete') RETURNING id`;
      const [attachment] = await sql<{ id: string }[]>`INSERT INTO mail.attachments
        (short_id, message_id, part_id, filename, content_type, disposition, checksum, size_bytes, blob_id)
        VALUES (${newShortId()}, ${message!.id}::uuid, ${part!.id}::uuid, ${filename}, 'text/plain', 'attachment',
          ${blob.contentHash}, ${blob.byteLength}, ${blob.id}::uuid) RETURNING id`;
      await sql`INSERT INTO mail.message_search_chunks
        (message_id, mailbox_id, position, search_document, source_kind, attachment_id, blob_id, extractor_version)
        VALUES (${message!.id}::uuid, ${mailboxId}::uuid, 0, to_tsvector('simple', ${text}), 'attachment',
          ${attachment!.id}::uuid, ${blob.id}::uuid, ${MAIL_ATTACHMENT_EXTRACTOR_VERSION})`;
    }
    const result = unwrap(await mailCapabilities.queries.search.run({ query: "Lookup", tags: [], limit: MESSAGES }, owner));
    expect(result.data).toHaveLength(MESSAGES);
    expect(new Set(result.data.map((row) => row.ref.id)).size).toBe(MESSAGES);
    const matches = result.data.filter((row) => row.ref.id === shortIds[0]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.metadata).toContainEqual({ label: "Attachments", value: "2" });
    expect(matches[0]?.links?.find((link) => link.rel === "download")).toBeDefined();
    expect(matches[0]?.actions?.map(({ action }) => action)).toEqual(["message.reply", "message.forward", "message.archive"]);
  });

  test("a reply comes from the address the mail went to, and a copy in All mail leaves Archive on offer", async () => {
    const shortId = shortIds[1]!;
    const [sales] = await sql<{ short_id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, from_address, status, is_default)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Sales', 'Sales@example.test', 'verified', false) RETURNING short_id`;
    const [team] = await sql<{ short_id: string }[]>`
      SELECT short_id FROM mail.sender_identities WHERE mailbox_id = ${mailboxId}::uuid AND is_default`;
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, email, normalized_email)
      SELECT id, address.role, 0, address.email, lower(address.email) FROM mail.message_contents,
        (VALUES ('from', 'team@example.test'), ('to', 'Sales@example.test')) AS address(role, email)
      WHERE short_id = ${shortId}`;
    const [all] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      SELECT ${newShortId()}, id, 'lookup-all', 'All mail', 'all', 'current' FROM mail.remote_resources
      WHERE mailbox_id = ${mailboxId}::uuid RETURNING id`;
    const [ref] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      SELECT ${all!.id}::uuid, id, 1, 1 FROM mail.message_contents WHERE short_id = ${shortId} RETURNING id`;
    await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords)
      SELECT id, folder_id, message_id, ARRAY[]::text[], ARRAY[]::text[] FROM mail.remote_message_refs WHERE id = ${ref!.id}::uuid`;
    const [hit] = unwrap(await lookup(owner, [shortId])).data;
    expect(hit?.actions?.map(({ action }) => action)).toEqual(["message.reply", "message.forward", "message.archive"]);
    expect(hit?.actions?.[0]?.input).toEqual({ senderIdentityId: sales!.short_id });
    // A mail to neither address is answered by the mailbox's default.
    const [other] = unwrap(await lookup(owner, [shortIds[2]!])).data;
    expect(other?.actions?.[0]?.input).toEqual({ senderIdentityId: team!.short_id });
  });

  test("a conversation with an open draft keeps the way to it on offer, and Reply opens that draft", async () => {
    const [draft] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.drafts (short_id, mailbox_id, conversation_id, source_message_id, intent, sender_identity_id,
        author_kind, author_id, last_editor_kind, last_editor_id)
      SELECT ${newShortId()}, ${mailboxId}::uuid, link.conversation_id, link.message_id, 'reply', identity.id,
        'user', ${userIds[0]!}::uuid, 'user', ${userIds[0]!}::uuid
      FROM mail.conversation_messages link
      JOIN mail.message_contents message ON message.id = link.message_id AND message.short_id = ${shortIds[3]!}
      JOIN mail.sender_identities identity ON identity.mailbox_id = ${mailboxId}::uuid AND identity.is_default
      RETURNING id, short_id`;
    const offered = async (shortId: string) => unwrap(await lookup(owner, [shortId])).data[0]?.actions?.map(({ action }) => action);
    try {
      // The reply answers one message; the other messages of its conversation lead to it as well.
      expect(await offered(shortIds[3]!)).toEqual(["message.reply", "message.archive"]);
      expect(await offered(shortIds[4]!)).toEqual(["message.reply", "message.archive"]);
      const [hit] = unwrap(await lookup(owner, [shortIds[4]!])).data;
      const opened = unwrap(
        await mailCapabilities.actions["message.reply"].run(hit!.actions![0]!.input as { senderIdentityId: string }, {
          ...owner,
          target: { type: "mail.message", id: shortIds[4]! },
          idempotencyKey: `lookup-open-draft-${suffix}`,
        }),
      );
      expect(opened.links?.find((link) => link.rel === "edit")?.href).toEndWith(`/compose/${draft!.short_id}`);
      expect((await sql`SELECT id FROM mail.drafts WHERE mailbox_id = ${mailboxId}::uuid`).length).toBe(1);

      await sql`UPDATE mail.drafts SET intent = 'forward' WHERE id = ${draft!.id}::uuid`;
      expect(await offered(shortIds[3]!)).toEqual(["message.forward", "message.archive"]);
      expect(await offered(shortIds[4]!)).toEqual(["message.archive"]);

      // A mail on its way can no longer be written on.
      await sql`UPDATE mail.drafts SET intent = 'reply', state = 'sending' WHERE id = ${draft!.id}::uuid`;
      expect(await offered(shortIds[3]!)).toEqual(["message.archive"]);
    } finally {
      await sql`DELETE FROM mail.drafts WHERE id = ${draft!.id}::uuid`;
    }
  });
});
