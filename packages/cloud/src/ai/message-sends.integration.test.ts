import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { inLockOrder } from "../../../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { deletePerson } from "../services/account-lifecycle/delete-person";
import { accounts } from "../services/accounts";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { createTestSession } from "../services/session/session.test-fixture";
import * as platformSettings from "../services/settings";
import { prepareAgents } from "./agents/agents.test-fixture";
import { inBrowser } from "./agents/chat-access.test-fixture";
import type { AiFileStat } from "./files-store";
import { AiMessageDraftError } from "./message-drafts";
import { draftOf, writeDraft } from "./message-drafts.test-fixture";
import { drainQueuedMessages } from "./message-queue";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { AI_MESSAGE_QUEUE_LIMIT } from "./queue-contracts";
import { aiRoutes } from "./routes";
import * as aiSettings from "./settings";
import { aiConversations } from "./store";
import type { AiConversationDraft } from "./types";
import { tickAiWakeups } from "./wakeup-tick";
import { aiWakeups } from "./wakeups";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ai_message_sends");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../../../scripts/fixtures/authorization-preload");

const text = (value: string) => [{ type: "text" as const, text: value }];
type Chat = Awaited<ReturnType<typeof aiConversations.createConversation>>;
type Answer = {
  status: number;
  body: {
    id: string;
    code?: string;
    message: string & { id: string };
    turn: { id: string };
    content?: unknown;
    sent: Partial<Answer["body"]>;
    queued?: true;
    conversation?: { draft: AiConversationDraft };
    missingFiles?: string[];
    draft: AiConversationDraft;
    file: AiFileStat;
  };
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("a message is sent once, and no text is lost", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  const people = {} as Record<"anna" | "ben" | "leaving", { id: string; token: string }>;
  let settingsSpy: { mockRestore(): void };
  let chat: Chat;

  beforeAll(async () => {
    await platformSettings.set("security.rate_limit_per_second", 100_000);
    for (const name of ["anna", "ben"] as const) {
      const id = await agents.addPerson(`Example ${name}`);
      people[name] = { id, token: await createTestSession(id) };
    }
    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES ('mock-sends')`;
    await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-sends', id FROM entry`;
    settingsSpy = spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
      aiSettingsFixture({
        profiles: [aiModelFixture({ id: "mock-sends", modelId: "mock-sends", providerId: "mock-sends", model: "mock-sends" })],
        assignments: [aiAssignmentFixture("balanced", "mock-sends")],
      }),
    );
  }, 60_000);
  afterAll(() => settingsSpy?.mockRestore());
  beforeEach(async () => {
    if (people.anna) chat = await aiConversations.createConversation({ ownerUserId: people.anna.id });
  });

  const as =
    (person: keyof typeof people) =>
    async (method: string, path: string, body?: unknown, target = chat): Promise<Answer> => {
      const response = await aiRoutes.request(`/conversations/${target.shortId}${path}`, {
        method,
        headers: { Authorization: `Bearer ${people[person].token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
  const anna = as("anna");
  const send = (body: object, person = anna) => person("POST", "/turns", { key: crypto.randomUUID(), ...body });
  const save = (value: string, expectedRevision: number) => anna("PUT", "/draft", { expectedRevision, content: text(value) });
  const stored = () => draftOf(chat.id, people.anna.id);
  /** What people sent, in the timeline or still in the queue. */
  const sentTexts = async (target = chat) => {
    const rows = await sql<{ words: string }[]>`
      SELECT message::text AS words FROM ai.messages WHERE conversation_id = ${target.id}::uuid AND role = 'user'
      UNION ALL SELECT content::text FROM ai.queued_messages WHERE conversation_id = ${target.id}::uuid AND status IN ('pending', 'failed')`;
    return rows.map((row) => row.words);
  };
  const times = async (words: string) => (await sentTexts()).filter((sent) => sent.includes(words)).length;
  const finishTurn = () =>
    sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${chat.id}::uuid AND completed_at IS NULL`;
  /** A turn runs, so the next message waits. */
  const busy = async () => {
    expect((await send({ content: text("First question") })).status).toBe(201);
  };

  /** The message of an answer, without the time at which it left the model's text. Everything else stays the same. */
  const sentMessage = (answer: Answer): object => Object.assign({}, answer.body.message, { compactedAt: null });

  // ---- the key
  test("the same key gives the first answer: at once, after the turn, and after the message left the model's text", async () => {
    await save("Quote for linen", 0);
    const body = { key: crypto.randomUUID(), draftRevision: 1 };
    const first = await send(body);
    expect(first.status).toBe(201);
    expect(await stored()).toMatchObject({ content: [], revision: 2 });
    const again = async () => {
      const answer = await send(body);
      expect(answer.status).toBe(200);
      expect(answer.body.turn.id).toBe(first.body.turn.id);
      expect(sentMessage(answer)).toEqual(sentMessage(first));
      const asked = await anna("GET", `/sends/${body.key}`);
      expect(asked.body.sent.turn?.id).toBe(first.body.turn.id);
    };
    await again();
    await finishTurn();
    await again();
    await sql`UPDATE ai.messages SET compacted_at = now() WHERE conversation_id = ${chat.id}::uuid`;
    await again();
    // The person has written something new since, and the second attempt leaves it alone.
    await save("Next thought", 2);
    await again();
    expect(await stored()).toMatchObject({ content: text("Next thought"), revision: 3 });
    expect(await times("Quote for linen")).toBe(1);
  });
  test("a second attempt finds a message that waits in the queue, that started, and that was taken back", async () => {
    await busy();
    const body = { key: crypto.randomUUID(), content: text("And the price?"), queue: true };
    const first = await send(body);
    expect(first.body).toMatchObject({ queued: true });
    expect(await send(body)).toMatchObject({ body: first.body });
    expect((await anna("GET", `/sends/${body.key}`)).body.sent).toEqual(first.body);
    await finishTurn();
    await drainQueuedMessages(async () => {}, chat.id);
    expect(await send(body)).toMatchObject({ body: first.body });
    expect(await times("And the price?")).toBe(1);

    const second = { key: crypto.randomUUID(), content: text("Never mind"), queue: true };
    const waiting = await send(second);
    expect((await anna("POST", `/queue/${waiting.body.id}/take-back`)).status).toBe(200);
    expect(await send(second)).toMatchObject({ body: waiting.body });
    expect(await times("Never mind")).toBe(0);
  });
  test("a message whose turn is gone by now still counts as arrived", async () => {
    const body = { key: crypto.randomUUID(), content: text("Edited later") };
    expect((await anna("GET", `/sends/${body.key}`)).body.sent).toBeNull();
    expect((await send(body)).status).toBe(201);
    await sql`DELETE FROM ai.turns WHERE conversation_id = ${chat.id}::uuid`;
    expect((await anna("GET", `/sends/${body.key}`)).body.sent).toEqual({ turn: null, message: null } as never);
  });
  test("two attempts at the same moment make one message, from the input and with content", async () => {
    await save("Quote for linen", 0);
    for (const [words, message] of [
      ["Quote for linen", { draftRevision: 1 }],
      ["And the price?", { content: text("And the price?"), queue: true }],
    ] as const) {
      const body = { key: crypto.randomUUID(), ...message };
      const answers = await Promise.all([send(body), send(body), send(body)]);
      expect(answers.every((answer) => answer.status < 300)).toBe(true);
      expect(new Set(answers.map((answer) => answer.body.turn?.id ?? answer.body.id)).size).toBe(1);
      expect(await times(words)).toBe(1);
    }
  });
  test("a second attempt needs no free place in the queue, and a full queue leaves the draft as it is", async () => {
    await busy();
    const keys: string[] = [];
    for (let index = 0; index < AI_MESSAGE_QUEUE_LIMIT; index++) {
      const key = crypto.randomUUID();
      expect((await send({ key, content: text(`Number ${index}`), queue: true })).status).toBe(200);
      keys.push(key);
    }
    expect((await send({ key: keys[0], content: text("Number 0"), queue: true })).status).toBe(200);
    await save("One too many", 0);
    const before = await stored();
    const refused = await send({ draftRevision: 1, queue: true });
    expect(refused.status).toBe(409);
    // A turn cannot start beside the queue either.
    expect((await send({ draftRevision: 1 })).status).toBe(409);
    expect(await stored()).toEqual(before);
    expect(await times("One too many")).toBe(0);
  });
  test("a key that stood for another message sends nothing", async () => {
    const key = crypto.randomUUID();
    expect((await send({ key, content: text("First question") })).status).toBe(201);
    for (const other of [{ content: text("Other words") }, { content: text("Other words"), queue: true }, { draftRevision: 1 }])
      expect(await send({ key, ...other })).toMatchObject({ status: 409, body: { code: "send_key_reused" } });
    expect(await times("Other words")).toBe(0);
  });
  test("the key of somebody else says nothing and does not stand in the way", async () => {
    const key = crypto.randomUUID();
    await send({ key, content: text("First question") });
    const ben = as("ben");
    expect((await ben("GET", `/sends/${key}`)).status).toBe(404);
    expect((await ben("POST", "/turns", { key, content: text("First question") })).status).toBe(404);
    // In a chat of their own the same key is a new one.
    const own = await aiConversations.createConversation({ ownerUserId: people.ben.id });
    expect((await ben("GET", `/sends/${key}`, undefined, own)).body.sent).toBeNull();
    expect((await ben("POST", "/turns", { key, content: text("First question") }, own)).status).toBe(201);
  });

  // ---- the version
  test("a send from the input takes exactly the version that the person has seen", async () => {
    await save("On the phone", 0);
    await save("On the computer", 1);
    expect(await send({ draftRevision: 1 })).toMatchObject({ status: 409, body: { code: "draft_conflict" } });
    expect(await send({ draftRevision: 1, queue: true })).toMatchObject({ status: 409, body: { code: "draft_conflict" } });
    expect(await stored()).toMatchObject({ content: text("On the computer"), revision: 2 });
    expect(await sentTexts()).toEqual([]);
  });
  test("a refused send leaves the draft word for word", async () => {
    await save("Quote for linen", 0);
    const before = await stored();
    for (const bad of [
      { draftRevision: 1, model: { id: "not-installed" } },
      { draftRevision: 1, currentView: { type: "unknown", id: "x" } },
      { draftRevision: 1, content: text("Both") },
      {},
    ])
      expect((await send(bad)).status).toBeGreaterThanOrEqual(400);
    expect(await stored()).toEqual(before);
    expect(await sentTexts()).toEqual([]);
  });
  test("the same text on both sides is no conflict, and another one is", async () => {
    await save("Same words", 0);
    expect(await save("Same words", 0)).toMatchObject({ status: 200, body: { revision: 1 } });
    expect(await save("Other words", 0)).toMatchObject({ status: 409, body: { code: "draft_conflict" } });
    expect(await stored()).toMatchObject({ content: text("Same words"), revision: 1 });
  });

  // ---- a page that is open since before the update
  /** The requests of the page of 0.102.0: it reads the draft at the chat, saves with that version, and sends without a key. */
  const formerPage = {
    /** The page takes the chat from this answer, and again from each state on the live connection. */
    read: async () => {
      const { draft } = (await anna("GET", "")).body.conversation!;
      const live = await aiRoutes.request(`/conversations/${chat.shortId}/stream`, {
        headers: { Authorization: `Bearer ${people.anna.token}` },
      });
      const reader = live.body!.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      const state = JSON.parse(new TextDecoder().decode(value).split("data: ")[1]!);
      expect(state).toMatchObject({ type: "state", conversation: { id: chat.shortId, draft } });
      return draft;
    },
    save: async (words: string) => {
      const { revision } = await formerPage.read();
      return anna("PUT", "/draft", { expectedRevision: revision, content: text(words) });
    },
    send: (draftRevision: number, queueId?: string) => anna("POST", "/turns", { draftRevision, queueId, clientToolIds: [] }),
  };
  for (const [state, prepare] of [
    ["never had a text", async () => {}],
    ["holds a text", async () => void (await save("Stored on the computer", 0))],
    [
      "has an empty draft with a version",
      async () => {
        await save("Sent long ago", 0);
        await save("", 1);
      },
    ],
  ] as const)
    test(`a page from before the update goes on in a chat that ${state}`, async () => {
      await prepare();
      const { content, revision, updatedAt } = await stored();
      expect(await formerPage.read()).toEqual({ content, revision, updatedAt });
      const saved = await formerPage.save("Written on the old page");
      expect(saved).toMatchObject({ status: 200, body: { content: text("Written on the old page"), revision: revision + 1 } });
      // The answer is lost: the page asks for its version, finds that address gone, and sends the same once more.
      const first = await formerPage.send(revision + 1);
      expect(first.status).toBe(201);
      const headers = { Authorization: `Bearer ${people.anna.token}` };
      expect((await aiRoutes.request(`/conversations/${chat.shortId}/submission/${revision + 1}`, { headers })).status).toBe(404);
      const again = await formerPage.send(revision + 1);
      expect([again.status, again.body.turn.id]).toEqual([200, first.body.turn.id]);
      expect(await times("Written on the old page")).toBe(1);
      // It takes the message for sent when it reads a newer version than the one it sent.
      expect(await formerPage.read()).toMatchObject({ content: [], revision: revision + 2 });

      await formerPage.save("For the queue");
      const queueId = crypto.randomUUID();
      for (let attempt = 0; attempt < 2; attempt++) expect((await formerPage.send(revision + 3, queueId)).body.queued).toBe(true);
      expect(await times("For the queue")).toBe(1);
      expect(await formerPage.read()).toMatchObject({ content: [], revision: revision + 4 });
    });
  test("a page from before the update never sends a text that it did not show", async () => {
    await save("On the old page", 0);
    await save("On the new phone", 1);
    expect(await formerPage.send(1)).toMatchObject({ status: 409, body: { code: "draft_conflict" } });
    expect(await stored()).toMatchObject({ content: text("On the new phone"), revision: 2 });
    expect(await sentTexts()).toEqual([]);
  });

  // ---- others in the same chat
  test("a wake-up starts and a program sends while the person writes: the text and its version stay the same", async () => {
    await save("Half a sentence", 0);
    const before = await stored();
    const user = await accounts.users.get({ id: people.anna.id });
    const now = new Date();
    const due = new Date(+now + 60_000);
    await aiWakeups.create(
      chat.shortId,
      { at: due.toISOString(), note: "Check the delivery", timezone: "Europe/Berlin" },
      { actor: { kind: "user", user: user! }, accessSubject: { type: "user", userId: people.anna.id } },
      "en",
      now,
    );
    await tickAiWakeups(async () => {}, { now: due });
    await drainQueuedMessages(
      async () => {},
      chat.id,
      async (submission) => submission,
    );
    expect(await stored()).toEqual(before);
    // The way of `cld`: it brings its content, and joins the queue while the wake-up runs.
    const busyAnswer = await send({ content: text("From the terminal") });
    expect(busyAnswer.status).toBe(409);
    expect((await send({ content: text("From the terminal"), queue: true })).body).toMatchObject({ queued: true });
    expect(await stored()).toEqual(before);
    expect(await times("From the terminal")).toBe(1);
  });

  // ---- taking a message back
  test("a message that is taken back stands behind the newer text, and leaves the queue in the same step", async () => {
    await busy();
    const waiting = await send({ content: text("And the price?"), queue: true });
    await save("Something newer", 0);
    const back = await anna("POST", `/queue/${waiting.body.id}/take-back`);
    expect(back).toMatchObject({ status: 200, body: { missingFiles: [], content: text("And the price?"), draft: { revision: 2 } } });
    expect(await stored()).toMatchObject({ content: [...text("Something newer"), ...text("\n\n"), ...text("And the price?")] });
    expect(await times("And the price?")).toBe(0);
    // A second time there is nothing to take back, and the text does not appear twice.
    expect((await anna("POST", `/queue/${waiting.body.id}/take-back`)).status).toBe(404);
    expect(await stored()).toMatchObject({ revision: 2 });
  });
  test("of two files with the same name only the deleted one stays out, and its folder tells which one it was", async () => {
    const add = async (directory: string, name: string) => {
      const form = new FormData();
      form.set("file", new File(["Example"], name, { type: "text/plain" }));
      form.set("directory", directory);
      const uploaded = await aiRoutes.request(`/conversations/${chat.shortId}/files`, {
        method: "POST",
        headers: { Authorization: `Bearer ${people.anna.token}` },
        body: form,
      });
      const { file } = (await uploaded.json()) as { file: { path: string; mediaType: string; size: number; version: number } };
      return { type: "file" as const, path: file.path, mediaType: file.mediaType, size: file.size, version: file.version };
    };
    await busy();
    const [gone, kept, single] = [await add("/a", "note.txt"), await add("/b", "note.txt"), await add("/", "plan.txt")];
    expect([gone.path, kept.path, single.path]).toEqual(["/a/note.txt", "/b/note.txt", "/plan.txt"]);
    const waiting = await send({ content: [...text("Compare"), gone, kept, single], queue: true });
    expect(waiting.status).toBe(200);
    await sql`DELETE FROM ai.files WHERE conversation_id = ${chat.id}::uuid AND path IN (${gone.path}, ${single.path})`;
    const back = await anna("POST", `/queue/${waiting.body.id}/take-back`);
    expect(back.body).toMatchObject({ content: [...text("Compare"), kept], missingFiles: ["/a/note.txt", "plan.txt"] });
    expect((await stored()).content).toEqual([...text("Compare"), kept]);
  });
  // A new file at the path of a deleted one starts at the first version again, so only its content tells the two apart.
  test("a file that was deleted and written again with the same size stays out, and the next message does not carry it", async () => {
    const write = async (path: string, content: string) => {
      const written = await anna("PUT", "/files/content", { path, content });
      expect(written.status).toBe(200);
      const { mediaType, size, version } = written.body.file;
      return { type: "file" as const, path, mediaType, size, version };
    };
    await busy();
    const [receipt, plan] = [await write("/receipt.txt", "before"), await write("/plan.txt", "stays!")];
    const waiting = await send({ content: [...text("Check it"), receipt, plan], queue: true });
    expect(waiting.status).toBe(200);
    for (const path of [receipt.path, plan.path]) expect((await anna("DELETE", `/files?path=${path}`)).status).toBe(200);
    // Both are back under the same path, version, size and type, and only one of them is the file that was sent.
    expect([await write("/receipt.txt", "after!"), await write("/plan.txt", "stays!")]).toEqual([receipt, plan]);

    const back = await anna("POST", `/queue/${waiting.body.id}/take-back`);
    expect(back).toMatchObject({ status: 200, body: { content: [...text("Check it"), plan], missingFiles: ["receipt.txt"] } });
    expect((await stored()).content).toEqual([...text("Check it"), plan]);
    await finishTurn();
    const sent = await send({ draftRevision: back.body.draft.revision });
    expect(sent.status).toBe(201);
    const files = await sql<{ path: string; words: string }[]>`SELECT path, convert_from(bytes, 'UTF8') AS words FROM ai.turn_files
      WHERE turn_id = (SELECT id FROM ai.turns WHERE conversation_id = ${chat.id}::uuid ORDER BY created_at DESC LIMIT 1)`;
    expect([...files]).toEqual([{ path: "/plan.txt", words: "stays!" }]);
  });
  test("a page from before that asks to edit a waiting message deletes nothing: the message, its file and its place stay", async () => {
    const written = await anna("PUT", "/files/content", { path: "/receipt.txt", content: "before" });
    const { path, mediaType, size, version } = written.body.file;
    await busy();
    const first = await send({ content: [...text("Check it"), { type: "file", path, mediaType, size, version }], queue: true });
    const second = await send({ content: text("And the price?"), queue: true });
    expect([first.status, second.status]).toEqual([200, 200]);
    await save("Something newer", 0);
    const everything = async () => ({
      messages: [...(await sql`SELECT * FROM ai.queued_messages WHERE conversation_id = ${chat.id}::uuid ORDER BY id`)],
      files: [
        ...(await sql`SELECT file.* FROM ai.queued_message_files file JOIN ai.queued_messages message ON message.id = file.message_id
          WHERE message.conversation_id = ${chat.id}::uuid`),
      ],
      listed: (await anna("GET", "/queue")).body,
      draft: await stored(),
    });
    const before = await everything();
    expect(before.messages).toHaveLength(2);
    expect(before.files).toMatchObject([{ message_id: first.body.id, path: "/receipt.txt", size: "6" }]);
    for (const query of ["for=edit&draftRevision=1", "for=edit"])
      expect(await anna("DELETE", `/queue/${first.body.id}?${query}`)).toMatchObject({ status: 409, body: { code: "client_outdated" } });
    expect(await everything()).toEqual(before);
    // To remove the message is another request, and it still does that.
    expect((await anna("DELETE", `/queue/${first.body.id}`)).status).toBe(200);
    expect(await times("Check it")).toBe(0);
  });
  test("a message that would not fit behind the newer text stays in the queue", async () => {
    await busy();
    const long = "word ".repeat(2_500).trim();
    const waiting = await send({ content: text(long), queue: true });
    expect(waiting.status).toBe(200);
    await save(long, 0);
    const before = await stored();
    expect((await anna("POST", `/queue/${waiting.body.id}/take-back`)).status).toBe(400);
    expect(await stored()).toEqual(before);
    expect((await sql`SELECT status FROM ai.queued_messages WHERE id = ${waiting.body.id}::uuid`)[0].status).toBe("pending");
  });
  test("nobody takes back the message of somebody else or of a program", async () => {
    await busy();
    const waiting = await send({ content: text("And the price?"), queue: true });
    expect(await as("ben")("POST", `/queue/${waiting.body.id}/take-back`)).toMatchObject({
      status: 404,
      body: { code: "draft_not_found" },
    });
    await sql`UPDATE ai.queued_messages SET author_user_id = ${people.ben.id}::uuid WHERE id = ${waiting.body.id}::uuid`;
    expect(await anna("POST", `/queue/${waiting.body.id}/take-back`)).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
    expect((await sql`SELECT status FROM ai.queued_messages WHERE id = ${waiting.body.id}::uuid`)[0].status).toBe("pending");
  });

  // ---- two things at the same moment, in both orders
  const chatLock = (holder: Awaited<ReturnType<typeof sql.reserve>>) =>
    holder`SELECT id FROM ai.conversations WHERE id = ${chat.id}::uuid FOR UPDATE`;
  /** Every text of `words` stands in the draft or is sent, and none in both places. */
  const accountedFor = async (...words: string[]) => {
    const draft = JSON.stringify((await stored()).content);
    const places = await Promise.all(words.map(async (word) => (draft.includes(word) ? 1 : 0) + (await times(word))));
    expect(places).toEqual(words.map(() => 1));
  };

  test("two first saves at the same moment: one is stored, the other hears of it", async () => {
    const answers = await inLockOrder(chatLock, [() => save("From the phone", 0), () => save("From the computer", 0)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const kept = answers.find((answer) => answer.status === 200)!;
    expect(await stored()).toMatchObject({ content: kept.body.content, revision: 1 });
  });
  test("two saves of the same version at the same moment: one is stored, the other hears of it", async () => {
    await save("Start", 0);
    for (const [index, order] of [
      ["From the phone", "From the computer"],
      ["From the tablet", "From the panel"],
    ].entries()) {
      const { revision } = await stored();
      expect(revision).toBe(index + 1);
      const answers = await inLockOrder(
        chatLock,
        order.map((words) => () => save(words, revision)),
      );
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      expect(await stored()).toMatchObject({
        content: answers.find((answer) => answer.status === 200)!.body.content,
        revision: revision + 1,
      });
    }
  });
  for (const first of ["save", "send"] as const)
    test(`a ${first} is first, while the other one waits: no text is lost and none is sent that nobody saw`, async () => {
      await save("Seen text", 0);
      const actions = { save: () => save("Newer text", 1), send: () => send({ draftRevision: 1 }) };
      const second = first === "save" ? "send" : "save";
      const [won, lost] = await inLockOrder(chatLock, [actions[first], actions[second]]);
      expect(won!.status).toBeLessThan(300);
      expect(lost).toMatchObject({ status: 409, body: { code: "draft_conflict" } });
      if (first === "save") {
        expect(await stored()).toMatchObject({ content: text("Newer text"), revision: 2 });
        expect(await sentTexts()).toEqual([]);
      } else {
        expect(await stored()).toMatchObject({ content: [], revision: 2 });
        await accountedFor("Seen text");
      }
    });
  for (const first of ["send", "take back"] as const)
    test(`a ${first} is first, while the other one waits: every text is in one place`, async () => {
      await busy();
      const waiting = await send({ content: text("Waiting words"), queue: true });
      await save("Field words", 0);
      const actions = {
        send: () => send({ draftRevision: 1, queue: true }),
        "take back": () => anna("POST", `/queue/${waiting.body.id}/take-back`),
      };
      const second = first === "send" ? "take back" : "send";
      const [won, lost] = await inLockOrder(chatLock, [actions[first], actions[second]]);
      expect(won!.status).toBe(200);
      // A text that came back is a new version, which the person has not seen when the send began.
      expect(lost!.status).toBe(first === "send" ? 200 : 409);
      await accountedFor("Field words", "Waiting words");
    });
  for (const place of ["their own chat", "a chat of a shared agent"] as const)
    for (const action of ["save", "send"] as const)
      for (const first of [action, "removal"] as const)
        test(`a person is removed while they ${action} a draft in ${place}, the ${first} first: neither blocks the other`, async () => {
          const id = await agents.addPerson("Example leaving");
          people.leaving = { id, token: await createTestSession(id) };
          if (place === "their own chat") chat = await aiConversations.createConversation({ ownerUserId: id });
          else {
            const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: id }, level: "read" }] });
            await sql`UPDATE ai.conversations SET agent_id = ${team.id}::uuid, private_to = NULL WHERE id = ${chat.id}::uuid`;
          }
          const leaving = as("leaving");
          expect((await leaving("PUT", "/draft", { expectedRevision: 0, content: text("Seen text") })).status).toBe(200);
          const actions = {
            save: async () => (await leaving("PUT", "/draft", { expectedRevision: 1, content: text("Newer text") })).status,
            // The route opens a chat only for its owner so far, so a message in the chat of a shared agent goes to the store.
            send: async () =>
              place === "their own chat"
                ? (await send({ draftRevision: 1 }, leaving)).status
                : aiConversations
                    .submitChatTurn({
                      conversationId: chat.id,
                      modelId: "mock-sends",
                      runConfig: { kind: "chat", input: "Seen text", toolSource: { kind: "none" }, writerOrigin: { kind: "person", id } },
                      userMessage: { role: "user", content: text("Seen text") },
                      sendKey: { key: crypto.randomUUID(), senderId: id, inputHash: "seen" },
                      draft: { authority: await inBrowser(id), revision: 1 },
                    })
                    .then(
                      () => 201,
                      (error) => {
                        if (error instanceof AiMessageDraftError && error.reason === "not_found") return 404;
                        throw error;
                      },
                    ),
            removal: () =>
              sql.begin(async (tx) => {
                await tx`SELECT 1 FROM auth.users WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
                await deletePerson(tx, id);
                return 0;
              }),
          };
          const [won, second] = await inLockOrder(
            // In a chat that stays, the two only meet at the draft.
            place === "their own chat"
              ? chatLock
              : (holder) => holder`SELECT 1 FROM ai.message_drafts WHERE conversation_id = ${chat.id}::uuid FOR UPDATE`,
            [actions[first], actions[first === action ? "removal" : action]],
          );
          expect(first === action ? won : second).toBe(first !== action ? 404 : action === "save" ? 200 : 201);
          expect(await sql`SELECT 1 FROM auth.users WHERE id = ${id}::uuid`).toHaveLength(0);
          expect(await sql`SELECT 1 FROM ai.message_drafts WHERE user_id = ${id}::uuid`).toHaveLength(0);
        });
  test("the queue starts a message at the moment when the person takes it back: it is in one place", async () => {
    for (const first of ["start", "take back"] as const) {
      chat = await aiConversations.createConversation({ ownerUserId: people.anna.id });
      await busy();
      const waiting = await send({ content: text("Waiting words"), queue: true });
      await finishTurn();
      const actions = {
        start: async () => (await drainQueuedMessages(async () => {}, chat.id), 0),
        "take back": async () => (await anna("POST", `/queue/${waiting.body.id}/take-back`)).status,
      };
      const second = first === "start" ? "take back" : "start";
      await inLockOrder(chatLock, [actions[first], actions[second]]);
      await accountedFor("Waiting words");
    }
  });

  // ---- what an older Core still writes during an update
  test("the triggers stand in the database exactly as the migration writes them", async () => {
    // `replaceTrigger` compares the texts: a difference would replace the trigger, with its lock, at every start.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./message-drafts-migrate.ts", import.meta.url), "utf8").replace(/" \+\n\s*"/g, "");
    const triggers = await sql<{ definition: string }[]>`SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgname IN ('ai_live_message_drafts_changed', 'ai_former_chat_draft_written', 'ai_former_chat_draft_created')`;
    expect(triggers).toHaveLength(3);
    for (const { definition } of triggers) expect(source).toContain(definition);
  });
  /** As the last release saves, and takes the text out when it sends it. */
  const olderCoreWrites = (value: string | null) =>
    sql`UPDATE ai.conversations SET draft_content = ${JSON.stringify(value === null ? [] : text(value))}::text::jsonb,
      draft_revision = draft_revision + 1, draft_updated_at = now() WHERE id = ${chat.id}::uuid`;
  test("a text that an older Core stores during the update arrives and never replaces a newer one", async () => {
    await olderCoreWrites("Old page, first words");
    expect(await stored()).toMatchObject({ content: text("Old page, first words"), revision: 1 });
    await olderCoreWrites("Old page, more words");
    expect(await stored()).toMatchObject({ content: text("Old page, more words"), revision: 2 });
    // The new page goes on from it, and the old page saves once more.
    await writeDraft(chat.id, people.anna.id, "New page");
    await olderCoreWrites("Old page, last words");
    const { content, revision } = await stored();
    expect(content).toEqual([...text("New page"), ...text("\n\n"), ...text("Old page, last words")]);
    expect(revision).toBeGreaterThan(3);
    // The older Core sends its text: only that leaves the draft.
    await olderCoreWrites(null);
    expect(await stored()).toMatchObject({ content: text("New page") });
  });
  test("a chat that an older Core creates with a text brings it along; one without a person does not fail", async () => {
    const [created] = await sql<{ id: string }[]>`
      INSERT INTO ai.conversations (short_id, title, created_by_user_id, draft_content, draft_revision, draft_updated_at)
      VALUES ('Old001', 'Example', ${people.anna.id}::uuid, '[{"type":"text","text":"Launch text"}]', 1, now()) RETURNING id`;
    expect(await draftOf(created!.id, people.anna.id)).toMatchObject({ content: text("Launch text"), revision: 1 });
    const [nobody] = await sql<{ id: string }[]>`
      INSERT INTO ai.conversations (short_id, title, draft_content, draft_revision) VALUES ('Old002', 'Example', '[]', 1) RETURNING id`;
    expect(await sql`SELECT 1 FROM ai.message_drafts WHERE conversation_id = ${nobody!.id}::uuid`).toHaveLength(0);
  });
});
