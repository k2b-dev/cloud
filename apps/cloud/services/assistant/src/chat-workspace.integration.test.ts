import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiConversations } from "@k2b/cloud/ai";
import * as aiServer from "@k2b/cloud/ai/server";
import { ok } from "@k2b/stdlib";
import { createPanesLayout } from "@k2b/ui";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrateChatCode } from "./chat-code/migrate";
import { testIdentity } from "./chat-code/test-identity";
import { loadAssistantChatContextSnapshot } from "./chat-context";
import type { ChatWorkspaceState, SaveChatWorkspaceInput } from "./chat-workspace";
import { loadAssistantChatWorkspace, saveAssistantChatWorkspace } from "./chat-workspace-service";

databaseSuite()("personal chat workspace persistence", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const owner = testIdentity("11111111-1111-4111-8111-111111111111");
  const other = testIdentity("22222222-2222-4222-8222-222222222222");
  const empty: ChatWorkspaceState = { tabs: [], layout: null, front: null };
  const state: ChatWorkspaceState = {
    tabs: [{ id: "tab_a", key: '{"file":"/report.md"}', title: "Report", pinned: true }],
    layout: createPanesLayout(["tab_a"]),
    front: "tab_a",
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("assistant_chat_workspaces");
    await migrateChatCode();
    await migrateChatCode();
    for (const who of [owner, other])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name)
        VALUES(${who.user.id}::uuid,${who.user.id},'local','user','Workspace test')`;
  }, 120_000);
  afterAll(async () => {
    await sql.close();
    await database?.drop();
  });
  const chat = () => aiConversations.createConversation({ asker: { storedPersonId: owner.user.id }, title: "Workspace test" });
  const save = (who: typeof owner, id: string, input: SaveChatWorkspaceInput) => saveAssistantChatWorkspace(who.authority, id, input, "en");
  const gone = { ok: false, error: { code: "NOT_FOUND", message: "Conversation not found" } };
  const caller = { cookie: "session=viewer", transport: async () => Response.json({ recordings: [] }) };

  test("load, create, update, conflict, and closing every tab", async () => {
    const conversation = await chat();
    const id = conversation.shortId;
    expect(await loadAssistantChatWorkspace(owner.authority, id)).toEqual({ state: empty, revision: 0 });
    expect(await save(owner, id, { state, revision: 0 })).toEqual(ok({ conflict: false, revision: 1 }));
    expect(await loadAssistantChatWorkspace(owner.authority, id)).toEqual({ state, revision: 1 });
    const next = { ...state, tabs: [{ ...state.tabs[0]!, title: "Renamed" }] };
    expect(await save(owner, id, { state: next, revision: 1 })).toEqual(ok({ conflict: false, revision: 2 }));
    expect(await save(owner, id, { state, revision: 1 })).toEqual(ok({ conflict: true, state: next, revision: 2 }));
    expect(await save(owner, id, { state: empty, revision: 1 })).toEqual(ok({ conflict: true, state: next, revision: 2 }));
    // Closing every tab keeps the row and its revision: an older device cannot bring the closed tabs back.
    expect(await save(owner, id, { state: empty, revision: 2 })).toEqual(ok({ conflict: false, revision: 3 }));
    expect(await loadAssistantChatWorkspace(owner.authority, id)).toEqual({ state: empty, revision: 3 });
    expect(await save(owner, id, { state, revision: 2 })).toEqual(ok({ conflict: true, state: empty, revision: 3 }));
    expect(await save(owner, id, { state, revision: 3 })).toEqual(ok({ conflict: false, revision: 4 }));
  });

  test("two devices writing the same revision cannot overwrite each other", async () => {
    const conversation = await chat();
    const id = conversation.shortId;
    expect(await save(owner, id, { state, revision: 0 })).toEqual(ok({ conflict: false, revision: 1 }));
    const attempts = ["First device", "Second device"].map((title) => ({ ...state, tabs: [{ ...state.tabs[0]!, title }] }));
    const results = await Promise.all(attempts.map((attempt) => save(owner, id, { state: attempt, revision: 1 })));
    expect(results.filter((result) => result.ok && !result.data.conflict)).toHaveLength(1);
    const current = await loadAssistantChatWorkspace(owner.authority, id);
    if (!current) throw new Error("Missing workspace after concurrent saves");
    expect(current.revision).toBe(2);
    expect(results.find((result) => result.ok && result.data.conflict)).toEqual(ok({ conflict: true, ...current }));
  });

  test("another person's chat is unreadable and unwritable, including when it has no workspace", async () => {
    const conversation = await chat();
    expect(await loadAssistantChatWorkspace(other.authority, conversation.shortId)).toBeNull();
    await save(owner, conversation.shortId, { state, revision: 0 });
    expect(await loadAssistantChatWorkspace(other.authority, conversation.shortId)).toBeNull();
    expect(await save(other, conversation.shortId, { state: empty, revision: 1 })).toMatchObject(gone);
    expect(await save(other, conversation.shortId, { state, revision: 1 })).toMatchObject(gone);
    expect(await loadAssistantChatWorkspace(owner.authority, conversation.shortId)).toEqual({ state, revision: 1 });
    expect(await loadAssistantChatWorkspace(owner.authority, "Gone01")).toBeNull();
    expect(await save(owner, "Gone01", { state, revision: 0 })).toMatchObject(gone);
  });

  test("a chat handed in by the page counts only for the request that read it", async () => {
    const conversation = await chat();
    await save(owner, conversation.shortId, { state, revision: 0 });
    const read = spyOn(aiConversations, "getConversationByShortId");
    try {
      const handed = { chat: conversation, readBy: owner.authority };
      expect(await loadAssistantChatWorkspace(owner.authority, conversation.shortId, handed)).toEqual({ state, revision: 1 });
      // The page hands the chat it has just read, so nobody reads it again.
      expect(read).not.toHaveBeenCalled();
      // Another person, and another request of the same one, ask for the chat themselves.
      expect(await loadAssistantChatWorkspace(other.authority, conversation.shortId, handed)).toBeNull();
      expect(
        await loadAssistantChatContextSnapshot(other.authority, conversation.shortId, { timeZone: "UTC", conversation: handed, caller }),
      ).toBeNull();
      expect(await loadAssistantChatWorkspace({ ...owner.authority }, conversation.shortId, handed)).toEqual({ state, revision: 1 });
      expect(read).toHaveBeenCalledTimes(3);
      // A chat under another address is not the handed one.
      expect(await loadAssistantChatWorkspace(owner.authority, "Gone01", handed)).toBeNull();
    } finally {
      read.mockRestore();
    }
  });

  test("context uses delivered resource titles without discovery or readers and excludes retired code_open results", async () => {
    const conversation = await chat();
    const ref = { type: "sketches.item", id: "one" };
    await aiConversations.indexConversationSource({
      conversationId: conversation.id,
      source: {
        kind: "result",
        key: `resource:${JSON.stringify([ref.type, ref.id])}`,
        ref,
        title: "Delivered provider title",
        icon: "ti ti-note",
      },
    });
    await aiConversations.indexConversationSource({
      conversationId: conversation.id,
      source: {
        kind: "result",
        key: "code_open:old",
        ref: { type: "assistant.app", id: "old" },
        title: "Retired Studio app",
      },
    });
    const readers = spyOn(aiServer, "readAiResourcePresentations").mockRejectedValue(new Error("No provider reads during SSR"));
    try {
      const options = {
        timeZone: "UTC",
        locale: "en",
        conversation: { chat: conversation, readBy: owner.authority },
        caller,
      };
      const snapshot = await loadAssistantChatContextSnapshot(owner.authority, conversation.shortId, options);
      expect(snapshot?.results).toHaveLength(1);
      expect(snapshot?.results[0]).toMatchObject({ kind: "resource", title: "Delivered provider title", resource: ref });
      expect(JSON.stringify(snapshot?.results)).not.toContain("Retired Studio app");
      expect(readers).not.toHaveBeenCalled();
    } finally {
      readers.mockRestore();
    }
  });

  test("the recordings come from Core in the name of the viewer; without its answer they are unknown, not none", async () => {
    const conversation = await chat();
    const recording = {
      id: "Rec001",
      name: "Recording.wav",
      mediaType: "audio/wav",
      size: 3_200,
      recordedAt: "2026-11-26T09:20:00.000Z",
    };
    const asked: (string | null)[][] = [];
    const answers = [Response.json({ recordings: [recording] }), new Response(null, { status: 403 }), new Response(null, { status: 500 })];
    const load = () =>
      loadAssistantChatContextSnapshot(owner.authority, conversation.shortId, {
        timeZone: "UTC",
        conversation: { chat: conversation, readBy: owner.authority },
        caller: {
          cookie: "session=viewer",
          transport: async (request) => {
            asked.push([new URL(request.url).pathname, request.headers.get("cookie")]);
            return answers.shift()!;
          },
        },
      });
    expect((await load())?.recordings).toEqual([recording]);
    // Whoever acts for the person, such as a program, has no recordings to show.
    expect((await load())?.recordings).toEqual([]);
    expect((await load())?.recordings).toBeNull();
    expect(asked).toEqual(Array(3).fill([`/api/ai/conversations/${conversation.shortId}/recordings`, "session=viewer"]));
  });

  test("non-user access subjects are rejected", async () => {
    const account = { ...owner.authority, accessSubject: { type: "service_account" as const, serviceAccountId: other.user.id } };
    await expect(loadAssistantChatWorkspace(account, "Chat01")).rejects.toThrow("user-backed identity");
    await expect(saveAssistantChatWorkspace(account, "Chat01", { state, revision: 0 }, "en")).rejects.toThrow("user-backed identity");
  });

  test("deleting a conversation cascades its workspace", async () => {
    const conversation = await chat();
    await save(owner, conversation.shortId, { state, revision: 0 });
    await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
    expect(await sql`SELECT 1 FROM assistant.chat_workspaces WHERE conversation_id=${conversation.id}::uuid`).toHaveLength(0);
    expect(await loadAssistantChatWorkspace(owner.authority, conversation.shortId)).toBeNull();
  });
});
