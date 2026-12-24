import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { z } from "zod";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { FILING_FOLDER_ROLES } from "../../src/folder-display-rules";
import type { MailRequestContext } from "../../src/service/auth";
import { createMailbox } from "../../src/service/mailboxes";
import { hydrateMessageFromSource } from "../../src/service/message-hydration";
import { getConversationViewCounts, listConversations, listFolders } from "../../src/service/messages";
import { ingestEnvelope } from "../../src/service/sync-runtime";
import { loadMailboxListView, loadMailboxPageData, resolveWorkspaceRequest } from "../../src/service/workspace";
import { anchor, planLargeMailbox, seedLargeMailbox } from "./large-mailbox";

/**
 * A warm mailbox page reads both grant scopes together. One statement names all of a page's
 * assignees, none on a page without any (#6133). A new statement needs a reason in its PR.
 */
const PAGE_LOAD_STATEMENTS = 32;
const suite = suiteFor("database", "nats", "valkey");
const mailboxIds: string[] = [],
  accessIds: string[] = [],
  blobIds: string[] = [];
let userId: string, context: MailRequestContext;
// A row as the parity check needs it: its key values and those its foreign keys use, and its non-null column names.
const scopedRow = z.object({ key: z.string(), refs: z.record(z.string(), z.json()), set: z.array(z.string()) });
type ScopedRow = z.infer<typeof scopedRow>;

// Outboxes, queues and audit rows are effects, not persisted mailbox read state.
const exclusions: Record<string, string> = {
  activity_events: "Audit history records actions; the fixture directly seeds final read state.",
  live_invalidations: "Legacy live queue; fixture setup does not emit user-visible changes.",
  hydration_jobs: "Work queue; fixture bodies are already complete.",
  workflow_events: "Workflow outbox; no automations run during fixture setup.",
};
/**
 * Every `mail` row that belongs to one mailbox, so the check costs the same whatever other tests left in the schema
 * (#6125). A table with a mailbox (its `mailbox_id`, or a foreign-key path to `mail.mailboxes`) contributes the rows
 * that reach this mailbox; a shared table (message blobs, their chunks and extractions) the rows those rows reference
 * and the rows that hang off them; a table with neither, all its rows. A new table therefore cannot hide from the check.
 */
async function snapshot(mailboxId: string) {
  const tables = await sql<{ name: string; keys: string[]; types: Record<string, string> }[]>`SELECT t.table_name AS name,
    coalesce((SELECT array_agg(a.attname ORDER BY k.ordinality) FROM pg_index i
      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum,ordinality)
      JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
      WHERE i.indrelid=('mail.' || t.table_name)::regclass AND i.indisprimary), ARRAY[]::name[])::text[] AS keys,
    (SELECT jsonb_object_agg(a.attname, format_type(a.atttypid, a.atttypmod)) FROM pg_attribute a
      WHERE a.attrelid=('mail.' || t.table_name)::regclass AND a.attnum > 0 AND NOT a.attisdropped) AS types
    FROM information_schema.tables t WHERE t.table_schema='mail' AND t.table_type='BASE TABLE' ORDER BY t.table_name`;
  const edges = await sql<{ child: string; parent: string; child_columns: string[]; parent_columns: string[] }[]>`SELECT
    c.relname AS child, p.relname AS parent,
    (SELECT array_agg(a.attname::text ORDER BY k.o) FROM unnest(f.conkey) WITH ORDINALITY k(n,o)
      JOIN pg_attribute a ON a.attrelid=f.conrelid AND a.attnum=k.n) AS child_columns,
    (SELECT array_agg(a.attname::text ORDER BY k.o) FROM unnest(f.confkey) WITH ORDINALITY k(n,o)
      JOIN pg_attribute a ON a.attrelid=f.confrelid AND a.attnum=k.n) AS parent_columns
    FROM pg_constraint f JOIN pg_class c ON c.oid=f.conrelid JOIN pg_class p ON p.oid=f.confrelid
    WHERE f.contype='f' AND c.relnamespace='mail'::regnamespace AND p.relnamespace='mail'::regnamespace`;
  // Owned tables hold one mailbox's data; shared ones are reached from them; the rest are read whole.
  const direct = new Set(tables.filter((t) => t.name === "mailboxes" || "mailbox_id" in t.types).map((t) => t.name));
  const owned = new Set(direct);
  const shared = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of edges)
      if (owned.has(e.parent) && !owned.has(e.child)) {
        owned.add(e.child);
        grew = true;
      }
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of edges) {
      const reached = owned.has(e.child) || shared.has(e.child) ? e.parent : shared.has(e.parent) ? e.child : null;
      if (reached && !owned.has(reached) && !shared.has(reached)) {
        shared.add(reached);
        grew = true;
      }
    }
  }
  // A table with `mailbox_id` is filtered by it alone. Another owned row reaches the mailbox through a foreign key into
  // an owned row; a shared row is referenced by a row in scope or references a shared one. Never from shared to owned:
  // a deduplicated blob also serves other mailboxes.
  const inputs = (table: string) =>
    direct.has(table)
      ? []
      : edges.flatMap((e) => [
          ...(e.child === table && (owned.has(table) ? owned.has(e.parent) : shared.has(table) && shared.has(e.parent))
            ? [{ from: e.parent, values: e.parent_columns, match: e.child_columns }]
            : []),
          ...(e.parent === table && shared.has(table) ? [{ from: e.child, values: e.child_columns, match: e.parent_columns }] : []),
        ]);
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const literal = (name: string) => `'${name.replaceAll("'", "''")}'`;
  const byName = new Map(tables.map((t) => [t.name, t]));
  const scope = new Map<string, Map<string, ScopedRow>>();
  const read = async (table: string) => {
    const { keys, types } = byName.get(table)!;
    const refs = [
      ...new Set([...keys, ...edges.flatMap((e) => (e.child === table ? e.child_columns : e.parent === table ? e.parent_columns : []))]),
    ];
    // One semi-join per foreign key rather than one OR across them, so each can use its own index. Only keys,
    // foreign-key values and null tests leave the database: message bodies and chunks are never read.
    const select = (where: string, param: string[]) =>
      sql.unsafe<{ data: unknown }[]>(
        `SELECT jsonb_build_object('key', ${keys.length ? `jsonb_build_array(${keys.map((k) => `t.${quote(k)}`).join(",")})::text` : "t.ctid::text"},
          'refs', jsonb_build_object(${refs.map((c) => `${literal(c)}, t.${quote(c)}`).join(",")}),
          'set', array_remove(ARRAY[${Object.keys(types)
            .map((c) => `CASE WHEN t.${quote(c)} IS NULL THEN NULL ELSE ${literal(c)} END`)
            .join(",")}], NULL)) AS data
        FROM mail.${quote(table)} t ${where}`,
        param,
      );
    const statements =
      !owned.has(table) && !shared.has(table)
        ? [select("", [])]
        : direct.has(table)
          ? [select(`WHERE t.${table === "mailboxes" ? "id" : "mailbox_id"} = $1::uuid`, [mailboxId])]
          : inputs(table).flatMap(({ from, values, match }) => {
              const tuples = new Map(
                [...(scope.get(from)?.values() ?? [])]
                  .map((row) => values.map((c) => row.refs[c]))
                  .filter((tuple) => tuple.every((v) => v != null))
                  .map((tuple) => [JSON.stringify(tuple), tuple]),
              );
              if (tuples.size === 0) return [];
              const columns = match.map((c) => `t.${quote(c)}`).join(",");
              const casts = match.map((c, i) => `(x->>${i})::${types[c]}`).join(",");
              return [
                select(`WHERE (${columns}) IN (SELECT ${casts} FROM jsonb_array_elements($1::text::jsonb) x)`, [
                  JSON.stringify([...tuples.values()]),
                ]),
              ];
            });
    const rows = (await Promise.all(statements)).flat().map(({ data }) => scopedRow.parse(data));
    return new Map(rows.map((row) => [row.key, row]));
  };
  // Parents before children, so one pass settles every table unless a foreign-key cycle needs another.
  const order: string[] = [];
  const remaining = tables.map((t) => t.name);
  while (remaining.length) {
    const ready = remaining.findIndex((t) => inputs(t).every((input) => input.from === t || order.includes(input.from)));
    order.push(...remaining.splice(Math.max(ready, 0), 1));
  }
  const pending = new Set(order);
  while (pending.size)
    for (const table of order) {
      if (!pending.delete(table)) continue;
      const rows = await read(table);
      if (scope.has(table) && rows.size === scope.get(table)!.size) continue;
      scope.set(table, rows);
      for (const other of order) if (inputs(other).some((input) => input.from === table)) pending.add(other);
    }
  return scope;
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
          // the page names every person its rows are assigned to, once, so no open conversation is needed for them (#6133)
          const assigned = new Set(result.data.listItems.flatMap((item) => item.assigneeUserIds));
          expect(assigned.size).toBeGreaterThan(0);
          expect(new Set(Object.keys(result.data.listPeople))).toEqual(assigned);
          for (const person of Object.values(result.data.listPeople)) expect(person.displayName).not.toBe("");
        });

        // Includes folder resolution, authorization and the complete 50-row list projection.
        // Pin the service path independently of the browser fixture and transport middleware. One of them names the
        // rows' assignees, for all rows at once (#6133). The sidebar alone counts drafts.
        expect(statements.some((statement) => /COUNT\(\*\)::int AS total FROM mail\.drafts/i.test(statement))).toBe(false);
        // This is a local read. No folder, saved view or conversation needs a transport binding.
        expect(
          statements.filter((query) => query.includes("AS binding_id") || query.includes("m.health_reason, m.sync_enabled, rr.id")),
        ).toEqual([]);
        expect(statements).toHaveLength(13);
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
    for (const [table, rows] of ingestRows) {
      if (exclusions[table]) continue;
      const seeded = fixtureRows.get(table);
      expect(seeded, `Missing fixture table mail.${table}`).toBeDefined();
      for (const column of new Set(rows.flatMap((row) => row.set)))
        expect(
          seeded?.some((row) => row.set.includes(column)),
          `Fixture lacks non-null mail.${table}.${column}`,
        ).toBe(true);
    }
    // 5.2 s on the test VM after the three tests above (#6125), about 6.5 s on a CI runner; three times that.
  }, 20000);
});
