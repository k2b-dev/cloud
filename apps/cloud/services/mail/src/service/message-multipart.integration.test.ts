import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { MESSAGE_HYDRATION_ELIGIBILITY_QUERY, messageTextRepairCandidate } from "../message-repair-indexes";
import { buildMessageRepairIndexes } from "../migrate";
import type { MailRequestContext } from "./auth";
import { createMailCommand } from "./commands";
import { createMailbox } from "./mailboxes";
import { executeMaintenanceCommand } from "./maintenance-runtime";
import { createBlobReadable, storeReadableBlob } from "./message-blobs";
import { requestMessageBody } from "./message-body-request";
import { hydrateMessageFromSource } from "./message-hydration";
import { inspectMessage } from "./message-inspector";
import { MAX_HYDRATION_HTML_LENGTH } from "./message-text-projection";
import { missingMessageTextSql, repairMailboxMessageTexts, repairMessageText } from "./message-text-repair";
import { conversationMessageDetailsQuery, getMessage, listConversationMessageDetails, messageDetailReadQuery } from "./messages";
import { getOperatorActionEligibility } from "./operator-actions";
import {
  estimateHydrationWorkingSet,
  MAIL_PROCESSING_MEMORY_BUDGET_BYTES,
  processingMemoryState,
  resetProcessingMemoryHighWater,
  withProcessingMemory,
} from "./processing-memory-budget";

const suite = suiteFor("database", "nats", "valkey");

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  Alias?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  Plans?: PlanNode[];
};

suite("Mail multipart source to authorized reader", () => {
  let context: MailRequestContext;
  let mailboxId: string;
  const hydrated: Array<{ id: string; token: string; source: Buffer }> = [];
  beforeAll(async () => {
    const [user] = await sql<{ id: string; uid: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`multipart-${testShortId()}`}, 'local', 'user', 'Multipart reader') RETURNING id, uid
    `;
    if (!user) throw new Error("Missing fixture user");
    context = {
      actor: {
        kind: "user",
        user: {
          ...user,
          provider: "local",
          profile: "user",
          displayName: "Multipart reader",
          givenname: "Reader",
          sn: "Test",
          mail: "reader@example.test",
          roles: ["user"],
          avatarHash: null,
          ipa: null,
          accountExpires: null,
          lastLoginLocal: null,
          memberofGroupIds: [],
          memberofGroup: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId: user.id },
      requestId: "multipart-reader",
    };
    const mailbox = await createMailbox(context, { name: "Multipart fixtures" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    // The Mail preload drops the entire isolated database after this file.
  });

  test.each(
    [
      { boundary: "Apple-Mail=_AAbbCC12-3456-7890-ABCD-EF1234567890", eol: "\r\n", folded: true, quoted: true, related: false },
      { boundary: "kenitram-1234567890-9876543210-abcdef", eol: "\r\n", folded: true, quoted: true, related: false },
      { boundary: "Apple-Mail-Aa12-34.56", eol: "\r\n", folded: true, quoted: true, related: false },
      { boundary: "Apple-Mail-Aa12-34.56", eol: "\n", folded: false, quoted: false, related: false },
      { boundary: "kenitram-aB.12-34", eol: "\r\n", folded: true, quoted: false, related: false },
      { boundary: "rekceb-Xy.12-34", eol: "\n", folded: true, quoted: true, related: false },
      { boundary: "Apple-Mail-Related.12", eol: "\r\n", folded: true, quoted: true, related: true },
    ].flatMap((variant) => ["present", "empty", "absent"].map((plain) => ({ ...variant, plain }))),
  )("reads $boundary (plain=$plain, folded=$folded, quoted=$quoted, related=$related)", async (variant) => {
    const token = testShortId();
    const boundary = variant.boundary;
    const alternative = [
      `Content-Type: multipart/alternative;${variant.folded ? variant.eol + "\t" : " "}boundary=${variant.quoted ? `"${boundary}"` : boundary}`,
      "",
      "This is a multipart message.",
      `--${boundary}`,
      ...(variant.plain === "absent"
        ? []
        : [
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            variant.plain === "empty" ? "" : `Gr=C3=BC=C3=9Fe aus dem Test ${token}.`,
            `--${boundary}`,
          ]),
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      `<p>Gr=C3=BC=C3=9Fe aus dem Test ${token}.</p>`,
      `--${boundary}--`,
      "End of multipart message.",
    ];
    const source = Buffer.from(
      [
        `Message-ID: <${token}@example.test>`,
        "From: sender@example.test",
        "To: reader@example.test",
        "Subject: Sanitized multipart",
        "Date: Tue, 01 Dec 2026 10:00:00 +0000",
        "MIME-Version: 1.0",
        ...(variant.related
          ? ['Content-Type: multipart/related; boundary="Outer.123"', "", "--Outer.123", ...alternative, "--Outer.123--", ""]
          : alternative),
        "",
      ].join(variant.eol),
    );
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents
        (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status, mime_structure)
      VALUES (${testShortId()}, ${mailboxId}::uuid, ${`<${token}@example.test>`}, ${new Date("2026-12-01T10:00:00Z")},
        ${source.length}, ${token.padEnd(64, "0")}, 'headers', ${{ type: "multipart/alternative" }}::jsonb) RETURNING id
    `;
    if (!message) throw new Error("Missing fixture message");
    expect(await hydrateMessageFromSource({ messageId: message.id, source: Readable.from([source]) })).toMatchObject({
      status: "hydrated",
    });
    const result = await getMessage({ context, mailboxId, messageId: message.id });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(`Grüße aus dem Test ${token}.`);
    expect(result.data.sanitizedHtml).toContain(`<p>Grüße aus dem Test ${token}.</p>`);
    const inspection = await inspectMessage({ context, mailboxId, messageId: message.id });
    expect(inspection.ok).toBe(true);
    if (inspection.ok) expect(inspection.data.parts).toHaveLength(2);
    hydrated.push({ id: message.id, token, source });
  });

  const legacy = async (fixture: (typeof hydrated)[number], text: string | null = null) => {
    await sql`DELETE FROM mail.message_parts WHERE message_id = ${fixture.id}::uuid AND content_type = 'text/plain'`;
    await sql`DELETE FROM mail.message_search_chunks WHERE message_id = ${fixture.id}::uuid AND source_kind = 'body'`;
    await sql`UPDATE mail.message_contents SET plain_text = ${text}, hydration_status = 'complete', hydration_attempt = 5,
      hydration_error_code = NULL
      WHERE id = ${fixture.id}::uuid`;
  };

  test("hydration eligibility and repair pages use partial indexes in a healthy large mailbox, including generic plans", async () => {
    const mailbox = await createMailbox(context, { name: "Eligibility projection budget" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    const [template] = await sql`SELECT source_blob_id FROM mail.message_contents WHERE id = ${hydrated[2]!.id}::uuid`;
    const ids: string[] = [];
    for (const plain of ["Readable " + "x".repeat(256 * 1024), " ".repeat(128) + "Readable", "", "\u00a0".repeat(128)]) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
        (short_id, mailbox_id, internal_date, content_hash, size_bytes, source_blob_id, sanitized_html, plain_text, hydration_status)
        VALUES (${testShortId()}, ${mailbox.data.id}::uuid, ${new Date("2026-12-01T10:00:00Z")}, ${testShortId().padEnd(64, "0")},
          128, ${template!.source_blob_id}::uuid, '<p>Fixture</p>', ${plain}, 'complete') RETURNING id`;
      ids.push(row!.id);
    }
    const candidates = await sql<{ id: string }[]>`SELECT mc.id FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${mailbox.data.id}::uuid AND ${missingMessageTextSql(true)}`;
    expect(candidates.map((row) => row.id)).toEqual([ids[3]!]);
    // Healthy, TOAST-sized texts dominate a normal mailbox. Do not disable seqscan:
    // the real planner must choose the small candidate indexes on its own.
    const shortIds = Array.from({ length: 10_001 }, () => testShortId());
    await sql`INSERT INTO mail.message_contents
      (short_id, mailbox_id, internal_date, content_hash, size_bytes, source_blob_id, sanitized_html, plain_text, hydration_status)
      SELECT fixture.short_id, ${mailbox.data.id}::uuid, ${new Date("2026-12-01T10:00:00Z")},
        repeat(md5(fixture.short_id), 2), 4096, ${template!.source_blob_id}::uuid, '<p>Healthy fixture</p>',
        (SELECT 'Readable ' || string_agg(md5(fixture.short_id || piece::text), '') FROM generate_series(1, 128) piece), 'complete'
      FROM jsonb_array_elements_text(${shortIds}::jsonb) AS fixture(short_id)`;
    expect(await buildMessageRepairIndexes()).toBe("built");
    expect(await buildMessageRepairIndexes()).toBe("ready");
    await sql`ANALYZE mail.message_contents`.simple();
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${testShortId()}, ${mailbox.data.id}::uuid, 'Bounded conversation plan', ${new Date("2026-12-01T10:00:00Z")}) RETURNING id`;
    if (!conversation) throw new Error("Missing fixture conversation");
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
      SELECT ${conversation.id}::uuid, id, row_number() OVER (ORDER BY id) - 1
      FROM mail.message_contents WHERE mailbox_id = ${mailbox.data.id}::uuid
        AND short_id IN (SELECT value FROM jsonb_array_elements_text(${shortIds.slice(0, 12)}::jsonb))`;
    await sql`ANALYZE mail.conversation_messages`.simple();
    const eligibility = () =>
      getOperatorActionEligibility({
        mailboxId: mailbox.data.id,
        input: { kind: "hydrate_missing", idempotencyKey: "eligibility-budget" },
      });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => expect((await eligibility()).eligible).toBe(true));
      expect(statements).toHaveLength(2);
      expect(statements[1]).toStartWith("SELECT EXISTS (SELECT 1 FROM mail.message_contents mc WHERE");
    } finally {
      await meter.close();
    }
    await sql`UPDATE mail.message_contents SET plain_text = '' WHERE id = ${ids[3]!}::uuid`;
    expect((await eligibility()).eligible).toBe(false);
    const db = await sql.reserve();
    try {
      await db`SET join_collapse_limit = 8`.simple();
      const limit = 3;
      const [conversationPlan] = await db<{ "QUERY PLAN": { Plan: PlanNode }[] }[]>`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        ${conversationMessageDetailsQuery({ mailboxId: mailbox.data.id, conversationId: conversation.id, limit })}`;
      const root = conversationPlan?.["QUERY PLAN"][0]?.Plan;
      if (!root) throw new Error("Missing conversation execution plan");
      const nodes = [root];
      for (const node of nodes) nodes.push(...(node.Plans ?? []));
      const messageScans = nodes.filter((node) => node["Relation Name"] === "message_contents");
      expect(messageScans.length).toBeGreaterThan(0);
      expect(messageScans.some((node) => node["Node Type"] === "Seq Scan")).toBe(false);
      const detailScans = messageScans.filter((node) => node.Alias === "mc");
      expect(detailScans.length).toBeGreaterThan(0);
      for (const node of detailScans) expect(node["Actual Rows"] * node["Actual Loops"]).toBeLessThanOrEqual(limit);
      expect(root["Actual Rows"]).toBe(limit);
      console.info("Bounded conversation detail plan:", JSON.stringify(conversationPlan));
      // Check the actual projection used by getMessage and conversation reads. CASE
      // prevents the planner evaluating the full trim before its cheap prefix guard.
      const detailPlan = JSON.stringify(
        await db`EXPLAIN (VERBOSE, FORMAT JSON)
        ${messageDetailReadQuery()} WHERE mc.id = ${ids[0]!}::uuid`,
      );
      expect(detailPlan).toContain("CASE WHEN (btrim(substr(mc.plain_text, 1, 64)");
      await db`SET plan_cache_mode = force_generic_plan`.simple();
      await db.unsafe(`PREPARE mail_repair_eligible(uuid) AS ${MESSAGE_HYDRATION_ELIGIBILITY_QUERY}`).simple();
      await db
        .unsafe(`PREPARE mail_repair_last(uuid) AS
        SELECT mc.id, now()::text AS started_at FROM mail.message_contents mc
        WHERE mc.mailbox_id = $1 AND ${messageTextRepairCandidate("mc.")} ORDER BY mc.id DESC LIMIT 1`)
        .simple();
      await db
        .unsafe(`PREPARE mail_repair_page(uuid, uuid, uuid, timestamptz) AS
        SELECT mc.id FROM mail.message_contents mc
        WHERE mc.mailbox_id = $1 AND mc.id > $2 AND mc.id <= $3
          AND mc.created_at <= $4 AND ${messageTextRepairCandidate("mc.")} ORDER BY mc.id LIMIT 500`)
        .simple();
      // Only database-generated fixture UUIDs reach these EXECUTE literals. An ordinary
      // parameterized EXPLAIN would still plan with its values despite force_generic_plan.
      const eligibilityPlan = JSON.stringify(
        await db.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE mail_repair_eligible('${mailbox.data.id}')`),
      );
      expect(eligibilityPlan).toContain("message_contents_text_repair_prefix_idx");
      expect(eligibilityPlan).toContain("message_contents_hydration_repair_idx");
      expect(eligibilityPlan).toContain("$1");
      expect(eligibilityPlan).not.toContain('"Node Type":"Seq Scan"');
      console.info("Generic repair eligibility plan:", eligibilityPlan);
      const lastPlan = JSON.stringify(
        await db.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE mail_repair_last('${mailbox.data.id}')`),
      );
      expect(lastPlan).toContain("message_contents_text_repair_prefix_idx");
      expect(lastPlan).toContain("$1");
      const pagePlan = JSON.stringify(
        await db.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE mail_repair_page('${mailbox.data.id}',
          '00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff', now())`),
      );
      expect(pagePlan).toContain("message_contents_text_repair_prefix_idx");
      expect(pagePlan).toContain("$1");
      const plans = await db<{ generic_plans: number; custom_plans: number }[]>`SELECT generic_plans::int, custom_plans::int
        FROM pg_prepared_statements WHERE name IN ('mail_repair_eligible', 'mail_repair_last', 'mail_repair_page')`;
      expect(plans).toHaveLength(3);
      for (const plan of plans) expect(plan).toMatchObject({ generic_plans: 1, custom_plans: 0 });
      console.info("Prepared repair plan counters:", JSON.stringify(plans));
      // Include complete but broken rows, too; the index tracks subsequent writes.
      await db`UPDATE mail.message_contents SET plain_text = NULL WHERE id = ${ids[3]!}::uuid`;
      expect((await eligibility()).eligible).toBe(true);
      await db`UPDATE mail.message_contents SET plain_text = '' WHERE id = ${ids[3]!}::uuid`;
      await db`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5 WHERE id = ${ids[2]!}::uuid`;
      expect((await eligibility()).eligible).toBe(true);
    } finally {
      for (const name of ["mail_repair_eligible", "mail_repair_last", "mail_repair_page"]) {
        await db
          .unsafe(`DEALLOCATE ${name}`)
          .simple()
          .catch(() => undefined);
      }
      await db`RESET plan_cache_mode`.simple();
      await db`RESET join_collapse_limit`.simple();
      db.release();
    }
  }, 60_000);

  test("text repair retains the preferred placement when a message has two folder copies", async () => {
    const mailbox = await createMailbox(context, { name: "Preferred placement repair" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    const mailboxId = mailbox.data.id;
    const template = hydrated[3]!;
    const fixture = { ...(await messageFromSource(template.source, mailboxId)), token: template.token };
    const [resource] = await sql<{ id: string }[]>`INSERT INTO mail.remote_resources
      (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${testShortId().padEnd(64, "0")}, 'active') RETURNING id`;
    const folders: string[] = [];
    for (const [index, name] of ["First", "Second"].entries()) {
      const [folder] = await sql<{ id: string }[]>`INSERT INTO mail.folders
        (short_id, remote_resource_id, stable_key, name, role)
        VALUES (${testShortId()}, ${resource!.id}::uuid, ${name}, ${name}, 'other') RETURNING id`;
      folders.push(folder!.id);
      const [ref] = await sql<{ id: string }[]>`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        VALUES (${folder!.id}::uuid, ${fixture.id}::uuid, 1, ${index + 1}) RETURNING id`;
      await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords, updated_at)
        VALUES (${ref!.id}::uuid, ${folder!.id}::uuid, ${fixture.id}::uuid,
          ${index === 0 ? "{\\\\Seen}" : "{\\\\Flagged}"}::text[], ${index === 0 ? "{first}" : "{second}"}::text[],
          ${new Date(`2026-12-0${index + 1}T10:00:00Z`)})`;
    }
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${testShortId()}, ${mailboxId}::uuid, 'Two placements', ${new Date("2026-12-01T10:00:00Z")}) RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
      VALUES (${conversation!.id}::uuid, ${fixture.id}::uuid, 0)`;
    for (const folderId of folders) {
      const read = () =>
        listConversationMessageDetails({ context, mailboxId, conversationId: conversation!.id, preferredFolderId: folderId });
      const before = await read();
      if (!before.ok) throw new Error(before.error.message);
      expect(before.data[0]?.folderId).toBe(folderId);
      await legacy(fixture);
      const after = await read();
      if (!after.ok) throw new Error(after.error.message);
      expect(after.data[0]?.folderId).toBe(folderId);
      expect(after.data[0]?.flags).toEqual(before.data[0]?.flags);
      expect(after.data[0]?.keywords).toEqual(before.data[0]?.keywords);
      expect(after.data[0]?.plainText).toContain(fixture.token);
    }
  });

  test("an old one-part complete message heals from stored source, including its body search index", async () => {
    const fixture = hydrated[2]!;
    await legacy(fixture);
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(fixture.token);
    expect(result.data.hydrationStatus).toBe("complete");
    const inspection = await inspectMessage({ context, mailboxId, messageId: fixture.id });
    if (!inspection.ok) throw new Error(inspection.error.message);
    expect(inspection.data.parts).toHaveLength(2);
    const [indexed] = await sql<{ found: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM mail.message_search_chunks WHERE message_id = ${fixture.id}::uuid AND source_kind = 'body'
        AND search_document @@ plainto_tsquery('simple', ${fixture.token})
    ) AS found`;
    expect(indexed?.found).toBe(true);
    const chunks: Buffer[] = [];
    const [message] = await sql<
      { source_blob_id: string }[]
    >`SELECT source_blob_id FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    for await (const chunk of createBlobReadable(message!.source_blob_id)) chunks.push(Buffer.from(chunk));
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(new Uint8Array(fixture.source));
  });

  test("a conversation read repairs at most one legacy source, and a later read advances the next", async () => {
    const first = hydrated[5]!;
    const second = hydrated[8]!;
    await legacy(first, " \n\t");
    await legacy(second);
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${testShortId()}, ${mailboxId}::uuid, 'Legacy alternatives', ${new Date("2026-12-01T10:00:00Z")}) RETURNING id`;
    if (!conversation) throw new Error("Missing fixture conversation");
    for (const fixture of [first, second]) {
      await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
        VALUES (${conversation.id}::uuid, ${fixture.id}::uuid, ${fixture === first ? 0 : 1})`;
    }
    const read = () => listConversationMessageDetails({ context, mailboxId, conversationId: conversation.id });
    const result = await read();
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.filter((message) => message.plainText?.trim())).toHaveLength(1);
    const next = await read();
    if (!next.ok) throw new Error(next.error.message);
    expect(next.data.filter((message) => message.plainText?.trim())).toHaveLength(2);
  });

  test("a stored source that fails stays visibly failed until an authorized explicit local retry", async () => {
    const fixture = hydrated[11]!;
    await legacy(fixture);
    const malformed = await storeReadableBlob(Readable.from([Buffer.from("No complete headers")]));
    await sql`DELETE FROM mail.message_part_chunks WHERE blob_id = ${malformed.id}::uuid`;
    const valid = await storeReadableBlob(Readable.from([fixture.source]));
    await sql`UPDATE mail.message_contents SET source_blob_id = ${malformed.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const failed = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!failed.ok) throw new Error(failed.error.message);
    expect(failed.data.hydrationStatus).toBe("complete");
    expect(failed.data.hydrationErrorCode).toBe("MIME_TEXT_REPAIR_FAILED");
    // Ordinary reads do not repeat failed parsing or spend attempts.
    const [before] = await sql`SELECT hydration_attempt FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    await getMessage({ context, mailboxId, messageId: fixture.id });
    const [after] = await sql`SELECT hydration_attempt FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    expect(after).toEqual(before);
    expect(await requestMessageBody({ context, mailboxId, messageId: fixture.id, retry: true })).toMatchObject({
      ok: true,
      data: { state: "loaded" },
    });
    const stillFailed = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!stillFailed.ok) throw new Error(stillFailed.error.message);
    expect(stillFailed.data.hydrationStatus).toBe("complete");
    expect(stillFailed.data.hydrationErrorCode).toBe("MIME_TEXT_REPAIR_FAILED");
    await sql`UPDATE mail.message_contents SET source_blob_id = ${valid.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const denied = await requestMessageBody({ context, mailboxId: crypto.randomUUID(), messageId: fixture.id, retry: true });
    expect(denied.ok).toBe(false);
    // No provider reference exists: retry must parse the local source.
    expect(await requestMessageBody({ context, mailboxId, messageId: fixture.id, retry: true })).toMatchObject({
      ok: true,
      data: { state: "loaded" },
    });
    const repaired = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!repaired.ok) throw new Error(repaired.error.message);
    expect(repaired.data.plainText).toContain(fixture.token);
  });

  test("healthy reads spend no statements on MIME parts or source blobs", async () => {
    const fixture = hydrated[0]!;
    await getMessage({ context, mailboxId, messageId: fixture.id });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const result = await getMessage({ context, mailboxId, messageId: fixture.id });
        expect(result.ok).toBe(true);
      });
      expect(statements).toHaveLength(13);
      expect(statements.filter((statement) => /message_part_chunks|UPDATE mail.message_contents|WITH candidate/.test(statement))).toEqual(
        [],
      );
    } finally {
      await meter.close();
    }
  });

  test.each(["<div></div>", "<p>&nbsp;</p>", "<br><br>"])("HTML %s records known empty text without repeated repair", async (html) => {
    const fixture = hydrated[14]!;
    await legacy(fixture);
    const source = fixture.source.toString().replace(/<p>[^\r\n]*<\/p>/, html);
    const blob = await storeReadableBlob(Readable.from([Buffer.from(source)]));
    await sql`UPDATE mail.message_contents SET source_blob_id = ${blob.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const first = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.hydrationStatus).toBe("complete");
    expect(first.data.plainText).toBe("");
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => getMessage({ context, mailboxId, messageId: fixture.id }));
      expect(statements).toHaveLength(13);
    } finally {
      await meter.close();
    }
  });

  test("HTML beyond the existing text-conversion budget is visibly failed with its source retained", async () => {
    const fixture = hydrated[17]!;
    await legacy(fixture);
    const source = Buffer.from(fixture.source.toString().replace(/<p>[^\r\n]*<\/p>/, `<p>${"x".repeat(10 * 1024 * 1024)}</p>`));
    const blob = await storeReadableBlob(Readable.from([source]));
    await sql`UPDATE mail.message_contents SET source_blob_id = ${blob.id}::uuid, size_bytes = ${source.length}
      WHERE id = ${fixture.id}::uuid`;
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.hydrationStatus).toBe("complete");
    expect(result.data.hydrationErrorCode).toBe("MIME_TEXT_REPAIR_FAILED");
    const inspection = await inspectMessage({ context, mailboxId, messageId: fixture.id });
    if (!inspection.ok) throw new Error(inspection.error.message);
    expect(inspection.data.hydrationErrorCode).toBe("MIME_TEXT_REPAIR_FAILED");
    expect(inspection.data.source.available).toBe(true);
  }, 30_000);

  test("repairing text preserves existing attachment IDs and their part references", async () => {
    const fixture = hydrated[20]!;
    const source = Buffer.from(
      fixture.source
        .toString()
        .replace(
          "--Outer.123--",
          [
            "--Outer.123",
            "Content-Type: image/png",
            'Content-Disposition: inline; filename="logo.png"',
            "Content-ID: <logo@example.test>",
            "Content-Transfer-Encoding: base64",
            "",
            "aW1hZ2U=",
            "--Outer.123--",
          ].join("\r\n"),
        ),
    );
    await sql`UPDATE mail.message_contents SET hydration_status = 'headers', hydration_attempt = 0, size_bytes = ${source.length}
      WHERE id = ${fixture.id}::uuid`;
    await hydrateMessageFromSource({ messageId: fixture.id, source: Readable.from([source]) });
    const attachments = () =>
      sql`SELECT id, short_id, part_id, blob_id, checksum FROM mail.attachments WHERE message_id = ${fixture.id}::uuid`;
    const before = await attachments();
    expect(before).toHaveLength(1);
    await legacy(fixture);
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(fixture.token);
    expect(await attachments()).toEqual(before);
  });

  test.each([
    { status: "done", snooze: null },
    { status: "waiting", snooze: null },
    { status: "done", snooze: "2027-01-01T10:00:00Z" },
  ])("text repair preserves $status, snooze=$snooze, revision and activity", async ({ status, snooze }) => {
    const fixture = hydrated[0]!;
    await legacy(fixture);
    await sql`DELETE FROM mail.conversation_messages WHERE message_id = ${fixture.id}::uuid`;
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, latest_message_at, work_status, snoozed_until)
      VALUES (${testShortId()}, ${mailboxId}::uuid, 'Already processed', ${new Date("2026-12-01T10:00:00Z")}, ${status},
        ${snooze}::timestamptz) RETURNING id`;
    if (!conversation) throw new Error("Missing fixture conversation");
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, status_covered)
      VALUES (${conversation.id}::uuid, ${fixture.id}::uuid, 0, NULL)`;
    const snapshot = () => sql`SELECT to_jsonb(c) AS conversation,
      (SELECT count(*) FROM mail.activity_events WHERE conversation_id = c.id) AS activity
      FROM mail.conversations c WHERE id = ${conversation.id}::uuid`;
    const before = await snapshot();
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(fixture.token);
    expect(result.data.hydrationStatus).toBe("complete");
    expect(await snapshot()).toEqual(before);
  });

  test("six failed text retries preserve the complete timeline and hydration attempt", async () => {
    const fixture = hydrated[0]!;
    await legacy(fixture);
    const blob = await storeReadableBlob(Readable.from([Buffer.from("Broken fixture")]));
    await sql`DELETE FROM mail.message_part_chunks WHERE blob_id = ${blob.id}::uuid`;
    const [source] = await sql`SELECT source_blob_id FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    await sql`UPDATE mail.message_contents SET source_blob_id = ${blob.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const before = await sql`SELECT to_jsonb(c) AS conversation FROM mail.conversations c
      JOIN mail.conversation_messages cm ON cm.conversation_id = c.id WHERE cm.message_id = ${fixture.id}::uuid`;
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        expect(await repairMessageText({ messageId: fixture.id, retry: true })).toBe("failed");
      }
      const [current] = await sql`SELECT hydration_status, hydration_attempt, hydration_error_code
        FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
      expect(current).toEqual({ hydration_status: "complete", hydration_attempt: 5, hydration_error_code: "MIME_TEXT_REPAIR_FAILED" });
      expect(
        await sql`SELECT to_jsonb(c) AS conversation FROM mail.conversations c
        JOIN mail.conversation_messages cm ON cm.conversation_id = c.id WHERE cm.message_id = ${fixture.id}::uuid`,
      ).toEqual(before);
    } finally {
      await sql`UPDATE mail.message_contents SET source_blob_id = ${source!.source_blob_id}::uuid, hydration_error_code = NULL
        WHERE id = ${fixture.id}::uuid`;
    }
  });

  test("a cancelled reader releases its queued repair claim without changing the message state", async () => {
    const fixture = hydrated[0]!;
    await legacy(fixture);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held = withProcessingMemory({ weightBytes: MAIL_PROCESSING_MEMORY_BUDGET_BYTES, label: "test-hold" }, async () => {
      started.resolve();
      await release.promise;
    });
    await started.promise;
    const controller = new AbortController();
    const reading = getMessage({ context: { ...context, signal: controller.signal }, mailboxId, messageId: fixture.id });
    void reading.catch(() => undefined);
    try {
      const deadline = performance.now() + 10_000;
      while (processingMemoryState().waiting === 0 && performance.now() < deadline) await Bun.sleep(10);
      expect(processingMemoryState().waiting).toBe(1);
      controller.abort(new Error("Reader disconnected"));
      await expect(reading).rejects.toThrow("Reader disconnected");
      expect(processingMemoryState().waiting).toBe(0);
      const [current] = await sql`SELECT hydration_status, hydration_attempt, hydration_error_code, hydration_claim_id
        FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
      expect(current).toEqual({ hydration_status: "complete", hydration_attempt: 5, hydration_error_code: null, hydration_claim_id: null });
    } finally {
      controller.abort();
      release.resolve();
      await held;
      await reading.catch(() => undefined);
    }
    expect(await repairMessageText({ messageId: fixture.id })).toBe("repaired");
  }, 15_000);

  const messageFromSource = async (source: Buffer, targetMailboxId: string) => {
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${testShortId()}, ${targetMailboxId}::uuid, ${`<${testShortId()}@example.test>`}, ${new Date("2026-12-01T10:00:00Z")},
        ${source.length}, ${testShortId().padEnd(64, "0")}, 'headers') RETURNING id`;
    if (!message) throw new Error("Missing fixture message");
    await hydrateMessageFromSource({ messageId: message.id, source: Readable.from([source]) });
    return { id: message.id, source, token: "Synthetic" };
  };

  test.each(["apple", "gmx", "ios-nested"])(
    "rebuilds the sanitized %s structure through the reader and maintenance command",
    async (kind) => {
      const outer = "Apple-Mail=_Aa12-34.56";
      const imageBytes = kind === "gmx" ? Buffer.alloc(5.5 * 1024 * 1024, 0x61) : Buffer.from("synthetic image");
      const image = [
        "Content-Type: image/jpeg",
        'Content-Disposition: attachment; filename="photo.jpg"',
        "Content-Transfer-Encoding: base64",
        "",
        imageBytes
          .toString("base64")
          .match(/.{1,76}/g)!
          .join("\r\n"),
      ];
      const html = [
        "Content-Type: text/html; charset=utf-8",
        "Content-Transfer-Encoding: quoted-printable",
        "",
        `<p>Synthetic ${kind} message. ${"An invented sentence. ".repeat(kind === "apple" ? 200 : 20)}</p>`
          .match(/.{1,70}/g)!
          .join("=\r\n"),
      ];
      const source = Buffer.from(
        [
          `Message-ID: <${testShortId()}@example.test>`,
          "From: sender@example.test",
          "To: reader@example.test",
          "Subject: Synthetic structure",
          "Date: Tue, 01 Dec 2026 10:00:00 +0000",
          "Mime-Version: 1.0 (1.0)",
          `Content-Type: multipart/${kind === "gmx" ? "mixed" : "alternative"};`,
          ` boundary="${outer}"`,
          ...(kind === "gmx" ? [] : ["Content-Transfer-Encoding: 7bit"]),
          "",
          `--${outer}`,
          ...(kind === "ios-nested"
            ? [
                "Content-Type: text/plain; charset=utf-8",
                "",
                "",
                `--${outer}`,
                'Content-Type: multipart/mixed; boundary="Mixed.123"',
                "",
                "--Mixed.123",
                ...html,
                "--Mixed.123",
                ...image,
                "--Mixed.123",
                ...html,
                "--Mixed.123--",
              ]
            : html),
          ...(kind === "gmx" ? [`--${outer}`, ...image] : []),
          `--${outer}--`,
          "",
        ].join("\r\n"),
      );
      const structureMailbox = await createMailbox(context, { name: `Synthetic ${kind}` });
      if (!structureMailbox.ok) throw new Error(structureMailbox.error.message);
      const targetMailboxId = structureMailbox.data.id;
      const fixture = await messageFromSource(source, targetMailboxId);
      const original = await getMessage({ context, mailboxId: targetMailboxId, messageId: fixture.id });
      if (!original.ok) throw new Error(original.error.message);
      expect(original.data.plainText).toContain(`Synthetic ${kind} message.`);
      const attachmentRows = () => sql`SELECT * FROM mail.attachments WHERE message_id = ${fixture.id}::uuid`;
      const attachments = await attachmentRows();
      const [projection] = await sql<{ html_bytes: number }[]>`SELECT octet_length(sanitized_html) AS html_bytes
        FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
      const repairWeight = estimateHydrationWorkingSet({
        sourceBytes: source.length,
        htmlBytes: Math.min(MAX_HYDRATION_HTML_LENGTH, 2 * projection!.html_bytes),
      });
      await legacy(fixture);
      resetProcessingMemoryHighWater();
      const repaired = await getMessage({ context, mailboxId: targetMailboxId, messageId: fixture.id });
      if (!repaired.ok) throw new Error(repaired.error.message);
      expect(repaired.data.plainText).toContain(`Synthetic ${kind} message.`);
      expect(await attachmentRows()).toEqual(attachments);
      if (kind === "gmx") expect(processingMemoryState().largestAloneBytes).toBe(repairWeight);
      await legacy(fixture);
      resetProcessingMemoryHighWater();
      const command = await createMailCommand({
        context,
        mailboxId: targetMailboxId,
        input: { kind: "hydrate_missing", idempotencyKey: `text-${testShortId()}` },
        enqueue: false,
      });
      if (!command.ok) throw new Error(command.error.message);
      expect(await executeMaintenanceCommand(command.data.id, undefined, { enqueueWork: false })).toBe("confirmed");
      // Verify the stored index/projection directly: no reader has opened this legacy state.
      const [stored] = await sql`SELECT plain_text, hydration_status FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
      expect(stored?.plain_text).toContain(`Synthetic ${kind} message.`);
      expect(stored?.hydration_status).toBe("complete");
      expect(await attachmentRows()).toEqual(attachments);
      if (kind === "gmx") expect(processingMemoryState().largestAloneBytes).toBe(repairWeight);
    },
    60_000,
  );

  test("background repair traverses keyset pages without opening messages", async () => {
    const mailbox = await createMailbox(context, { name: "Unopened legacy sources" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    const [template] = await sql`SELECT source_blob_id, sanitized_html, size_bytes FROM mail.message_contents
      WHERE id = ${hydrated[1]!.id}::uuid`;
    const shortIds = Array.from({ length: 501 }, () => testShortId());
    const ids = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, internal_date, content_hash, size_bytes, source_blob_id, sanitized_html, hydration_status)
      SELECT fixture.short_id, ${mailbox.data.id}::uuid, ${new Date("2026-12-01T10:00:00Z")},
        md5(fixture.short_id) || md5(fixture.short_id), ${template!.size_bytes}, ${template!.source_blob_id}::uuid,
        ${template!.sanitized_html}, 'complete'
      FROM jsonb_array_elements_text(${shortIds}::jsonb) AS fixture(short_id) RETURNING id`;
    expect(ids).toHaveLength(501);
    let heartbeats = 0;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(
          await repairMailboxMessageTexts({
            mailboxId: mailbox.data.id,
            heartbeat: async () => {
              heartbeats++;
            },
          }),
        ).toEqual({ textRepaired: 501, textFailed: 0 });
      });
      // The meter intentionally keeps only the first 120 characters of each statement.
      const pages = statements.filter((statement) =>
        statement.startsWith("SELECT mc.id FROM mail.message_contents mc WHERE mc.mailbox_id"),
      );
      expect(pages).toHaveLength(2);
      expect(heartbeats).toBe(2);
      const [remaining] = await sql`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE plain_text IS NULL)::int AS missing FROM mail.message_contents
        WHERE mailbox_id = ${mailbox.data.id}::uuid`;
      expect(remaining).toEqual({ total: 501, missing: 0 });
    } finally {
      await meter.close();
    }
  }, 120_000);
});
