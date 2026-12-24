import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { encryptSecret } from "@k2b/cloud/services";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { HYDRATION_PROBE_SIZE, type HydrationProbe, hydrationCandidatesQuery, hydrationPosition } from "./hydration-candidates";
import { beginMailboxHydration, finishMailboxHydration, requestMailboxHydration } from "./hydration-work";
import { hydrateMessageBatch } from "./sync-runtime";

const suite = suiteFor("database", "nats", "valkey");
const at = new Date("2026-12-01T10:00:00Z");
type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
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
      'implicit', 'smtp.example.invalid', 465, 'implicit', 'password', ${await encryptSecret({ kind: "password", password: "fixture-only" })})`;
    await sql`INSERT INTO mail.provider_bindings (id, remote_resource_id, connection_id, state, remote_locator)
      VALUES (${bindingId}::uuid, ${resourceId}::uuid, ${connectionId}::uuid, 'active', '{}'::jsonb)`;
    for (const [id, name, rights] of [
      [readableId, "Readable", ["read"]],
      [unreadableId, "Unreadable", []],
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
    const measure = async (label: string, probe: HydrationProbe = { retry: false }, expectedRows = HYDRATION_PROBE_SIZE) => {
      const meter = await meterSql();
      let rows: Awaited<ReturnType<typeof hydrationCandidatesQuery>> = [];
      try {
        const statements = await meter.during(async () => {
          rows = await hydrationCandidatesQuery(sql, mailboxId, probe);
        });
        expect(statements).toHaveLength(1);
      } finally {
        await meter.close();
      }
      expect(rows).toHaveLength(expectedRows);
      const [explained] = await sql<{ "QUERY PLAN": [{ Plan: Plan; "Execution Time": number }] }[]>`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${hydrationCandidatesQuery(sql, mailboxId, probe)}`;
      const plan = explained?.["QUERY PLAN"][0];
      if (!plan) throw new Error("candidate plan missing");
      const all = nodes(plan.Plan);
      console.info(
        "IMAP_HYDRATION_CANDIDATE_PLAN",
        JSON.stringify({
          label,
          rowsRead: Object.fromEntries(
            ["message_contents", "remote_message_refs", "folders", "binding_folder_refs"].map((relation) => [
              relation,
              all
                .filter((node) => node["Relation Name"] === relation)
                .reduce(
                  (sum, node) => sum + ((node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0)) * (node["Actual Loops"] ?? 1),
                  0,
                ),
            ]),
          ),
          nodes: all.map((node) => `${node["Node Type"]}:${node["Index Name"] ?? node["Relation Name"] ?? ""}`),
          executionMs: plan["Execution Time"],
          sharedBuffers: (plan.Plan["Shared Hit Blocks"] ?? 0) + (plan.Plan["Shared Read Blocks"] ?? 0),
        }),
      );
      const bodyWork = all
        .filter((node) => node["Relation Name"] === "message_contents")
        .reduce((sum, node) => sum + ((node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0)) * (node["Actual Loops"] ?? 1), 0);
      expect(bodyWork).toBeLessThanOrEqual(HYDRATION_PROBE_SIZE * 4 * 2);
      expect((plan.Plan["Shared Hit Blocks"] ?? 0) + (plan.Plan["Shared Read Blocks"] ?? 0)).toBeLessThan(HYDRATION_PROBE_SIZE * 100);
      expect(all.some((node) => node["Relation Name"] === "message_contents" && node["Node Type"] === "Seq Scan")).toBe(false);
      return rows;
    };
    const first = await measure("readable");
    expect(first.every((row) => row.folder_id === readableId)).toBe(true);
    await sql`UPDATE mail.remote_message_refs SET folder_id = ${unreadableId}::uuid
      WHERE folder_id = ${readableId}::uuid AND uid <= 79980`;
    await sql`ANALYZE mail.remote_message_refs`;
    const hidden = await measure("majority unreadable");
    expect(hidden.every((row) => row.folder_id === null)).toBe(true);
    // A slow database must yield before the row bound too; no wall-clock wait in this guard.
    let timedContinuation: { probe?: HydrationProbe } | undefined;
    const clock = spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(30_001);
    try {
      await hydrateMessageBatch({
        input: { mailboxId },
        heartbeat: async () => {},
        resubmit: (options) => {
          if (options?.input && "mailboxId" in options.input) timedContinuation = options.input;
        },
      });
    } finally {
      clock.mockRestore();
    }
    expect(timedContinuation?.probe?.after).toEqual(hydrationPosition(hidden.at(-1)!));
    const work = await requestMailboxHydration(sql, mailboxId);
    const meter = await meterSql();
    let continuation: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean } | undefined;
    try {
      const statements = await meter.during(async () => {
        const begun = await beginMailboxHydration(work, "scan-only");
        if (!begun) throw new Error("generation missing");
        expect(
          await hydrateMessageBatch({
            input: { mailboxId, generation: work.job_id, ...begun },
            heartbeat: async () => {},
            resubmit: (options) => {
              if (options?.input && "mailboxId" in options.input) continuation = options.input;
            },
          }),
        ).toEqual({ hydrated: false });
        await finishMailboxHydration(work, continuation !== undefined, "scan-only", continuation);
      });
      console.info("IMAP_HYDRATION_SCAN_STATEMENTS", statements.length);
      expect(statements).toHaveLength(27); // begin + 5,000 / 200 bounded windows + durable continuation
    } finally {
      await meter.close();
    }
    const [turnBoundary] = await sql<{ id: string; date: string }[]>`SELECT id, internal_date::text AS date
      FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid AND short_id = 'P04999'`;
    expect(continuation?.probe?.after).toEqual(turnBoundary);
    const next = await measure("majority unreadable second window", { retry: false, after: hydrationPosition(hidden.at(-1)!) });
    expect(next[0]?.id).not.toBe(hidden[0]?.id);
    const [boundary] = await sql<{ id: string; cursor_date: string }[]>`SELECT id, internal_date::text AS cursor_date
      FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid AND short_id = 'P79979'`;
    if (!boundary) throw new Error("missing window boundary");
    const readable = await measure(
      "older readable window",
      {
        retry: false,
        after: hydrationPosition({
          ...boundary,
          mailbox_id: mailboxId,
          hydration_attempt: 0,
          folder_id: null,
          remote_resource_id: null,
          jmap: null,
        }),
      },
      20,
    );
    expect(readable.every((row) => row.folder_id === readableId)).toBe(true);
    // Equal dates must seek by UUID, without walking a large timestamp group.
    await sql`UPDATE mail.message_contents SET internal_date = ${at}::timestamptz + interval '0.123456 seconds' WHERE mailbox_id = ${mailboxId}::uuid`;
    await sql`ANALYZE mail.message_contents`;
    await measure("equal dates first window");
    const [middle] = await sql<{ id: string; date: string }[]>`SELECT id, internal_date::text AS date FROM mail.message_contents
      WHERE mailbox_id = ${mailboxId}::uuid ORDER BY id OFFSET 39999 LIMIT 1`;
    if (!middle) throw new Error("missing middle equal-date boundary");
    expect(middle.date).toContain(".123456");
    await measure("equal dates middle window", { retry: false, after: middle });
    const [equalBoundary] = await sql<{ id: string; date: string }[]>`SELECT id, internal_date::text AS date FROM mail.message_contents
      WHERE mailbox_id = ${mailboxId}::uuid ORDER BY id OFFSET 79959 LIMIT 1`;
    if (!equalBoundary) throw new Error("missing equal-date boundary");
    const equal = await measure("equal dates near end", { retry: false, after: equalBoundary }, 40);
    expect(equal.every((row) => row.id > equalBoundary.id)).toBe(true);
    await sql`UPDATE mail.message_contents SET hydration_status = CASE substring(short_id FROM 2)::int % 4
      WHEN 0 THEN 'envelope' WHEN 1 THEN 'headers' WHEN 2 THEN 'body' ELSE 'failed' END
      WHERE mailbox_id = ${mailboxId}::uuid`;
    await sql`ANALYZE mail.message_contents`;
    await measure("mixed statuses equal-date middle", { retry: false, after: middle });
    await sql`UPDATE mail.message_contents SET hydration_attempt = 1 WHERE mailbox_id = ${mailboxId}::uuid`;
    await sql`ANALYZE mail.message_contents`;
    const tried = await measure("already tried bodies in fresh pass");
    expect(tried.every((row) => row.folder_id === null)).toBe(true);
    await measure("retry pass", { retry: true });
    // Carry both passes across real durable generations, including their phase boundary.
    await sql`UPDATE mail.binding_folder_refs SET effective_rights = '{}'::text[] WHERE binding_id = ${bindingId}::uuid`;
    await requestMailboxHydration(sql, mailboxId, { retry: true });
    const passMeter = await meterSql();
    let deliveries = 0;
    let passStatements = 0;
    let passProbes = 0;
    try {
      for (; deliveries < 40; deliveries++) {
        const [current] = await sql<{ mailbox_id: string; job_id: string }[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
          WHERE mailbox_id = ${mailboxId}::uuid AND job_id IS NOT NULL`;
        if (!current) break;
        const statements = await passMeter.during(async () => {
          const deliveryId = `all-unreadable-${deliveries}`;
          const begun = await beginMailboxHydration(current, deliveryId);
          if (!begun) throw new Error("generation missing during empty pass");
          let next: { probe?: HydrationProbe; retryBodies?: boolean } | undefined;
          const result = await hydrateMessageBatch({
            input: { mailboxId, generation: current.job_id, ...begun },
            heartbeat: async () => {},
            resubmit: (options) => {
              if (options?.input && "mailboxId" in options.input) next = options.input;
            },
          });
          await finishMailboxHydration(current, next !== undefined, deliveryId, {
            ...next,
            quietForMs: result.empty ? 15 * 60_000 : undefined,
          });
        });
        passProbes += statements.filter((statement) => statement.startsWith("WITH pending AS MATERIALIZED")).length;
        passStatements += statements.length;
      }
    } finally {
      await passMeter.close();
    }
    console.info("IMAP_UNREADABLE_80000", { deliveries, statements: passStatements, probes: passProbes });
    expect(deliveries).toBe(33);
    // The equal-date fixture moved every body ahead of the saved 5,000-row cursor.
    // A genuine request retains it and adds an arrival scan. Revisiting that deep
    // cursor costs one empty probe, beyond each full pass's windows and end probe.
    // 803 probes + begin/finish for each of 33 deliveries = 869 statements.
    const expectedProbes = 2 * (80_000 / HYDRATION_PROBE_SIZE + 1) + 1;
    expect(passProbes).toBe(expectedProbes);
    expect(passStatements).toBe(expectedProbes + 2 * deliveries);
    const [idle] = await sql<
      { quiet: boolean }[]
    >`SELECT job_id IS NULL AND (probe->>'quietUntil')::timestamptz > clock_timestamp() AS quiet
      FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid`;
    expect(idle?.quiet).toBe(true);
    // The test runner drops this private database, including the 80,000 bodies.
  }, 120_000);
});
