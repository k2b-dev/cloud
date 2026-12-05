import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { encryptSecret, logger } from "@k2b/cloud/services";
import { ensureConcurrentIndexes } from "@k2b/cloud/services/concurrent-index";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { HYDRATION_PREFIX_INDEX } from "../hydration-prefix-index";
import { MAIL_INDEX_SERIALIZATION_KEY } from "../index-build-serialization";
import { newShortId } from "../lib/short-id";
import { directHydrationPrefixQuery, HYDRATION_BATCH_SIZE, imapHydrationCandidatesQuery } from "./hydration-candidates";

const suite = suiteFor("database", "nats", "valkey");
const at = new Date("2026-12-01T10:00:00Z");
type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Plan Rows"?: number;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: Plan[];
};
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

suite("direct IMAP hydration candidate plan", () => {
  test("the direct prefix index upgrades an existing queue without changing its durable cursor index", async () => {
    await sql`DROP INDEX mail.message_contents_hydration_prefix_idx`.simple();
    const options = {
      log: logger("mail:hydration-index-test"),
      purpose: "Mail direct hydration",
      serializationKey: MAIL_INDEX_SERIALIZATION_KEY,
    };
    expect(await ensureConcurrentIndexes([HYDRATION_PREFIX_INDEX], options)).toBe("built");
    expect(await ensureConcurrentIndexes([HYDRATION_PREFIX_INDEX], options)).toBe("ready");
    const [indexes] = await sql<{ direct: string; background: string }[]>`SELECT
      pg_get_indexdef('mail.message_contents_hydration_prefix_idx'::regclass) AS direct,
      pg_get_indexdef('mail.message_contents_hydration_queue_idx'::regclass) AS background`;
    expect(indexes?.direct).toContain("internal_date DESC, id DESC");
    expect(indexes?.background).toContain("internal_date DESC, id)");
  });

  test("direct targets and mailbox windows have bounded work among 160,000 bodies", async () => {
    // Keep stale statistics deterministic across the bulk status changes below. This database is private.
    await sql`ALTER TABLE mail.message_contents SET (autovacuum_enabled = false)`;
    const fill = async (prefix: string) => {
      const mailboxId = crypto.randomUUID(),
        resourceId = crypto.randomUUID(),
        connectionId = crypto.randomUUID();
      const bindingId = crypto.randomUUID(),
        folderId = crypto.randomUUID(),
        unreadableId = crypto.randomUUID();
      await sql`INSERT INTO mail.mailboxes (id, short_id, name) VALUES (${mailboxId}::uuid, ${newShortId()}, 'Direct plan')`;
      await sql`INSERT INTO mail.remote_resources (id, mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
        VALUES (${resourceId}::uuid, ${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"a".repeat(64)}, 'active')`;
      await sql`INSERT INTO mail.provider_connections (id, owner_mailbox_id, name, email, username, imap_host, imap_port, imap_tls_mode,
        smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret)
        VALUES (${connectionId}::uuid, ${mailboxId}::uuid, 'Fixture', 'fixture@example.invalid', 'fixture', 'imap.example.invalid', 993,
        'implicit', 'smtp.example.invalid', 465, 'implicit', 'password', ${await encryptSecret({ kind: "password", password: "fixture-only" })})`;
      await sql`INSERT INTO mail.provider_bindings (id, remote_resource_id, connection_id, state, remote_locator)
        VALUES (${bindingId}::uuid, ${resourceId}::uuid, ${connectionId}::uuid, 'active', '{}'::jsonb)`;
      for (const [id, name, rights] of [
        [folderId, "Inbox", ["read"]],
        [unreadableId, "Unreadable", []],
      ] as const) {
        await sql`INSERT INTO mail.folders (id, short_id, remote_resource_id, stable_key, name, discovery_state)
          VALUES (${id}::uuid, ${newShortId()}, ${resourceId}::uuid, ${name}, ${name}, 'active')`;
        await sql`INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, effective_rights)
          VALUES (${bindingId}::uuid, ${id}::uuid, ${name}, 1, ${rights}::text[])`;
      }
      await sql`INSERT INTO mail.message_contents (short_id, mailbox_id, subject, internal_date, content_hash, hydration_status)
        SELECT ${prefix} || lpad(item::text, 5, '0'), ${mailboxId}::uuid, 'Plan', ${at}::timestamptz - make_interval(secs => item),
          md5(${prefix} || item::text) || md5(item::text), 'envelope' FROM generate_series(0, 79999) AS item`;
      await sql`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        SELECT ${folderId}::uuid, id, 1, substring(short_id FROM 2)::int + 1
        FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid`;
      const [target] = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents
        WHERE mailbox_id = ${mailboxId}::uuid AND short_id = ${prefix + "79980"}`;
      if (!target) throw new Error("Missing direct target");
      return { mailboxId, bindingId, folderId, unreadableId, targetId: target.id, takesRetries: false };
    };
    // The runner drops this private database; do not cascade-delete 160k rows in a hook.
    const params = await fill("I");
    await fill("J");
    for (const table of ["message_contents", "remote_message_refs", "folders", "binding_folder_refs"])
      await sql.unsafe(`ANALYZE mail.${table}`);
    const meter = await meterSql();
    const measure = async (label: string, input: typeof params & { candidateIds?: string[] }, expected: number[]) => {
      let uids: number[] = [];
      const statements = await meter.during(async () => {
        uids = (await imapHydrationCandidatesQuery(sql, input)).map((row) => Number(row.uid));
      });
      expect(statements, `${label}: one source-selection statement`).toHaveLength(1);
      const [explained] = await sql<{ "QUERY PLAN": [{ Plan: Plan; "Execution Time": number }] }[]>`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${imapHydrationCandidatesQuery(sql, input)}`;
      const plan = explained?.["QUERY PLAN"][0];
      if (!plan) throw new Error("Missing direct IMAP plan");
      const all = nodes(plan.Plan);
      const read = (relation: string) =>
        all
          .filter((node) => node["Relation Name"] === relation)
          .reduce(
            (sum, node) => sum + ((node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0)) * (node["Actual Loops"] ?? 1),
            0,
          );
      const bodyReads = read("message_contents"),
        refReads = read("remote_message_refs");
      const buffers = (plan.Plan["Shared Hit Blocks"] ?? 0) + (plan.Plan["Shared Read Blocks"] ?? 0);
      console.info(
        "IMAP_DIRECT_HYDRATION_PLAN",
        JSON.stringify({
          label,
          bodyReads,
          refReads,
          buffers,
          executionMs: plan["Execution Time"],
          indexes: all
            .filter((node) => node["Relation Name"] === "message_contents")
            .map((node) => ({ index: node["Index Name"], estimatedRows: node["Plan Rows"] })),
        }),
      );
      const window = input.candidateIds?.length ?? 4 * HYDRATION_BATCH_SIZE;
      expect(bodyReads + refReads, `${label}: bounded source fill, independent of folder size`).toBeLessThanOrEqual((window + 1) * 2);
      // Observed at most 1,613 blocks, including the freshly completed prefix's dead index entries.
      // Allow twice that measurement, rounded up; row work is the primary guard.
      expect(buffers, `${label}: bounded buffer work`).toBeLessThan(3_500);
      for (const relation of ["message_contents", "remote_message_refs"])
        expect(
          all.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === relation),
          `${label}: no full ${relation} scan`,
        ).toBeFalse();
      expect(uids, `${label}: requested target first`).toEqual(expected);
    };
    try {
      await measure("large inbox", params, [79981, ...Array.from({ length: 19 }, (_, index) => index + 1)]);
      await sql`UPDATE mail.remote_message_refs SET folder_id = ${params.unreadableId}::uuid
        WHERE folder_id = ${params.folderId}::uuid AND uid <= 79980`;
      await sql`ANALYZE mail.remote_message_refs`;
      await measure("target behind unreadable backlog", params, [79981]);
      const tail = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents
        WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id >= 'I79800' ORDER BY internal_date DESC, id`;
      await measure(
        "mailbox window",
        { ...params, candidateIds: tail.map((row) => row.id) },
        Array.from({ length: 20 }, (_, index) => 79981 + index),
      );
      await sql`UPDATE mail.message_contents SET hydration_attempt = 5
        WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id < 'I79980'`;
      await measure("exhausted prefix", params, [79981]);
      await sql`UPDATE mail.message_contents SET hydration_status = 'complete'
        WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id < 'I79980'`;
      await measure(
        "complete prefix",
        params,
        Array.from({ length: 20 }, (_, index) => 79981 + index),
      );
      // All newest envelopes are in another folder; later status windows still fill this batch.
      await sql`UPDATE mail.message_contents SET hydration_status = CASE
          WHEN short_id < 'I00020' THEN 'envelope' WHEN short_id < 'I00040' THEN 'headers'
          WHEN short_id < 'I00060' THEN 'body' ELSE 'failed' END, hydration_attempt = 0
        WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id < 'I00080'`;
      await sql`UPDATE mail.remote_message_refs SET folder_id = ${params.folderId}::uuid
        WHERE folder_id = ${params.unreadableId}::uuid AND uid BETWEEN 21 AND 80`;
      await measure("mixed statuses fill after folder filtering", params, [79981, ...Array.from({ length: 19 }, (_, index) => 21 + index)]);
      let prefix: { id: string; hydration_status: string }[] = [];
      expect(
        await meter.during(async () => {
          prefix = await directHydrationPrefixQuery(sql, params.mailboxId);
        }),
      ).toHaveLength(1);
      expect(prefix).toHaveLength(4 * HYDRATION_BATCH_SIZE);
      for (const status of ["envelope", "headers", "body", "failed"])
        expect(prefix.filter((row) => row.hydration_status === status)).toHaveLength(HYDRATION_BATCH_SIZE);

      // A large equal-date group must use the same descending tie order in prefix and batch.
      await sql`UPDATE mail.message_contents SET hydration_status = 'envelope', hydration_attempt = 0,
        internal_date = ${at}::timestamptz WHERE mailbox_id = ${params.mailboxId}::uuid`;
      await sql`UPDATE mail.remote_message_refs SET folder_id = ${params.folderId}::uuid
        WHERE folder_id = ${params.unreadableId}::uuid`;
      await sql`ANALYZE mail.message_contents`;
      await sql`ANALYZE mail.remote_message_refs`;
      const highest = await sql<{ uid: number }[]>`SELECT ref.uid::int FROM mail.message_contents mc
        JOIN mail.remote_message_refs ref ON ref.message_id = mc.id AND ref.folder_id = ${params.folderId}::uuid
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid AND mc.id <> ${params.targetId}::uuid
        ORDER BY mc.id DESC LIMIT 19`;
      await measure("80k equal-date bodies use descending IDs", params, [79981, ...highest.map((row) => row.uid)]);
    } finally {
      await meter.close();
    }
  }, 120_000);
});
