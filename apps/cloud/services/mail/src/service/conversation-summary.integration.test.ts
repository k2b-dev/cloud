import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import { getAiDailySourceStats, reserveAiDailyBudget } from "./ai-daily-budget";
import type { MailRequestContext } from "./auth";
import { createConversationComment, listConversationComments, updateConversationComment } from "./collaboration";
import {
  getConversationSummary,
  loadConversationSummary,
  updateConversationSummary,
  writeAutomatedConversationSummary,
} from "./conversation-summary";
import { migrateInternalNotes } from "./conversation-summary-migrate";
import { mergeConversations, splitConversation } from "./conversations";
import { createMailbox } from "./mailboxes";

const suite = suiteFor("database", "nats", "valkey");
const NOW = new Date("2026-10-27T12:00:00.000Z");

suite("durable conversation summaries", () => {
  let context: MailRequestContext;
  let reader: MailRequestContext;
  let mailboxId = "";
  const userIds: string[] = [];
  const grants: string[] = [];
  let messageSequence = 0;
  const source = { id: "summary-rule", name: "Summary rule", maxAiCallsPerDay: 200 };

  beforeAll(async () => {
    setSystemTime(NOW);
    const makeContext = async (name: string): Promise<MailRequestContext> => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
        VALUES (${`summary-${name}-${crypto.randomUUID()}`}, 'local', 'user', ${name}) RETURNING id`;
      if (!row) throw new Error("Missing test user");
      userIds.push(row.id);
      const user = await accounts.users.get({ id: row.id });
      if (!user) throw new Error("Missing test user profile");
      return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
    };
    context = await makeContext("Summary writer");
    reader = await makeContext("Summary reader");
    if (context.actor.kind !== "user") throw new Error("Expected writer");
    mailboxId = unwrap(await createMailbox(context, { name: "Summary fixture" })).id;
    if (reader.accessSubject.type !== "user") throw new Error("Expected reader");
    grants.push(unwrap(await grantMailboxAccess({ context, mailboxId, principal: reader.accessSubject, permission: "read" })).id);
  });
  afterAll(async () => {
    setSystemTime();
    await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    for (const id of grants) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  const conversation = async (messageCount = 1) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id,mailbox_id,subject,latest_message_at)
      VALUES (${newShortId()},${mailboxId}::uuid,'Summary test',${NOW}) RETURNING id`;
    if (!row) throw new Error("Missing conversation");
    const scope = { mailboxId, conversationId: row.id };
    await addMessages(scope.conversationId, messageCount);
    return scope;
  };
  const addMessages = async (conversationId: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
        (short_id,mailbox_id,message_id,subject,normalized_subject,internal_date,size_bytes,content_hash,hydration_status,plain_text)
        VALUES (${newShortId()},${mailboxId}::uuid,${`<${crypto.randomUUID()}@example.test>`},'Summary','summary',${NOW},100,${(++messageSequence).toString(16).padStart(64, "0")},'complete',${`Message ${i}`}) RETURNING id`;
      if (!message) throw new Error("Missing message");
      await sql`INSERT INTO mail.conversation_messages (conversation_id,message_id,position)
        VALUES (${conversationId}::uuid,${message.id}::uuid,${i})`;
    }
  };
  const state = async (scope: { mailboxId: string; conversationId: string }) => unwrap(await getConversationSummary({ ...scope, context }));

  const writePrepared = async (scope: { mailboxId: string; conversationId: string }) => {
    const current = await state(scope);
    return unwrap(
      await writeAutomatedConversationSummary({
        ...scope,
        context,
        input: { summary: "Automation", expectedRevision: current.conversationRevision, expectedSummaryRevision: current.summaryRevision },
      }),
    );
  };

  test("clearing removes the selected text and keeps earlier entries and the manual decision", async () => {
    const scope = await conversation();
    const update = (summary: string | null, expectedSummaryRevision: number, actor = context) =>
      updateConversationSummary({ ...scope, context: actor, input: { summary, expectedSummaryRevision } });
    unwrap(await update("Retained", 1));
    unwrap(await update("Remove me", 2));
    expect((await update(null, 3, reader)).ok).toBe(false);
    expect((await update(null, 2)).ok).toBe(false);
    expect(await state(scope)).toMatchObject({ summary: "Remove me", summaryRevision: 3 });
    expect(unwrap(await update(null, 3))).toMatchObject({ summary: null, summaryRevision: 4, source: "person" });
    const entries = unwrap(await listConversationComments({ ...scope, context: reader, includeSummaries: true }));
    expect(entries.items.map((entry) => entry.body)).toEqual(["Retained"]);
    expect((await writePrepared(scope)).skipped).toBe("edited_by_person");
  });

  test("merge retains both histories and split keeps conversation-wide entries on their parent", async () => {
    const target = await conversation();
    const other = await conversation();
    const [message] = await sql<
      { id: string }[]
    >`SELECT message_id AS id FROM mail.conversation_messages WHERE conversation_id=${other.conversationId}::uuid`;
    if (!message) throw new Error("Missing message");
    const write = async (scope: typeof target, summary: string) =>
      unwrap(await updateConversationSummary({ ...scope, context, input: { summary, expectedSummaryRevision: 1 } }));
    const first = await write(target, "Target text");
    const second = await write(other, "Source text");
    const merged = unwrap(
      await mergeConversations({
        context,
        mailboxId,
        targetConversationId: target.conversationId,
        input: {
          sourceConversationId: other.conversationId,
          expectedTargetRevision: first.conversationRevision,
          expectedSourceRevision: second.conversationRevision,
          confirm: true,
          reason: "Messages belong together",
        },
      }),
    );
    expect(await state(target)).toMatchObject({ summary: "Target text", summaryRevision: 2 });
    const history = async (conversationId: string) =>
      unwrap(await listConversationComments({ context, mailboxId, conversationId, includeSummaries: true })).items.map((item) => item.body);
    expect(await history(target.conversationId)).toEqual(["Source text"]);
    expect((await getConversationSummary({ ...other, context })).ok).toBe(false);
    const split = unwrap(
      await splitConversation({
        ...target,
        context,
        input: { messageIds: [message.id], expectedRevision: merged.target.revision, confirm: true, reason: "Separate request" },
      }),
    );
    expect(await history(split.created.id)).toEqual([]);
    expect(await state({ mailboxId, conversationId: split.created.id })).toMatchObject({ summary: null });
    expect(await state(target)).toMatchObject({ summary: "Target text" });
    expect(await history(target.conversationId)).toEqual(["Source text"]);
  });

  test("a new summary preserves the previous entry in the shared timeline, with the same revision guard for two writers", async () => {
    const scope = await conversation();
    const write = (summary: string, expectedSummaryRevision: number) =>
      updateConversationSummary({ ...scope, context, input: { summary, expectedSummaryRevision } });
    unwrap(await write("First", 1));
    unwrap(await createConversationComment({ ...scope, context, input: { body: "Note" } }));
    const results = await Promise.all([write("Second", 2), write("Concurrent", 2)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(await state(scope)).toMatchObject({ summaryRevision: 3 });
    const history = unwrap(await listConversationComments({ ...scope, context, includeSummaries: true, order: "newest" }));
    expect(history.items.map((entry) => entry.body)).toEqual(["First", "Note"]);
    const first = history.items[0]!;
    expect(first).toMatchObject({
      revision: 2,
      canEdit: false,
      canDelete: false,
      summary: { source: "person" },
      author: { id: userIds[0] },
    });
    const changed = await updateConversationComment({
      ...scope,
      context,
      commentId: first.id,
      input: { body: "Overwritten", expectedRevision: 2 },
    });
    expect(changed.ok).toBe(false);
    expect(unwrap(await listConversationComments({ ...scope, context })).items.map((item) => item.body)).toEqual(["Note"]);
    const page = unwrap(await listConversationComments({ ...scope, context, includeSummaries: true, order: "newest", limit: 1 }));
    expect(page.items[0]?.body).toBe("Note");
    expect(
      unwrap(
        await listConversationComments({ ...scope, context, includeSummaries: true, order: "newest", limit: 1, cursor: page.nextCursor! }),
      ).items[0]?.body,
    ).toBe("First");
  });

  test("summary locking permits sync's conversation key-share then mailbox update", async () => {
    const scope = await conversation();
    const syncLocked = Promise.withResolvers<void>();
    const mailboxLocked = Promise.withResolvers<void>();
    const sync = sql.begin(async (db) => {
      await db`SELECT id FROM mail.conversations WHERE id = ${scope.conversationId}::uuid FOR KEY SHARE`;
      syncLocked.resolve();
      await mailboxLocked.promise;
      await db`UPDATE mail.mailboxes SET name = name WHERE id = ${mailboxId}::uuid`;
    });
    await syncLocked.promise;
    const summary = sql.begin(async (db) => {
      await db`SELECT id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid FOR UPDATE`;
      mailboxLocked.resolve();
      return loadConversationSummary({ ...scope, db, lock: true });
    });
    const [, row] = await Promise.all([sync, summary]);
    expect(Number(row?.summary_revision)).toBe(1);
  });

  test("prepared automation summaries protect person text and both revisions", async () => {
    const scope = await conversation();
    const write = (summary: string, expectedRevision: number, expectedSummaryRevision: number) =>
      writeAutomatedConversationSummary({ ...scope, context, input: { summary, expectedRevision, expectedSummaryRevision } });
    const first = unwrap(await write("Prepared summary", 1, 1));
    expect(first).toMatchObject({
      skipped: null,
      value: { summary: "Prepared summary", source: "automation", summaryRevision: 2, conversationRevision: 2 },
    });
    const staleText = await write("Stale text", 2, 1);
    expect(!staleText.ok && staleText.error.code).toBe("CONFLICT");
    await sql`UPDATE mail.conversations SET revision = revision + 1 WHERE id = ${scope.conversationId}::uuid`;
    const staleSource = await write("Stale source", 2, 2);
    expect(!staleSource.ok && staleSource.error.code).toBe("CONFLICT");
    unwrap(await updateConversationSummary({ ...scope, context, input: { summary: "Human text", expectedSummaryRevision: 2 } }));
    let current = await state(scope);
    expect(unwrap(await write("Replace person", current.conversationRevision, current.summaryRevision)).skipped).toBe("edited_by_person");
    expect((await state(scope)).summary).toBe("Human text");
    unwrap(
      await updateConversationSummary({ ...scope, context, input: { summary: null, expectedSummaryRevision: current.summaryRevision } }),
    );
    current = await state(scope);
    expect(unwrap(await write("Replace clear", current.conversationRevision, current.summaryRevision)).skipped).toBe("edited_by_person");
    expect(await state(scope)).toMatchObject({ summary: null, source: "person", summaryRevision: current.summaryRevision });
  });

  test("automation coverage excludes pending and failed bodies even with unchanged conversation revision", async () => {
    const scope = await conversation(4);
    // The pending envelope is older than a complete body; a failed body is newer. The newest has its text and still
    // loads its attachments, which counts like a complete one.
    await sql`UPDATE mail.message_contents content
      SET hydration_status = CASE link.position WHEN 0 THEN 'envelope' WHEN 2 THEN 'failed' ELSE 'body' END,
        plain_text = CASE WHEN link.position = 3 THEN content.plain_text END
      FROM mail.conversation_messages link
      WHERE link.message_id = content.id AND link.conversation_id = ${scope.conversationId}::uuid
        AND link.position IN (0, 2, 3)`;
    const result = unwrap(
      await writeAutomatedConversationSummary({
        ...scope,
        context,
        input: { summary: "Only the loaded messages", expectedRevision: 1, expectedSummaryRevision: 1 },
      }),
    );
    expect(result.value).toMatchObject({ coveredMessageCount: 2, newMessagesSince: 2, source: "automation" });
    expect(await state(scope)).toMatchObject({ coveredMessageCount: 2, newMessagesSince: 2 });
  });

  const seedTask = async (scope: { mailboxId: string; conversationId: string }, suffix: string) => {
    const [task] = await sql<{ id: string }[]>`INSERT INTO ai.workflow_task
      (app_id,scope_id,source_id,step_key,effect_key,kind,request,input_hash,model_profile_id,status,completed_at)
      VALUES ('mail',${scope.mailboxId},${`${scope.conversationId}:${suffix}`},'conversation-summary',${crypto.randomUUID()},
        'generate_text',${{ input: "Private summary source" }}::jsonb,${"0".repeat(64)},'fixture','succeeded',now()) RETURNING id`;
    if (!task) throw new Error("Missing task fixture");
    return task.id;
  };

  const seedRequest = async (scope: { mailboxId: string; conversationId: string }, rule: typeof source) => {
    const key = crypto.randomUUID();
    unwrap(
      await reserveAiDailyBudget({
        mailboxId: scope.mailboxId,
        sourceId: rule.id,
        sourceName: rule.name,
        maxAiCallsPerDay: rule.maxAiCallsPerDay,
        reservationKey: key,
        plannedMaxCalls: 1,
      }),
    );
    await sql`INSERT INTO mail.conversation_summary_requests (mailbox_id,conversation_id,request_id,request,status,due_at)
      VALUES (${scope.mailboxId}::uuid,${scope.conversationId}::uuid,${key}::uuid,${{ context, source: rule }}::jsonb,'pending',now())`;
  };

  test("the note cutover preserves selected, historical, cleared and inline summaries and retires only their old jobs", async () => {
    const scope = await conversation();
    await writePrepared(scope);
    await sql`UPDATE mail.conversation_comments SET summary_metadata = summary_metadata ||
      '{"source":"workflow","author":{"kind":"workflow","id":"former","name":"Rule"},"ai":true,"truncated":false}'::jsonb
      WHERE conversation_id=${scope.conversationId}::uuid`;
    unwrap(await updateConversationSummary({ ...scope, context, input: { summary: "Manual edit", expectedSummaryRevision: 2 } }));
    const comment = unwrap(await createConversationComment({ ...scope, context, input: { body: "Keep me" } }));
    const previous = await state(scope);
    const cleared = await conversation();
    unwrap(await updateConversationSummary({ ...cleared, context, input: { summary: "Remove", expectedSummaryRevision: 1 } }));
    unwrap(await updateConversationSummary({ ...cleared, context, input: { summary: null, expectedSummaryRevision: 2 } }));
    const empty = await state(cleared);
    const inline = await conversation();
    const manualRequest = await conversation();
    await writePrepared(manualRequest);
    await sql`UPDATE mail.conversation_comments SET summary_metadata = summary_metadata ||
      '{"source":"manual_ai","snapshotMessageCount":1,"ai":true,"nextStep":{"text":"Hint"}}'::jsonb
      WHERE conversation_id=${manualRequest.conversationId}::uuid`;
    const requested = await state(manualRequest);
    const retired = await seedTask(scope, "old");
    const other = await seedTask(scope, "unrelated");
    await sql`UPDATE ai.workflow_task SET step_key='unrelated' WHERE id=${other}::uuid`;
    await sql.begin(async (db) => {
      await db`DELETE FROM mail.schema_migrations WHERE version=7`;
      await db`ALTER TABLE mail.conversations ADD COLUMN summary text`;
      await db`UPDATE mail.conversations SET summary='Legacy text',summary_revision=3 WHERE id=${inline.conversationId}::uuid`;
      await db`UPDATE mail.conversations SET summary='Older inline text' WHERE id=${scope.conversationId}::uuid`;
      await db`UPDATE mail.conversations SET summary='Automation' WHERE id=${manualRequest.conversationId}::uuid`;
      await db`CREATE TABLE mail.conversation_summary_requests (
        mailbox_id uuid,conversation_id uuid,request_id uuid,request jsonb,status text,due_at timestamptz)`;
    });
    try {
      await seedRequest(scope, source);
      const timestamps = () => sql`SELECT c.updated_at::text AS conversation, e.updated_at::text AS entry
        FROM mail.conversations c JOIN mail.conversation_comments e ON e.id=c.summary_entry_id
        WHERE c.id=${scope.conversationId}::uuid`;
      const originalTimes = await timestamps();
      expect(originalTimes).toHaveLength(1);
      await sql.begin(migrateInternalNotes);
      expect(await timestamps()).toEqual(originalTimes);
      expect(
        await sql`SELECT tgname FROM pg_trigger WHERE tgenabled='O'
        AND tgrelid IN ('mail.conversations'::regclass, 'mail.conversation_comments'::regclass)
        AND tgname IN ('conversations_touch_updated_at','conversation_comments_touch_updated_at')`,
      ).toHaveLength(2);
      expect(await state(scope)).toEqual(previous);
      expect((await writePrepared(scope)).skipped).toBe("edited_by_person");
      expect(await state(cleared)).toEqual(empty);
      expect((await writePrepared(cleared)).skipped).toBe("edited_by_person");
      expect(await state(inline)).toMatchObject({ summary: "Legacy text", summaryRevision: 3, source: "person" });
      expect((await writePrepared(inline)).skipped).toBe("edited_by_person");
      expect(await state(manualRequest)).toEqual({ ...requested, source: "automation" });
      const entries = unwrap(await listConversationComments({ ...scope, context: reader, includeSummaries: true })).items;
      expect(entries).toHaveLength(3);
      expect(entries.find((entry) => entry.id === comment.id)?.body).toBe("Keep me");
      expect(entries.find((entry) => entry.body === "Older inline text")?.summary?.source).toBe("person");
      expect(unwrap(await listConversationComments({ ...manualRequest, context, includeSummaries: true })).items).toHaveLength(0);
      expect(entries.find((entry) => entry.body === "Automation")).toMatchObject({
        body: "Automation",
        author: { kind: "unknown" },
        summary: { source: "automation" },
      });
      expect(
        await sql`SELECT 1 FROM mail.conversation_comments WHERE conversation_id=${manualRequest.conversationId}::uuid
        AND summary_metadata ?| ARRAY['ai','nextStep','snapshotMessageCount']`,
      ).toHaveLength(0);
      expect(await sql<{ id: string }[]>`SELECT id FROM ai.workflow_task WHERE id IN (${retired}::uuid,${other}::uuid)`).toEqual([
        { id: other },
      ]);
      expect(await sql<{ gone: boolean }[]>`SELECT to_regclass('mail.conversation_summary_requests') IS NULL AS gone`).toEqual([
        { gone: true },
      ]);
      expect(
        await sql`SELECT 1 FROM information_schema.columns WHERE table_schema='mail' AND table_name='conversations' AND column_name='summary'`,
      ).toHaveLength(0);
      expect(
        unwrap(await getAiDailySourceStats({ mailboxId, sourceId: source.id, maxAiCallsPerDay: source.maxAiCallsPerDay })).reservedAiCalls,
      ).toBe(0);
      const added = await conversation();
      await writePrepared(added);
      await sql.begin(migrateInternalNotes);
      expect((await state(added)).summary).toBe("Automation");
      expect(await state(scope)).toEqual(previous);
    } finally {
      await sql`DELETE FROM ai.workflow_task WHERE id IN (${retired}::uuid,${other}::uuid)`;
    }
  });
});
