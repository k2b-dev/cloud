// What somebody has not sent yet when the update comes, after the whole conversion to agents (#7686). The requests are those of
// a page of cloud-v0.103.0 that stayed open. Here because it needs the conversion of Core and the routes of the chats.

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { migrate } from "../../apps/cloud/services/core/src/migrate/core/agent-changeover";
import { addOldChat, toOldChats } from "../../apps/cloud/services/core/test/old-chats.test-fixture";
import { prepareAgents } from "../../packages/cloud/src/ai/agents/agents.test-fixture";
import { draftOf } from "../../packages/cloud/src/ai/message-drafts.test-fixture";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "../../packages/cloud/src/ai/model-fixture";
import { aiRoutes } from "../../packages/cloud/src/ai/routes";
import * as aiSettings from "../../packages/cloud/src/ai/settings";
import { sql } from "../../packages/cloud/src/runtime/clients";
import { settleBackgroundIndexBuilds } from "../../packages/cloud/src/services/concurrent-index";
import { useRegisteredTestApp } from "../../packages/cloud/src/services/identity/application.test-fixture";
import { createTestSession } from "../../packages/cloud/src/services/session/session.test-fixture";
import { suiteFor, testInfra, useMigratedDatabase } from "../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("chats_after_update");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../scripts/fixtures/authorization-preload");

const text = (value: string) => ({ type: "text" as const, text: value });
/** Releases stored the parts of a text in both ways. */
const STORED: Record<string, (parts: unknown[]) => unknown> = {
  "a list": (parts) => parts,
  "a list as JSON in a string": (parts) => JSON.stringify(parts),
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("what was not sent yet when the update came", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  let settings: { mockRestore(): void };
  beforeAll(async () => {
    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES ('mock-update')`;
    await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-update', id FROM entry`;
    settings = spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
      aiSettingsFixture({
        profiles: [aiModelFixture({ id: "mock-update", modelId: "mock-update", providerId: "mock-update", model: "mock-update" })],
        assignments: [aiAssignmentFixture("balanced", "mock-update")],
      }),
    );
  }, 60_000);
  beforeEach(async () => {
    await sql`DELETE FROM ai.conversations`;
    await agents.cleanUp();
    await sql`DELETE FROM ai.agent_changeover`;
    await toOldChats();
  });
  afterAll(() => settings?.mockRestore());

  const convert = async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    await migrate().finally(() => log.mockRestore());
    expect(await sql`SELECT 1 FROM ai.agent_changeover`).toHaveLength(1);
  };
  /** Asks as the page of this person that shows the chat. Returns the status. */
  const pageOf = async (person: string, chat: string) => {
    const token = await createTestSession(person);
    const [{ short_id: shortId }] = await sql`SELECT short_id FROM ai.conversations WHERE id = ${chat}::uuid`;
    return async (method: string, path: string, body: unknown) => {
      const response = await aiRoutes.request(`/conversations/${shortId}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return response.status;
    };
  };
  const sentMessages = async (chat: string) =>
    (
      await sql<{ words: string }[]>`SELECT message::text AS words FROM ai.messages
        WHERE conversation_id = ${chat}::uuid AND role = 'user'`
    ).map((row) => row.words);

  for (const [form, stored] of Object.entries(STORED)) {
    test(`${form}: a page that was open during the update saves and sends with the version it knows`, async () => {
      const anna = await agents.addPerson("Anna Example");
      const chat = await addOldChat({ person: anna, draft: { content: stored([text("Quote for linen")]), revision: 7 } });
      const page = await pageOf(anna, chat);
      await convert();
      expect(await draftOf(chat, anna)).toMatchObject({ content: [text("Quote for linen")], revision: 7 });
      expect(await page("PUT", "/draft", { expectedRevision: 7, content: [text("Quote for linen and wool")] })).toBe(200);
      expect(await page("POST", "/turns", { draftRevision: 8, clientToolIds: [] })).toBe(201);
      expect(await draftOf(chat, anna)).toMatchObject({ content: [], revision: 9 });
      const sent = await sentMessages(chat);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("Quote for linen and wool");
    });

    test(`${form}: a text goes out with exactly the bytes of the file that it names`, async () => {
      const anna = await agents.addPerson("Anna Example");
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x0a]);
      const plan = { type: "file", path: "/plan.pdf", mediaType: "application/pdf", size: bytes.byteLength, version: 1 };
      const chat = await addOldChat({ person: anna, draft: { content: stored([text("Please check"), plan]), revision: 3 } });
      // An upload was a file of the chat at once. The text does not name the second one.
      for (const [path, content] of [
        [plan.path, bytes],
        ["/other.pdf", new Uint8Array([1, 2, 3])],
      ] as const)
        await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
          VALUES (${chat}::uuid, ${path}, ${content}, 'application/pdf', ${content.byteLength}, 'user', '2026-03-05T08:30:00Z')`;
      const page = await pageOf(anna, chat);
      await convert();
      expect(await page("POST", "/turns", { draftRevision: 3, clientToolIds: [] })).toBe(201);
      expect((await draftOf(chat, anna)).content).toEqual([]);
      const sent = await sentMessages(chat);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("Please check");
      expect([...sent[0]!.matchAll(/attachment path=\\"([^"\\]+)\\"/g)].map((match) => match[1])).toEqual([plan.path]);
      const files = await sql<{ path: string; bytes: Uint8Array }[]>`SELECT file.path, file.bytes FROM ai.turn_files file
        JOIN ai.turns turn ON turn.id = file.turn_id WHERE turn.conversation_id = ${chat}::uuid`;
      expect(files.map((file) => ({ path: file.path, bytes: [...file.bytes] }))).toEqual([{ path: plan.path, bytes: [...bytes] }]);
    });
  }
});
