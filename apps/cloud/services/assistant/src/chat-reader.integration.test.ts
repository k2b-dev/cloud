import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiConversations, aiProjects } from "@k2b/cloud/ai";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { assistantCapabilities } from "./capabilities";
import { testIdentity } from "./chat-code/test-identity";

/** Measured: the five of a chat without project, and one more for the project read with the person's right. */
const PROJECT_CHAT_STATEMENTS = 6;

// The installation's zone is a cached Core setting.
suiteFor("database", "valkey")("Assistant chat reader", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const owner = {
    ...testIdentity("33333333-3333-4333-8333-333333333333"),
    locale: "de",
    requestId: "chat-reader",
    origin: "http" as const,
  };
  const other = {
    ...testIdentity("44444444-4444-4444-8444-444444444444"),
    locale: "de",
    requestId: "chat-reader",
    origin: "http" as const,
  };
  const reader = assistantCapabilities.queries["chat.read"];
  const read = (id: string, context: typeof owner) =>
    reader.run(reader.input.parse({ id }), { ...context, signal: new AbortController().signal });
  beforeAll(async () => {
    database = await useMigratedDatabase("assistant_chat_reader");
    for (const who of [owner, other])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name)
        VALUES(${who.user.id}::uuid,${who.user.id},'local','user','Chat reader test')`;
  }, 120_000);
  afterAll(async () => {
    await sql.close();
    await database?.drop();
  });

  test("the owner reads the preview of a chat; another person and a deleted chat get nothing, in a fixed number of statements", async () => {
    const chat = await aiConversations.createConversation({ ownerUserId: owner.user.id, title: "Montage Berger: Materialliste" });
    let seq = 0;
    for (const message of [
      { role: "user", content: [{ type: "text", text: "Was fehlt für die Montage?" }] },
      { role: "assistant", content: [{ type: "text", text: "Es fehlen noch **4 Sockelblenden**." }] },
    ]) {
      seq += 1;
      await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message)
        VALUES (${testShortId()}, ${chat.id}, ${seq}, 'message', ${message.role},
          ${JSON.stringify(message)}::text::jsonb)`;
    }

    const allowed = await read(chat.shortId, owner);
    if (!allowed.ok) throw new Error("Expected the owner's chat");
    const view = bindView(allowed.data.view, allowed.data.data);
    validateBlocks(view.blocks, "preview", { appId: "assistant", appPrefixes: ["/app/assistant"], envelope: allowed.data });
    expect(view.blocks.map((block) => block.kind)).toEqual(["Detail", "Section"]);
    expect(allowed.data.data.latestAnswer).toBe("Es fehlen noch **4 Sockelblenden**.");

    // The preview is read once per chosen search hit: its statements stay a small, fixed number.
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => read(chat.shortId, owner));
      // The chat, one page of messages, and its results with their count; the zone comes from the settings cache.
      expect(statements).toHaveLength(5);
    } finally {
      await meter.close();
    }

    const refused = await read(chat.shortId, other);
    expect(refused.ok).toBeFalse();
    expect(JSON.stringify(refused)).not.toContain("Sockelblenden");
    expect(JSON.stringify(refused)).not.toContain("Materialliste");

    await sql`DELETE FROM ai.conversations WHERE id = ${chat.id}`;
    const gone = await read(chat.shortId, owner);
    expect(gone.ok).toBeFalse();
    expect(JSON.stringify(gone)).not.toContain("Sockelblenden");
  });

  test("a chat in a project names the project, read with the person's right, in a fixed number of statements", async () => {
    const project = await aiProjects.create({ subject: owner, name: "Buchhaltung" });
    const chat = await aiConversations.createConversation({ ownerUserId: owner.user.id, title: "Mahnung 2026-118", projectId: project.id });
    const allowed = await read(chat.shortId, owner);
    if (!allowed.ok) throw new Error("Expected the owner's chat");
    expect(allowed.data.data.project).toEqual({ id: project.shortId, name: "Buchhaltung" });
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => read(chat.shortId, owner));
      // The project and its access add to the chat, its messages and its results.
      expect(statements).toHaveLength(PROJECT_CHAT_STATEMENTS);
    } finally {
      await meter.close();
    }
  });
});
