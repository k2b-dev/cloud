import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { encryptSecret } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { activateMailObjects } from "./blob-activation";
import * as objects from "./blob-objects";
import { controlMailTransfer, runMailTransferBatch } from "./blob-transfer";
import { createMailbox } from "./mailboxes";
import { readStoredBlobPrefix, storeReadableBlob } from "./message-blobs";
import { getConversationViewCounts, listConversations } from "./messages";
import { searchMessages } from "./search";
import { loadMailboxListView, resolveWorkspaceRequest } from "./workspace";

const suite = process.env.MAIL_PERFORMANCE_TESTS === "1" ? suiteFor("database", "nats", "valkey") : describe.skip;
const requestedMessageCount = Number.parseInt(process.env.MAIL_PERFORMANCE_MESSAGE_COUNT ?? "20000", 10);
const MESSAGE_COUNT = Number.isFinite(requestedMessageCount) ? Math.min(Math.max(requestedMessageCount, 20_000), 100_000) : 20_000;
// Only the oldest messages say "legacy": common in the mailbox, but not among its newest messages.
const LEGACY_MESSAGES = 12_000;

const uniqueShortIds = (count: number): string[] => {
  const ids = new Set<string>();
  while (ids.size < count) ids.add(newShortId());
  return [...ids];
};

suite("mail large-mailbox performance", () => {
  const analyzedTables = ["message_contents", "message_addresses", "message_placements", "conversations", "conversation_messages"];
  const suffix = crypto.randomUUID().slice(0, 8);
  let mailboxId: string;
  let context: MailRequestContext;

  beforeAll(async () => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`mail-perf-${suffix}`}, 'local', 'user', 'Mail Performance Test', true)
      RETURNING id
    `;
    if (!user) throw new Error("Failed to create performance user");
    context = {
      actor: {
        kind: "user",
        user: {
          id: user.id,
          uid: `mail-perf-${suffix}`,
          provider: "local",
          profile: "user",
          displayName: "Mail Performance Test",
          givenName: "Mail",
          sn: "Performance",
          mail: `mail-perf-${suffix}@example.com`,
          roles: ["admin", "user"],
          memberofGroupIds: [],
          memberofGroups: [],
        } as never,
      },
      accessSubject: { type: "user", userId: user.id },
      requestId: `mail-performance-${suffix}`,
    };

    const mailbox = await createMailbox(context, {
      name: `Performance ${suffix}`,
      description: `Disposable ${MESSAGE_COUNT} message performance fixture`,
    });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (
        mailbox_id, remote_locator, server_identity, scope_fingerprint, status
      ) VALUES (
        ${mailbox.data.id}::uuid, '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}, 'active'
      ) RETURNING id
    `;
    const encryptedSecret = await encryptSecret({ kind: "password", password: "performance-fixture-secret" });
    const [connection] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_connections (
        owner_mailbox_id, name, email, username, imap_host, imap_port, imap_tls_mode,
        smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret,
        authenticated_principal, capabilities, server_identity, last_verified_at
      ) VALUES (
        ${mailbox.data.id}::uuid, 'Performance fixture', 'performance@example.com', 'performance@example.com',
        'imap.example.com', 993, 'implicit', 'smtp.example.com', 587, 'starttls',
        'password', ${encryptedSecret}, 'performance@example.com', '{}'::jsonb, '{}'::jsonb, now()
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.provider_bindings (
        remote_resource_id, connection_id, state, remote_locator, capabilities, rights,
        verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at
      ) VALUES (
        ${resource!.id}::uuid, ${connection!.id}::uuid, 'active', '{}'::jsonb, '{}'::jsonb,
        '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}, 1, now()
      )
    `;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'performance-inbox', 'Inbox', 'inbox', 'current')
      RETURNING id
    `;

    const messageShortIds = uniqueShortIds(MESSAGE_COUNT);
    await sql`
      INSERT INTO mail.message_contents (
        short_id,
        mailbox_id,
        message_id,
        subject,
        internal_date,
        size_bytes,
        content_hash,
        hydration_status,
        plain_text,
        normalized_subject
      )
      SELECT
        short_id.value,
        ${mailbox.data.id}::uuid,
        '<bulk-' || item || '@example.com>',
        CASE WHEN item = 15000 THEN 'Quarterly cobalt invoice' ELSE 'Routine message ' || item END,
        now() - (item::text || ' seconds')::interval,
        512,
        lpad(to_hex(item::bigint), 64, '0'),
        'complete',
        CASE
          WHEN item = 15000 THEN 'The quarterly cobalt invoice is ready for review'
          WHEN item > ${MESSAGE_COUNT - LEGACY_MESSAGES} THEN 'Routine legacy body ' || item
          ELSE 'Routine body ' || item
        END,
        CASE WHEN item = 15000 THEN 'quarterly cobalt invoice' ELSE 'routine message ' || item END
      FROM generate_series(1, ${MESSAGE_COUNT}) AS item
      JOIN jsonb_array_elements_text(${messageShortIds}::jsonb) WITH ORDINALITY AS short_id(value, position)
        ON short_id.position = item
    `;
    await sql`
      INSERT INTO mail.message_addresses (
        message_id, role, position, display_name, email, normalized_email
      )
      SELECT
        mc.id,
        'from',
        0,
        CASE WHEN mc.message_id = '<bulk-15000@example.com>' THEN 'Needle Sender' ELSE 'Bulk Sender' END,
        CASE WHEN mc.message_id = '<bulk-15000@example.com>' THEN 'needle@example.com' ELSE 'bulk@example.com' END,
        CASE WHEN mc.message_id = '<bulk-15000@example.com>' THEN 'needle@example.com' ELSE 'bulk@example.com' END
      FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${mailbox.data.id}::uuid
    `;
    await sql`
      INSERT INTO mail.message_search_chunks (message_id, mailbox_id, position, search_document)
      SELECT mc.id, mc.mailbox_id, 0, to_tsvector('simple'::regconfig, mc.plain_text)
      FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${mailbox.data.id}::uuid AND mc.plain_text IS NOT NULL
    `;
    await sql`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      SELECT
        ${folder!.id}::uuid,
        mc.id,
        1,
        row_number() OVER (ORDER BY mc.internal_date, mc.id)
      FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${mailbox.data.id}::uuid
    `;
    await sql`
      INSERT INTO mail.message_placements (
        remote_message_ref_id, folder_id, message_id, flags, keywords
      )
      SELECT rmr.id, rmr.folder_id, rmr.message_id, ARRAY[]::text[], ARRAY[]::text[]
      FROM mail.remote_message_refs rmr
      WHERE rmr.folder_id = ${folder!.id}::uuid
    `;
    const conversationIds = uniqueShortIds(MESSAGE_COUNT);
    const conversationShortIds = Object.fromEntries(
      messageShortIds.map((messageShortId, index) => [messageShortId, conversationIds[index]]),
    );
    await sql`
      INSERT INTO mail.conversations (
        id,
        short_id,
        mailbox_id,
        subject,
        participant_summary,
        latest_inbound_at,
        latest_message_at
      )
      SELECT
        mc.id,
        public_id.conversation_short_id,
        mc.mailbox_id,
        mc.subject,
        'Bulk Sender',
        mc.internal_date,
        mc.internal_date
      FROM mail.message_contents mc
      JOIN jsonb_each_text(${conversationShortIds}::jsonb) AS public_id(message_short_id, conversation_short_id)
        ON public_id.message_short_id = mc.short_id
      WHERE mc.mailbox_id = ${mailbox.data.id}::uuid
    `;
    await sql`
      INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      SELECT
        mc.id,
        mc.id,
        (extract(epoch FROM mc.internal_date) * 1000)::bigint,
        'heuristic'
      FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${mailbox.data.id}::uuid
    `;
    for (const table of analyzedTables) await sql.unsafe(`ANALYZE mail.${table}`);
  }, 120_000);

  // The Mail integration preload drops this private database. Deleting the fixture row by row would run
  // hundreds of thousands of cascades and room invalidations after the actual measurements.

  test(`keeps structured indexed search bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} messages`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const result = await searchMessages({
        context,
        mailboxId,
        request: {
          expression: {
            type: "and",
            expressions: [
              { type: "text", field: "from", query: "needle@example.com", match: "exact" },
              { type: "text", field: "body", query: "quarterly cobalt", match: "phrase" },
            ],
          },
          sort: "relevance",
          limit: 20,
        },
      });
      durations.push(performance.now() - startedAt);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.items).toHaveLength(1);
        expect(result.data.items[0]?.messageId).toBe("<bulk-15000@example.com>");
      }
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} structured search: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  test(`keeps conversation-only saved-view search bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} conversations`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const result = await searchMessages({
        context,
        mailboxId,
        request: {
          expression: { type: "work_status", value: "needs_action" },
          sort: "newest",
          limit: 50,
        },
      });
      durations.push(performance.now() - startedAt);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.data.items).toHaveLength(50);
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} conversation-only search: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  test(`keeps unfiltered newest search bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} conversations`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const result = await searchMessages({
        context,
        mailboxId,
        request: {
          expression: { type: "all" },
          sort: "newest",
          limit: 50,
        },
      });
      durations.push(performance.now() - startedAt);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.data.items).toHaveLength(50);
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} unfiltered search: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  test(`keeps ordinary quick search bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} messages`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const result = await searchMessages({
        context,
        mailboxId,
        request: {
          expression: { type: "text", field: "any", query: "quarterly cobalt", match: "words" },
          sort: "relevance",
          limit: 20,
        },
      });
      durations.push(performance.now() - startedAt);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.items).toHaveLength(1);
        expect(result.data.items[0]?.messageId).toBe("<bulk-15000@example.com>");
      }
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} quick search: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  test(`keeps quick search for a word in every message bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} messages`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const result = await searchMessages({
        context,
        mailboxId,
        request: {
          expression: { type: "text", field: "any", query: "routine", match: "words" },
          sort: "relevance",
          limit: 20,
        },
      });
      durations.push(performance.now() - startedAt);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.data.items).toHaveLength(20);
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} common-word search: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  test(`keeps quick search for a common sender or an older common word bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} messages`, async () => {
    // "bulk" is in every sender address and in no subject or body; "legacy" only in the oldest bodies.
    for (const query of ["bulk", "routine bulk", "legacy", "legacy bulk"]) {
      const durations: number[] = [];
      for (let iteration = 0; iteration < 5; iteration += 1) {
        const startedAt = performance.now();
        const result = await searchMessages({
          context,
          mailboxId,
          request: {
            expression: { type: "text", field: "any", query, match: "words" },
            sort: "relevance",
            limit: 20,
          },
        });
        durations.push(performance.now() - startedAt);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.data.items).toHaveLength(20);
      }
      const warmDurations = durations.slice(1);
      const worstWarmMs = Math.max(...warmDurations);
      console.info(`Mail ${MESSAGE_COUNT} search for "${query}": ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
      expect(worstWarmMs).toBeLessThan(1_000);
    }
  }, 60_000);

  test(`keeps the warm inbox list bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} conversations`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const result = await listConversations({
        context,
        mailboxId,
        limit: 50,
      });
      durations.push(performance.now() - startedAt);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.items).toHaveLength(50);
        expect(result.data.items.every((item) => item.messageCount === 1)).toBe(true);
      }
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} conversation list: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  test(`switching folders builds only the current page at ${MESSAGE_COUNT.toLocaleString("en-US")} conversations`, async () => {
    const url = new URL("https://mail.test/app/mail?inbox=1");
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration++) {
      const start = performance.now();
      const request = await resolveWorkspaceRequest(url, mailboxId);
      if (!request) throw new Error("Performance inbox did not resolve");
      const list = await loadMailboxListView({ context, mailboxId, ...request });
      durations.push(performance.now() - start);
      if (!list.ok) throw new Error(list.error.message);
      expect(list.data.folderId).not.toBeNull();
      expect(list.data.listError).toBeNull();
      expect(list.data.listItems).toHaveLength(50);
    }
    const warm = durations.slice(1);
    console.info(`Mail ${MESSAGE_COUNT} workspace list: ${warm.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(Math.max(...warm)).toBeLessThan(500);
  }, 30_000);

  test(`keeps collaboration views bounded at ${MESSAGE_COUNT.toLocaleString("en-US")} conversations`, async () => {
    const durations: number[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const startedAt = performance.now();
      const [view, counts] = await Promise.all([
        listConversations({ context, mailboxId, view: "needs_action", limit: 50 }),
        getConversationViewCounts({ context, mailboxId }),
      ]);
      durations.push(performance.now() - startedAt);
      expect(view.ok && view.data.items).toHaveLength(50);
      expect(counts.ok && counts.data.needs_action).toBe(MESSAGE_COUNT);
      expect(counts.ok && counts.data.recently_active).toBe(MESSAGE_COUNT);
    }
    const warmDurations = durations.slice(1);
    const worstWarmMs = Math.max(...warmDurations);
    console.info(`Mail ${MESSAGE_COUNT} collaboration views: ${warmDurations.map((value) => value.toFixed(1)).join(", ")} ms`);
    expect(worstWarmMs).toBeLessThan(500);
  }, 30_000);

  suiteFor("s3")("switching a large mailbox to object storage", () => {
    const bucket = useMailObjectStore();

    test("shared files migrate once and neither the inbox nor search opens a file", async () => {
      // Ten messages refer to each file. Include empty, small, and multipart attachments.
      const sizes = [0, ...Array.from({ length: 95 }, (_, i) => (i + 1) * 1024), 1024 ** 2, 8 * 1024 ** 2 + 1, 25 * 1024 ** 2];
      const references: string[] = [];
      for (const size of sizes) references.push((await storeReadableBlob(Readable.from([Buffer.alloc(size, 37)]))).id);
      await sql`
        WITH recent AS (
          SELECT id, short_id, row_number() OVER (ORDER BY internal_date DESC) AS position
          FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid
          ORDER BY internal_date DESC LIMIT ${references.length * 10}
        ), parts AS (
          INSERT INTO mail.message_parts (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
          SELECT m.id, '2', 'application/octet-stream', 'attachment', 'report.bin', b.byte_length, b.id, 'complete'
          FROM recent m JOIN jsonb_array_elements_text(${references}::jsonb) WITH ORDINALITY AS file(id, n)
            ON file.n = 1 + (m.position - 1) % ${references.length}
          JOIN mail.message_part_blobs b ON b.id = file.id::uuid
          RETURNING id, message_id, filename, content_type, disposition, size_bytes, blob_id
        )
        INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, checksum, size_bytes, blob_id)
        SELECT m.short_id, m.id, p.id, p.filename, p.content_type, p.disposition, b.content_hash, p.size_bytes, p.blob_id
        FROM parts p JOIN recent m ON m.id = p.message_id JOIN mail.message_part_blobs b ON b.id = p.blob_id
      `;
      const readPage = async (storage: string) => {
        const lists: number[] = [];
        const searches: number[] = [];
        const url = new URL("https://mail.test/app/mail?inbox=1");
        const read = async (measure: boolean) => {
          const start = performance.now();
          const request = await resolveWorkspaceRequest(url, mailboxId);
          if (!request) throw new Error("Missing performance inbox");
          const list = await loadMailboxListView({ context, mailboxId, ...request });
          const searchStart = performance.now();
          const search = await searchMessages({ context, mailboxId, request: { expression: { type: "all" }, sort: "newest", limit: 50 } });
          if (measure) {
            lists.push(searchStart - start);
            searches.push(performance.now() - searchStart);
          }
          if (!list.ok || !search.ok) throw new Error("Large mailbox failed to load");
          expect(list.data.listItems).toHaveLength(50);
          expect(list.data.listItems.every((item) => item.attachmentCount === 1)).toBe(true);
          expect(search.data.items).toHaveLength(50);
          return { list: list.data.listItems, search: search.data.items };
        };
        const page = await read(false);
        for (let i = 0; i < 20; i++) expect(await read(true)).toEqual(page);
        for (const [view, times] of Object.entries({ lists, searches })) {
          times.sort((a, b) => a - b);
          const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
          console.info(`Mail ${MESSAGE_COUNT} ${storage} ${view} p95: ${p95.toFixed(1)} ms`);
          expect(p95).toBeLessThan(500);
        }
        return page;
      };
      const before = await readPage("Postgres");
      await activateMailObjects(bucket);
      const bytes = sizes.reduce((sum, size) => sum + size, 0);
      for (const operation of ["copy", "verify"] as const) {
        const start = performance.now();
        expect(await controlMailTransfer(operation)).toBe(true);
        let files = 0;
        let transferred = 0;
        // A slow store can use the time budget before the batch reaches its file limit.
        while (files < references.length) {
          const batch = await runMailTransferBatch();
          expect(batch.failed).toBe(false);
          expect(batch.files).toBeGreaterThan(0);
          files += batch.files;
          transferred += batch.bytes;
        }
        expect({ files, transferred }).toEqual({ files: references.length, transferred: bytes });
        // A batch may have stopped exactly at the time limit, before marking the job complete.
        expect(await runMailTransferBatch()).toEqual({ failed: false, files: 0, bytes: 0 });
        console.info(`Mail ${operation}: ${references.length} files, ${bytes} bytes in ${Math.round(performance.now() - start)} ms`);
      }
      const [stored] = await sql`
        SELECT count(*)::int AS attachments, count(DISTINCT b.object_id)::int AS files
        FROM mail.attachments a JOIN mail.message_part_blobs b ON b.id = a.blob_id
        WHERE b.object_verified_at IS NOT NULL AND b.copy_error IS NULL
      `;
      expect(stored).toEqual({ attachments: references.length * 10, files: references.length });
      const opens = spyOn(objects, "objectFile");
      try {
        const after = await readPage("S3");
        expect(after).toEqual(before);
        expect(opens).not.toHaveBeenCalled();
        // Verify the guard itself against a real range read.
        expect((await readStoredBlobPrefix(references.at(-1)!, 32)).bytes).toEqual(new Uint8Array(32).fill(37));
        expect(opens).toHaveBeenCalledTimes(1);
      } finally {
        opens.mockRestore();
      }
    }, 180_000);
  });
});
