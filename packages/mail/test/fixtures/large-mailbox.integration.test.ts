import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { z } from "zod";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { FILING_FOLDER_ROLES } from "../../src/folder-display-rules";
import type { MailRequestContext } from "../../src/service/auth";
import { createMailbox } from "../../src/service/mailboxes";
import { hydrateMessageFromSource } from "../../src/service/message-hydration";
import { getConversationViewCounts, listConversations, listFolders } from "../../src/service/messages";
import { ingestEnvelope } from "../../src/service/sync-runtime";
import { loadMailboxListView, loadMailboxPageData, resolveWorkspaceRequest } from "../../src/service/workspace";
import { anchor, fixtureTables, planLargeMailbox, seedLargeMailbox } from "./large-mailbox";

/** The statements of one warm mailbox page load (see the test below); a new one needs a reason in its PR. */
const PAGE_LOAD_STATEMENTS = 40;
const suite = suiteFor("database", "nats", "valkey");
const mailboxIds: string[] = [],
  accessIds: string[] = [],
  blobIds: string[] = [];
let userId: string, context: MailRequestContext;
const jsonRow = z.record(z.string(), z.json());

// Outboxes, queues and audit rows are effects, not persisted mailbox read state.
const exclusions: Record<string, string> = {
  activity_events: "Audit history records actions; the fixture directly seeds final read state.",
  live_invalidations: "Legacy live queue; fixture setup does not emit user-visible changes.",
  hydration_jobs: "Work queue; fixture bodies are already complete.",
  workflow_events: "Workflow outbox; no automations run during fixture setup.",
};
/**
 * How a mail table's rows belong to one mailbox (`$1`): the first of its columns this list names. The earlier tests in
 * this file seed large mailboxes, so a snapshot of every row grew with them and ran into the timeout in CI (#6125). Only
 * a uuid column links (a text `message_id` is a header). A table without such a column is read whole; none of those
 * is one the fixture fills.
 */
const messagesOf = "SELECT id FROM mail.message_contents WHERE mailbox_id = $1::uuid";
/** A message's blobs: its parts, its attachments and its source. */
const blobsOf = `SELECT blob_id FROM mail.message_parts WHERE message_id IN (${messagesOf})
  UNION SELECT blob_id FROM mail.attachments WHERE message_id IN (${messagesOf})
  UNION SELECT source_blob_id FROM mail.message_contents WHERE mailbox_id = $1::uuid`;
const mailboxScopes: [column: string, condition: string][] = [
  ["mailbox_id", "= $1::uuid"],
  ["owner_mailbox_id", "= $1::uuid"],
  ["message_id", `IN (${messagesOf})`],
  ["conversation_id", "IN (SELECT id FROM mail.conversations WHERE mailbox_id = $1::uuid)"],
  ["remote_resource_id", "IN (SELECT id FROM mail.remote_resources WHERE mailbox_id = $1::uuid)"],
  [
    "folder_id",
    "IN (SELECT f.id FROM mail.folders f JOIN mail.remote_resources r ON r.id = f.remote_resource_id WHERE r.mailbox_id = $1::uuid)",
  ],
  ["sender_identity_id", "IN (SELECT id FROM mail.sender_identities WHERE mailbox_id = $1::uuid)"],
  ["blob_id", `IN (${blobsOf})`],
];
/** Tables whose own `id` is what the mailbox reaches. */
const ownIdScopes: Record<string, string> = { mailboxes: "= $1::uuid", message_part_blobs: `IN (${blobsOf})` };
/** The tables a snapshot read whole, for the check that every table the fixture fills has a scope. */
const unscoped = new Set<string>();
/** Every row of the mail schema that belongs to `mailboxId`, by table and primary key. */
async function snapshot(mailboxId: string) {
  const tables = await sql<{ table_name: string; keys: string[]; columns: string[] }[]>`SELECT t.table_name,
    coalesce((SELECT array_agg(a.attname ORDER BY k.ordinality) FROM pg_index i
      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum,ordinality)
      JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
      WHERE i.indrelid=('mail.' || t.table_name)::regclass AND i.indisprimary), ARRAY[]::name[])::text[] AS keys,
    coalesce((SELECT array_agg(c.column_name::text) FROM information_schema.columns c
      WHERE c.table_schema = 'mail' AND c.table_name = t.table_name AND c.udt_name = 'uuid'), ARRAY[]::text[]) AS columns
    FROM information_schema.tables t WHERE t.table_schema='mail' AND t.table_type='BASE TABLE' ORDER BY t.table_name`;
  const output = new Map<string, Map<string, z.infer<typeof jsonRow>>>();
  for (const { table_name, keys, columns } of tables) {
    // Names come exclusively from Postgres metadata; quote even those identifiers.
    const table = `mail."${table_name.replaceAll('"', '""')}"`;
    const own = ownIdScopes[table_name];
    const scope = own ? (["id", own] as const) : mailboxScopes.find(([column]) => columns.includes(column));
    if (!scope) unscoped.add(table_name);
    const rows = scope
      ? await sql.unsafe<{ data: unknown }[]>(`SELECT to_jsonb(t) AS data FROM ${table} t WHERE t."${scope[0]}" ${scope[1]}`, [mailboxId])
      : await sql.unsafe<{ data: unknown }[]>(`SELECT to_jsonb(t) AS data FROM ${table} t`);
    const entries = rows.map(({ data }) => {
      const row = jsonRow.parse(data);
      return [JSON.stringify(keys.length ? keys.map((k) => row[k]) : row), row] as const;
    });
    output.set(table_name, new Map(entries));
  }
  return output;
}
function gained(before: Awaited<ReturnType<typeof snapshot>>, after: Awaited<ReturnType<typeof snapshot>>) {
  return new Map(
    [...after].flatMap(([table, rows]) => {
      const added = [...rows].filter(([key]) => !before.get(table)?.has(key)).map(([, row]) => row);
      return added.length ? [[table, added] as const] : [];
    }),
  );
}
async function mailbox(name: string) {
  const result = await createMailbox(context, { name, description: "Disposable scale fixture" });
  if (!result.ok) throw new Error(result.error.message);
  mailboxIds.push(result.data.id);
  return result.data.id;
}

suite("large mailbox fixture persistence", () => {
  beforeAll(async () => {
    const uid = `fixture-parity-${crypto.randomUUID()}`;
    const [user] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users (uid,provider,profile,display_name,admin) VALUES (${uid},'local','user','Fixture reader',true) RETURNING id`;
    userId = user!.id;
    context = {
      actor: {
        kind: "user",
        user: {
          id: userId,
          uid,
          provider: "local",
          profile: "user",
          displayName: "Fixture reader",
          givenname: "Fixture",
          sn: "Reader",
          mail: "perf@example.test",
          avatarHash: null,
          roles: ["admin", "user"],
          ipa: null,
          accountExpires: null,
          lastLoginLocal: null,
          memberofGroup: [],
          memberofGroupIds: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId },
    };
  });
  afterAll(async () => {
    for (const id of mailboxIds) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id=${id}::uuid`;
      accessIds.push(...access.map((a) => a.access_id));
      const blobs = await sql<
        { id: string }[]
      >`SELECT DISTINCT source_blob_id AS id FROM mail.message_contents WHERE mailbox_id=${id}::uuid AND source_blob_id IS NOT NULL
        UNION SELECT DISTINCT p.blob_id AS id FROM mail.message_parts p JOIN mail.message_contents m ON m.id=p.message_id WHERE m.mailbox_id=${id}::uuid AND p.blob_id IS NOT NULL`;
      blobIds.push(...blobs.map((b) => b.id));
      await sql`DELETE FROM mail.mailboxes WHERE id=${id}::uuid`;
    }
    if (accessIds.length) await sql`DELETE FROM auth.access WHERE id IN ${sql(accessIds)}`;
    // Blobs may be deduplicated with another test's rows. Never remove a referenced blob.
    if (blobIds.length)
      await sql`DELETE FROM mail.message_part_blobs b WHERE b.id IN ${sql(blobIds)}
      AND NOT EXISTS(SELECT 1 FROM mail.message_contents m WHERE m.source_blob_id=b.id)
      AND NOT EXISTS(SELECT 1 FROM mail.message_parts p WHERE p.blob_id=b.id)
      AND NOT EXISTS(SELECT 1 FROM mail.attachments a WHERE a.blob_id=b.id)
      AND NOT EXISTS(SELECT 1 FROM mail.draft_attachments a WHERE a.blob_id=b.id)`;
    if (userId) await sql`DELETE FROM auth.users WHERE id=${userId}::uuid`;
  }, 30000);
  test("real folder, conversation and view reads agree with the declared shape", async () => {
    const id = await mailbox("Scale shape");
    const plan = planLargeMailbox({ seed: 20261001, anchor, messages: 600, conversations: 120, folders: 6 });
    await seedLargeMailbox(sql, plan, { mailboxId: id, userIds: [userId] });
    const folders = await listFolders(context, id);
    expect(folders.ok).toBe(true);
    if (!folders.ok) throw new Error(folders.error.message);
    expect(folders.data).toHaveLength(6);
    const ids = await sql<
      { id: string; short_id: string }[]
    >`SELECT f.id,f.short_id FROM mail.folders f JOIN mail.remote_resources r ON r.id=f.remote_resource_id WHERE r.mailbox_id=${id}::uuid`;
    const byUuid = new Map(ids.map((f) => [f.id, f.short_id]));
    // A work folder's unread badge counts open conversations only (done and snoozed ones leave its list); filing folders count every unread message.
    const closed = new Set(plan.conversations.filter((c) => c.status === "done" || c.snoozedUntil).map((c) => c.id));
    const filing = new Set(plan.folders.filter((f) => FILING_FOLDER_ROLES.includes(f.role)).map((f) => f.id));
    const badge = (folderId: string) =>
      plan.messages.filter(
        (m) => m.folder === folderId && !m.flags.includes("\\Seen") && (filing.has(folderId) || !closed.has(m.conversation)),
      ).length;
    let total = 0,
      unreadConversations = 0;
    for (const folder of folders.data) {
      const declared = plan.shape.totals[byUuid.get(folder.id)!]!;
      expect(folder.total).toBe(declared.total);
      expect(folder.unread).toBe(badge(byUuid.get(folder.id)!));
      total += folder.total;
      let cursor: string | undefined,
        conversations = 0;
      do {
        const result = await listConversations({ context, mailboxId: id, folderId: folder.id, includeDone: true, cursor, limit: 50 });
        if (!result.ok) throw new Error(result.error.message);
        conversations += result.data.items.length;
        unreadConversations += result.data.items.filter((item) => item.unread).length;
        cursor = result.data.nextCursor ?? undefined;
      } while (cursor);
      expect(conversations).toBe(declared.conversations);
    }
    expect(total).toBe(plan.shape.messages);
    expect(unreadConversations).toBe(plan.shape.unreadConversations);
    const counts = await getConversationViewCounts({ context, mailboxId: id });
    if (!counts.ok) throw new Error(counts.error.message);
    expect(counts.data.recently_active).toBe(plan.conversations.length);
    const follows = plan.conversations.filter((c) => !["trash", "junk"].includes(plan.folders[c.folder]!.role));
    expect(counts.data.needs_action).toBe(follows.filter((c) => c.status === "needs_action" && !c.snoozedUntil).length);
    expect(counts.data.waiting).toBe(follows.filter((c) => c.status === "waiting" && !c.snoozedUntil).length);
    expect(counts.data.snoozed).toBe(follows.filter((c) => c.snoozedUntil).length);
    expect(counts.data.done).toBe(plan.conversations.filter((c) => c.status === "done").length);
  }, 30000);
  test("large mailbox folder switches have a bounded SQL budget", async () => {
    const id = await mailbox("Folder switch SQL");
    const plan = planLargeMailbox({ seed: 20261117, anchor, messages: 1800, conversations: 600, folders: 12 });
    await seedLargeMailbox(sql, plan, { mailboxId: id, userIds: [userId] });
    const meter = await meterSql();
    try {
      for (const folder of [plan.folders[0]!, plan.folders[2]!]) {
        const statements = await meter.during(async () => {
          const resolved = await resolveWorkspaceRequest(new URL(`/app/mail/${id}?folder=${folder.id}`, "https://cloud.test"), id);
          if (!resolved) throw new Error("Fixture folder did not resolve");
          const result = await loadMailboxListView({ context, mailboxId: id, ...resolved, listMode: "conversations" });
          if (!result.ok) throw new Error(result.error.message);
          expect(result.data.listItems).toHaveLength(50);
          expect(result.data.listError).toBeNull();
        });

        // Includes folder resolution, authorization and the complete 50-row list projection.
        // Pin the service path independently of the browser fixture and transport middleware.
        expect(statements).toHaveLength(20);
      }
    } finally {
      await meter.close();
    }
  }, 30000);
  test("a mailbox page load has a bounded SQL budget once its counts are warm", async () => {
    const id = await mailbox("Page load SQL");
    const plan = planLargeMailbox({ seed: 20261127, anchor, messages: 1800, conversations: 600, folders: 12 });
    await seedLargeMailbox(sql, plan, { mailboxId: id, userIds: [userId] });
    const page = async () => {
      const resolved = await resolveWorkspaceRequest(new URL(`/app/mail/${id}`, "https://cloud.test"), id);
      if (!resolved) throw new Error("Fixture mailbox did not resolve");
      const result = await loadMailboxPageData({ context, mailboxId: id, ...resolved, listMode: "conversations", locale: "de" });
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    // warm counts, as a person meets them after the first visit
    expect((await getConversationViewCounts({ context, mailboxId: id, cached: true })).ok).toBe(true);
    // and the caches the page reads (settings), as every visit after the first finds them; this process's Valkey starts
    // empty, so the pin no longer leans on what other test files cached (#4629)
    await page();
    const meter = await meterSql();
    try {
      let shown: Awaited<ReturnType<typeof page>> | undefined;
      const statements = await meter.during(async () => {
        shown = await page();
      });
      expect(shown!.listItems).toHaveLength(50);
      expect(shown!.viewCountsPending).toBeUndefined();
      // access, the frame (mailbox, folders, identities, saved views, tags, scheduled, receiving address, preferences,
      // done today, the people a drag offers), the cached counts' version and the 50-row list
      expect(statements).toHaveLength(PAGE_LOAD_STATEMENTS);
    } finally {
      await meter.close();
    }
  }, 30000);
  test("fixture covers every persisted ingest/hydration table and non-null column", async () => {
    const ingestedMailbox = await mailbox("Ingest parity");
    const setup = planLargeMailbox({ seed: 17, anchor, messages: 1, conversations: 1, folders: 6 });
    const boundary = await seedLargeMailbox(sql, setup, { mailboxId: ingestedMailbox, userIds: [userId] });
    const before = await snapshot(ingestedMailbox);
    const date = new Date("2026-09-30T23:00:00Z"),
      messageHeader = "<fixture-ingest-parity@example.test>";
    const messageId = await sql.begin((tx) =>
      ingestEnvelope({
        db: tx,
        mailboxId: ingestedMailbox,
        remoteResourceId: boundary.remoteResourceId,
        folderId: boundary.inboxId,
        captureWorkflowTriggers: false,
        message: {
          remoteRef: { kind: "imap", folderStableKey: "perf-folder-0", uidValidity: "1", uid: "900000", modseq: "1" },
          providerMessageId: null,
          providerThreadId: null,
          messageId: messageHeader,
          inReplyTo: null,
          references: [],
          subject: "Hydration parity",
          sentAt: date,
          internalDate: date,
          sizeBytes: 2048,
          flags: [],
          labels: [],
          mimeStructure: {},
          addresses: {
            from: [{ name: "Customer", address: "customer@example.test" }],
            to: [{ name: "Performance", address: "perf@example.test" }],
            cc: [],
            bcc: [],
            replyTo: [],
          },
        },
      }),
    );
    const source = Buffer.from(
      [
        `Message-ID: ${messageHeader}`,
        `Date: ${date.toUTCString()}`,
        "From: Customer <customer@example.test>",
        "To: Performance <perf@example.test>",
        "Subject: Hydration parity",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="parity"',
        "",
        "--parity",
        "Content-Type: text/html; charset=utf-8",
        "Content-Transfer-Encoding: 7bit",
        "",
        "<p>HTML parity body with an attachment.</p>",
        "--parity",
        'Content-Type: text/plain; name="report.txt"',
        'Content-Disposition: attachment; filename="report.txt"',
        "Content-Transfer-Encoding: 7bit",
        "",
        "Report attachment",
        "--parity--",
        "",
      ].join("\r\n"),
    );
    await hydrateMessageFromSource({ messageId, source: Readable.from([source]), expectedSize: source.length });
    const ingestRows = gained(before, await snapshot(ingestedMailbox));
    expect(ingestRows.has("message_contents")).toBe(true);
    expect(ingestRows.has("attachments")).toBe(true);
    expect(ingestRows.has("message_parts")).toBe(true);
    const fixtureMailbox = await mailbox("Seed parity");
    const beforeSeed = await snapshot(fixtureMailbox);
    await seedLargeMailbox(sql, planLargeMailbox({ seed: 118, anchor, messages: 600, conversations: 120, folders: 6 }), {
      mailboxId: fixtureMailbox,
      userIds: [userId],
    });
    const fixtureRows = gained(beforeSeed, await snapshot(fixtureMailbox));
    // every table the fixture fills is read for its mailbox only, so the check stays as fast as one mailbox (#6125)
    expect(fixtureTables.filter((name) => unscoped.has(name))).toEqual([]);
    for (const [table, rows] of ingestRows) {
      if (exclusions[table]) continue;
      const seeded = fixtureRows.get(table);
      expect(seeded, `Missing fixture table mail.${table}`).toBeDefined();
      const columns = new Set(
        rows.flatMap((row) =>
          Object.entries(row)
            .filter(([, v]) => v !== null)
            .map(([key]) => key),
        ),
      );
      for (const column of columns)
        expect(
          seeded?.some((row) => row[column] !== undefined && row[column] !== null),
          `Fixture lacks non-null mail.${table}.${column}`,
        ).toBe(true);
    }
    // Measured 09.12.2026 on the test VM after the three tests above: 5.5 s to 6.3 s in four runs (23.0 s before #6125).
    // CI ran this file's other tests about 1.25 times slower than the VM (#6125), so twice that leaves room.
  }, 15000);
});
