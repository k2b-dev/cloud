import { beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { buildMessageRepairIndexes, buildWaitingReceivedEventIndex, migrate } from "../migrate";
import { decideReceivedEvent, waitingMessagesPage } from "./received-event";

type Plan = { "Node Type": string; "Relation Name"?: string; "Index Name"?: string; "Total Cost": number; Plans?: Plan[] };
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

class RollBack extends Error {}

suiteFor("database")("received event plans", () => {
  beforeAll(async () => {
    await migrate();
    await buildWaitingReceivedEventIndex();
    await buildMessageRepairIndexes();
  });

  // Both run with every text that Mail loads. Above a cost of 100,000, Postgres compiles a query on
  // each run, which took five seconds for a query that then needed 30 ms.
  test("the decision about an event and the search for waiting ones read no whole table and stay cheap", async () => {
    const mailboxId = crypto.randomUUID();
    const folderId = crypto.randomUUID();
    const plans = sql.begin(async (tx) => {
      const resourceId = crypto.randomUUID();
      await tx`INSERT INTO mail.mailboxes (id, short_id, name) VALUES (${mailboxId}::uuid, ${newShortId()}, 'Plans')`;
      await tx`INSERT INTO mail.remote_resources (id, mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
        VALUES (${resourceId}::uuid, ${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${"e".repeat(64)}, 'active')`;
      await tx`INSERT INTO mail.folders (id, short_id, remote_resource_id, stable_key, name, role)
        VALUES (${folderId}::uuid, ${newShortId()}, ${resourceId}::uuid, 'INBOX', 'INBOX', 'inbox')`;
      // Every 400th message waits for its text, and every third has no Message-ID.
      await tx`
        WITH message AS (
          INSERT INTO mail.message_contents (mailbox_id, short_id, message_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status)
          SELECT ${mailboxId}::uuid, 'E' || lpad(n::text, 5, '0'), CASE WHEN n % 3 > 0 THEN '<plan-' || n || '@example.test>' END, 'Plan ' || n, 'plan ' || n,
            '2026-11-01T12:00:00Z'::timestamptz, 200 + n % 50, repeat(md5('plan' || n), 2), CASE WHEN n % 400 = 0 THEN 'envelope' ELSE 'complete' END
          FROM generate_series(1, 20000) n RETURNING id, hydration_status
        ), copy AS (
          INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid, received_event_started)
          SELECT ${folderId}::uuid, id, 1, row_number() OVER (), CASE WHEN hydration_status = 'envelope' THEN false END FROM message
          RETURNING id, folder_id, message_id
        )
        INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id) SELECT id, folder_id, message_id FROM copy
      `;
      await tx`ANALYZE mail.message_contents, mail.remote_message_refs, mail.message_placements`;
      const [message] = await tx<{ id: string }[]>`
        SELECT id FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid AND hydration_status = 'envelope' LIMIT 1
      `;
      const explain = async (query: Bun.SQL.Query<unknown>): Promise<Plan> => {
        const [row] = await tx<{ "QUERY PLAN": [{ Plan: Plan }] }[]>`EXPLAIN (FORMAT JSON) ${query}`;
        return row!["QUERY PLAN"][0].Plan;
      };
      const found = {
        decision: await explain(
          decideReceivedEvent(
            (columns) => sql`SELECT ${columns} FROM mail.message_contents message WHERE message.id = ${message!.id}::uuid`,
          ),
        ),
        search: await explain(waitingMessagesPage(null)),
      };
      // Nothing of the 20,000 messages stays.
      throw Object.assign(new RollBack(), { found });
    });
    const found = await plans.then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof RollBack) return (error as RollBack & { found: { decision: Plan; search: Plan } }).found;
        throw error;
      },
    );
    for (const [name, plan] of Object.entries(found!)) {
      const whole = nodes(plan).filter((node) => node["Node Type"] === "Seq Scan");
      const tables = whole
        .map((node) => node["Relation Name"])
        .filter((table) => /^(message_contents|remote_message_refs|message_placements)$/.test(table ?? ""));
      expect({ name, tables }).toEqual({ name, tables: [] });
      expect({ name, cheap: plan["Total Cost"] < 20_000, cost: plan["Total Cost"] }).toMatchObject({ name, cheap: true });
    }
    expect(nodes(found!.search).map((node) => node["Index Name"])).toContain("remote_message_refs_waiting_event_idx");
    expect(nodes(found!.decision).map((node) => node["Index Name"])).toContain("message_contents_hydration_repair_idx");
  }, 60_000);
});
