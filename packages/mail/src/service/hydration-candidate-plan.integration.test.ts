import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { encryptSecret } from "@k2b/cloud/services";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { pendingHydrationTargetsQuery } from "./sync-runtime";

const suite = suiteFor("database", "nats", "valkey");
const at = new Date("2026-12-01T10:00:00Z");
type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  Plans?: Plan[];
};
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

suite("hydration candidate plan", () => {
  test("IMAP: the newest readable body remains reachable behind 79,980 unreadable bodies", async () => {
    const mailboxId = crypto.randomUUID();
    const resourceId = crypto.randomUUID();
    const connectionId = crypto.randomUUID();
    const bindingId = crypto.randomUUID();
    const readableId = crypto.randomUUID();
    const unreadableId = crypto.randomUUID();
    await sql`INSERT INTO mail.mailboxes (id, short_id, name) VALUES (${mailboxId}::uuid, ${newShortId()}, 'Candidate plan')`;
    await sql`INSERT INTO mail.remote_resources (id, mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${resourceId}::uuid, ${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"a".repeat(64)}, 'active')`;
    await sql`INSERT INTO mail.provider_connections (id, owner_mailbox_id, name, email, username, imap_host, imap_port, imap_tls_mode,
      smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret)
      VALUES (${connectionId}::uuid, ${mailboxId}::uuid, 'Fixture', 'fixture@example.invalid', 'fixture', 'imap.example.invalid', 993,
      'implicit', 'smtp.example.invalid', 465, 'implicit', 'password', ${await encryptSecret({kind: 'password', password: 'fixture-only'})})`;
    await sql`INSERT INTO mail.provider_bindings (id, remote_resource_id, connection_id, state, remote_locator)
      VALUES (${bindingId}::uuid, ${resourceId}::uuid, ${connectionId}::uuid, 'active', '{}'::jsonb)`;
    for (const [id, name, rights] of [
      [readableId, 'Readable', ['read']],
      [unreadableId, 'Unreadable', []],
    ] as const) {
      await sql`INSERT INTO mail.folders (id, short_id, remote_resource_id, stable_key, name, discovery_state)
        VALUES (${id}::uuid, ${newShortId()}, ${resourceId}::uuid, ${name}, ${name}, 'active')`;
      await sql`INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, effective_rights)
        VALUES (${bindingId}::uuid, ${id}::uuid, ${name}, 1, ${rights}::text[])`;
    }
    await sql`INSERT INTO mail.message_contents (short_id, mailbox_id, subject, internal_date, content_hash, hydration_status)
      SELECT 'P' || lpad(item::text, 5, '0'), ${mailboxId}::uuid, 'Plan', ${at}::timestamptz - make_interval(secs => item),
        md5(item::text) || md5(item::text), 'envelope' FROM generate_series(0, 79999) AS item`;
    await sql`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      SELECT ${readableId}::uuid, id, 1, substring(short_id FROM 2)::int + 1
      FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid`;
    await sql`ANALYZE mail.message_contents`;
    await sql`ANALYZE mail.remote_message_refs`;
    await sql`ANALYZE mail.folders`;
    await sql`ANALYZE mail.binding_folder_refs`;
    const measure = async (label: string) => {
      const rows = await pendingHydrationTargetsQuery(sql, mailboxId, false);
      expect(rows).toHaveLength(1);
      const [explained] = await sql<{ "QUERY PLAN": [{ Plan: Plan; "Execution Time": number }] }[]>`
        EXPLAIN (ANALYZE, FORMAT JSON) ${pendingHydrationTargetsQuery(sql, mailboxId, false)}`;
      const plan = explained?.["QUERY PLAN"][0];
      if (!plan) throw new Error("candidate plan missing");
      const all = nodes(plan.Plan);
      console.info("IMAP_HYDRATION_CANDIDATE_PLAN", JSON.stringify({
        label,
        rowsRead: Object.fromEntries(["message_contents", "remote_message_refs", "folders", "binding_folder_refs"].map(relation => [
          relation,
          all.filter(node => node["Relation Name"] === relation).reduce((sum, node) => sum + ((node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0)) * (node["Actual Loops"] ?? 1), 0),
        ])),
        nodes: all.map(node => `${node["Node Type"]}:${node["Index Name"] ?? node["Relation Name"] ?? ""}`),
        executionMs: plan["Execution Time"],
      }));
      return rows[0];
    };
    const first = await measure("readable");
    expect(first?.folder_id).toBe(readableId);
    await sql`UPDATE mail.remote_message_refs SET folder_id = ${unreadableId}::uuid
      WHERE folder_id = ${readableId}::uuid AND uid <= 79980`;
    await sql`ANALYZE mail.remote_message_refs`;
    expect((await measure("majority unreadable"))?.folder_id).toBe(readableId);
    // The test runner drops this private database, including the 80,000 bodies.
  }, 120_000);
});
