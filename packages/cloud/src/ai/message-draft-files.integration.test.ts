import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { inLockOrder } from "../../../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { bindPlatformClients, createSql, redis, sql } from "../runtime/clients";
import { deletePerson } from "../services/account-lifecycle/delete-person";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { createTestSession } from "../services/session/session.test-fixture";
import * as platformSettings from "../services/settings";
import { publicCloudOrigin } from "../shared/app-url";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat } from "./agents/chat-access.test-fixture";
import { launchAssistant } from "./browser";
import { aiConversationStoredBytes } from "./conversation-storage";
import { type AiFileStat, aiFileStore, createAiConversationArtifact, writeAiConversationFile } from "./files-store";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT, AI_FILES_MAX_FILE_BYTES_DEFAULT } from "./limits";
import { AI_DRAFT_FILE_RETENTION_DAYS, pruneDraftFiles } from "./message-draft-files";
import * as drafts from "./message-drafts";
import { attach, draftOf, fileForm, writeDraft } from "./message-drafts.test-fixture";
import { drainQueuedMessages } from "./message-queue";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { AI_SEPARATE_DRAFT_HEADERS } from "./protocol";
import { AI_MESSAGE_QUEUE_LIMIT } from "./queue-contracts";
import { aiRoutes } from "./routes";
import * as runtime from "./runtime";
import * as aiSettings from "./settings";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";
import type { AiConversation, AiDraftContentPart } from "./types";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ai_message_draft_files");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../../../scripts/fixtures/authorization-preload");

const words = (text: string): AiDraftContentPart => ({ type: "text", text });

suiteFor(
  "database",
  "valkey",
  "nats",
)("the files of a draft", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  const spies: { mockRestore(): void }[] = [];
  const sessions = new Map<string, string>();
  let origin: string;
  let anna: string;
  let ben: string;

  beforeAll(async () => {
    origin = publicCloudOrigin(await platformSettings.get<string>("app.url"));
    await platformSettings.set("security.rate_limit_per_second", 100_000);
    [anna, ben] = [await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
    for (const person of [anna, ben]) sessions.set(person, await createTestSession(person));
    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES ('mock-files')`;
    await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-files', id FROM entry`;
    const model = { modelId: "mock-files", providerId: "mock-files", model: "mock-files" };
    spies.push(
      // A waiting message starts when a test says so, and not behind its back.
      spyOn(runtime, "wakeAiMessageQueue").mockImplementation(() => {}),
      spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
        aiSettingsFixture({
          profiles: [
            aiModelFixture({ id: "mock-files", ...model }),
            aiModelFixture({ id: "mock-closed", ...model, modelId: "mock-closed" }),
          ],
          assignments: [aiAssignmentFixture("balanced", "mock-files")],
        }),
      ),
    );
  }, 120_000);
  afterAll(() => {
    for (const spy of spies) spy.mockRestore();
  });

  const newChat = async (userId = anna): Promise<AiConversation> =>
    (await aiConversations.getConversationUnchecked({ conversationId: await addChat({ userId }) }))!;
  const ask = async (method: string, path: string, body?: unknown, person = anna, more: Record<string, string> = {}) => {
    const response = await aiRoutes.request(`/conversations${path}`, {
      method,
      headers: {
        ...more,
        ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
        "x-forwarded-for": uniqueCallerAddress(),
        origin,
        cookie: `session_token=${sessions.get(person)}`,
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
  };
  const send = async (chat: AiConversation, more: Record<string, unknown> = {}) => {
    const content = "content" in more ? {} : { draftRevision: (await draftOf(chat.id, anna)).revision };
    return ask("POST", `/${chat.shortId}/turns`, { key: crypto.randomUUID(), ...content, ...more });
  };
  const endTurn = (chat: AiConversation) =>
    sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${chat.id}::uuid`;
  /** Lets the next waiting message start. */
  const next = async (chat: AiConversation) => {
    await endTurn(chat);
    const started: string[] = [];
    await drainQueuedMessages(async ({ turnId }) => started.push(turnId), chat.id);
    return started[0] ?? null;
  };
  const content = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  /** Everything a turn has: the bytes that the agent reads by path, and each place that names a path. */
  const turnOf = async (chat: AiConversation, turnId: string) => {
    const files = await sql<
      { path: string; bytes: Uint8Array }[]
    >`SELECT path, bytes FROM ai.turn_files WHERE turn_id = ${turnId}::uuid ORDER BY path`;
    const config = await aiConversations.getTurnRunConfig({ conversationId: chat.id, turnId });
    if (config?.kind !== "chat") throw new Error("No chat turn");
    const messages = await aiConversations.listMessages({ conversationId: chat.id });
    const message = messages.find((entry) => entry.loopId === turnId && entry.message.role === "user")!;
    const named = (value: unknown) => [...JSON.stringify(value).matchAll(/attachment path=\\"([^"\\]+)\\"/g)].map((match) => match[1]!);
    return {
      files: Object.fromEntries(files.map((file) => [file.path, content(file.bytes)])),
      message: named(message.message),
      input: named(config.input),
      attached: (config.files?.attached ?? []).map((file) => file.path),
      available: (config.files?.available ?? []).map((file) => file.path),
      total: config.files?.total,
    };
  };
  const chatFiles = async (chat: AiConversation) => {
    const listed = await aiFileStore.list({ conversationId: chat.id });
    const read = listed.map(async ({ path }) => [path, content((await aiFileStore.read({ conversationId: chat.id, path }))!.bytes)]);
    return Object.fromEntries((await Promise.all(read)).sort());
  };
  const draftFiles = async (chat: AiConversation, person = anna) =>
    (await ask("GET", `/${chat.shortId}/draft/files`, undefined, person)).json().files.map((file: { name: string }) => file.name);
  const inChat = (chat: AiConversation, path: string, text: string) =>
    aiFileStore.createAssistantFile({ conversationId: chat.id, path, bytes: new TextEncoder().encode(text), mediaType: "application/pdf" });
  /** A file of the chat as a draft names it. */
  const partOf = ({ path, mediaType, size, version }: AiFileStat): AiDraftContentPart => ({ type: "file", path, mediaType, size, version });
  const pdf = (chat: AiConversation, text: string, name = "invoice.pdf") => attach(chat.id, anna, name, text, "application/pdf");
  /** A file that only counts: the limit reads the size and never the bytes. */
  const fill = (chat: AiConversation, size: number) =>
    sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin) VALUES (${chat.id}::uuid, '/large.bin', '', 'application/octet-stream', ${size}, 'user')`;

  test("three files with one name: the agent reads the bytes that the person chose, whatever takes the name first", async () => {
    const chat = await newChat();
    await inChat(chat, "/invoice.pdf", "from the chat");
    await writeDraft(chat.id, anna, [words("First"), await pdf(chat, "first")]);
    const first = await send(chat);
    expect(first.status, first.text).toBe(201);
    // Two more wait with a file of the same name each. The agent works meanwhile, and writes the next free name.
    for (const text of ["second", "third"]) {
      await writeDraft(chat.id, anna, [words(text), await pdf(chat, text)]);
      expect((await send(chat, { queue: true })).json()).toMatchObject({ queued: true });
    }
    expect(await chatFiles(chat)).toEqual({ "/invoice.pdf": "from the chat", "/invoice-2.pdf": "first" });
    await inChat(chat, "/invoice-3.pdf", "from the agent");
    await writeDraft(chat.id, anna, [words("Fourth"), await pdf(chat, "still in the draft")]);

    const [turn] = await sql<{ id: string }[]>`SELECT id FROM ai.turns WHERE conversation_id = ${chat.id}::uuid`;
    for (const [turnId, path, text] of [
      [turn!.id, "/invoice-2.pdf", "first"],
      [await next(chat), "/invoice-4.pdf", "second"],
      [await next(chat), "/invoice-5.pdf", "third"],
    ] as const) {
      const seen = await turnOf(chat, turnId!);
      expect(seen).toMatchObject({ files: { [path]: text }, message: [path], input: [path], attached: [path] });
      expect(seen.available).toContain(path);
      expect(seen.total).toBe(seen.available.length);
    }
    expect(await chatFiles(chat)).toEqual({
      "/invoice.pdf": "from the chat",
      "/invoice-2.pdf": "first",
      "/invoice-3.pdf": "from the agent",
      "/invoice-4.pdf": "second",
      "/invoice-5.pdf": "third",
    });
    expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
  });

  test("two files with one name in one message, beside a file of the chat with that name", async () => {
    const chat = await newChat();
    const file = partOf(await inChat(chat, "/invoice.pdf", "from the chat"));
    await writeDraft(chat.id, anna, [await pdf(chat, "one"), file, await pdf(chat, "two")]);
    await sql`INSERT INTO ai.turns (short_id, conversation_id, model_profile_id, status, run_config)
      VALUES (${createAiShortId()}, ${chat.id}::uuid, 'mock-files', 'running', '{"kind":"chat"}'::jsonb)`;
    const queued = await send(chat, { queue: true });
    expect(queued.status, queued.text).toBe(200);
    const paths = ["/invoice-2.pdf", "/invoice.pdf", "/invoice-3.pdf"];
    expect(await turnOf(chat, (await next(chat))!)).toMatchObject({
      files: { "/invoice.pdf": "from the chat", "/invoice-2.pdf": "one", "/invoice-3.pdf": "two" },
      message: paths,
      input: paths,
      attached: paths,
    });
  });

  test("the same key again after a lost answer gives the first result and stores no file twice", async () => {
    for (const queue of [undefined, true]) {
      const chat = await newChat();
      const file = await pdf(chat, "once");
      const { revision } = await writeDraft(chat.id, anna, [words("Pay this"), file]);
      const body = { key: crypto.randomUUID(), draftRevision: revision, ...(queue ? { queue } : {}) };
      const answers = [await send(chat, { content: undefined, ...body }), await send(chat, { content: undefined, ...body })];
      expect(answers.map((answer) => answer.status < 300)).toEqual([true, true]);
      if (queue) await next(chat);
      expect(await chatFiles(chat)).toEqual({ "/invoice.pdf": "once" });
      expect(await draftFiles(chat)).toEqual([]);
      // The upload, too: its answer can get lost as well.
      const path = `/${chat.shortId}/draft/files/${crypto.randomUUID()}`;
      const uploads = [await ask("PUT", path, fileForm("note.txt", "Note")), await ask("PUT", path, fileForm("note.txt", "Note"))];
      expect(uploads[1]!.text).toBe(uploads[0]!.text);
      expect((await ask("PUT", path, fileForm("note.txt", "Something else"))).status).toBe(400);
      expect(await draftFiles(chat)).toEqual(["note.txt"]);
    }
  });

  test("everything that refuses a message leaves the draft and its files as they are", async () => {
    const chat = await newChat();
    const written = await writeDraft(chat.id, anna, [words("Pay this"), await pdf(chat, "kept")]);
    const refused = async (more: Record<string, unknown>, status: number) => {
      const answer = await send(chat, more);
      expect(answer.status, answer.text).toBe(status);
      expect(await draftOf(chat.id, anna)).toEqual(written);
      expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
      expect(await chatFiles(chat)).toEqual({});
      expect([
        ...(await sql`SELECT 1 FROM ai.queued_message_files file JOIN ai.queued_messages message ON message.id = file.message_id
        WHERE message.conversation_id = ${chat.id}::uuid`),
      ]).toEqual([]);
      return answer;
    };
    await refused({ content: undefined, draftRevision: written.revision + 1 }, 409);
    await refused({ model: { id: "mock-closed" } }, 400);
    const gone = { type: "upload", id: crypto.randomUUID(), name: "gone.pdf", mediaType: "application/pdf", size: 4 };
    const missing = await refused({ content: [words("Pay this"), gone] }, 400);
    expect(missing.json()).toMatchObject({ code: "draft_file_missing", message: expect.stringContaining("gone.pdf") });
    await sql`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, origin, author_user_id)
      SELECT gen_random_uuid(), ${chat.id}::uuid, '{}'::jsonb, '[]'::jsonb, jsonb_build_object('kind', 'person', 'id', ${anna}::text), ${anna}::uuid
      FROM generate_series(1, ${AI_MESSAGE_QUEUE_LIMIT})`;
    await refused({ queue: true }, 409);
  });

  test("the ID of a file means nothing in another chat or for another person, and nobody learns that it exists", async () => {
    const [chat, other, foreign] = [await newChat(), await newChat(), await newChat(ben)];
    const file = await pdf(chat, "private");
    const theirs = await attach(foreign.id, ben, "invoice.pdf", "private", "application/pdf");
    for (const [target, id] of [
      [other, file.id],
      [chat, theirs.id],
    ] as const) {
      const nobodys = crypto.randomUUID();
      const answers = async (id: string) => {
        const part = { ...file, id };
        return [
          await ask("GET", `/${target.shortId}/draft/files/${id}/content`),
          await ask("DELETE", `/${target.shortId}/draft/files/${id}`),
          await ask("PUT", `/${target.shortId}/draft`, { expectedRevision: 0, content: [part] }),
          await send(target, { content: [part] }),
        ].map((answer) => `${answer.status} ${answer.text}`);
      };
      const seen = await answers(id);
      expect(seen).toEqual(await answers(nobodys));
      expect(seen.map((answer) => answer.slice(0, 3))).toEqual(["404", "404", "400", "400"]);
    }
    expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
    expect(await draftFiles(foreign, ben)).toEqual(["invoice.pdf"]);
  });

  test("a file of the draft arrives with the protection of a file of the chat", async () => {
    const chat = await newChat();
    const upload = async (name: string, type: string) => {
      const id = crypto.randomUUID();
      const stored = await ask("PUT", `/${chat.shortId}/draft/files/${id}`, fileForm(name, "<script>1</script>", type));
      expect(stored.status, stored.text).toBe(200);
      const inChat = await ask("POST", `/${chat.shortId}/files`, fileForm(name, "<script>1</script>", type));
      const path = encodeURIComponent(inChat.json().file.path);
      return [
        await ask("GET", `/${chat.shortId}/draft/files/${id}/content`),
        await ask("GET", `/${chat.shortId}/files/content?path=${path}`),
      ] as const;
    };
    for (const [name, type] of [
      ["page.html", "text/html"],
      ["Übersicht (2).svg", "image/svg+xml"],
      ["plain", ""],
    ] as const) {
      const [draft, file] = await upload(name, type);
      expect(draft.text).toBe(file.text);
      for (const header of ["content-type", "content-length", "cache-control"])
        expect(draft.headers.get(header), `${name}: ${header}`).toBe(file.headers.get(header));
      for (const answer of [draft, file]) expect(answer.headers.get("content-disposition")).toStartWith("attachment; ");
    }
  });

  test("a file can be read again whatever its name is", async () => {
    const chat = await newChat();
    for (const name of ["Offer – March.png", "5 € 📎.txt", "見積書.pdf", "it's (1) 50%.txt"]) {
      const file = await pdf(chat, name, name);
      const answer = await ask("GET", `/${chat.shortId}/draft/files/${file.id}/content`);
      expect([answer.status, answer.text], name).toEqual([200, name]);
      const [, encoded = ""] = /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''(\S+)$/.exec(
        answer.headers.get("content-disposition")!,
      )!;
      expect(decodeURIComponent(encoded)).toBe(name);
    }
  });

  test("a long name is cut so that drafts can name the file before and after it is sent", async () => {
    const names = {
      // The limit falls into the middle of the emoji.
      [`${"a".repeat(159)}\u{1F600}.pdf`]: "a".repeat(159),
      // Each of these characters becomes three when the name is stored in its normal form.
      ["\uFB2C".repeat(160)]: "\uFB2C".normalize("NFC").repeat(54).slice(0, 160),
      // What is left ends in a space.
      [`${"b".repeat(158)} \u{1F600}.pdf`]: "b".repeat(158),
      [`${"c".repeat(159)} d.pdf`]: "c".repeat(159),
    };
    for (const [name, stored] of Object.entries(names)) {
      const chat = await newChat();
      await writeDraft(chat.id, anna, [words("Old")]);
      const path = `/${chat.shortId}/draft/files/${crypto.randomUUID()}`;
      const uploads = [await ask("PUT", path, fileForm(name, "long")), await ask("PUT", path, fileForm(name, "long"))];
      expect(uploads.map((answer) => answer.status)).toEqual([200, 200]);
      expect(uploads[1]!.text).toBe(uploads[0]!.text);
      const { file } = uploads[0]!.json();
      expect(file.name).toBe(stored);
      expect(await draftFiles(chat)).toEqual([stored]);
      const content = [words("New"), { type: "upload", ...file }];
      const { revision } = await draftOf(chat.id, anna);
      expect((await ask("PUT", `/${chat.shortId}/draft`, { expectedRevision: revision, content })).status).toBe(200);
      expect((await draftOf(chat.id, anna)).content).toEqual(content as AiDraftContentPart[]);
      expect((await send(chat)).status).toBe(201);
      expect(await chatFiles(chat)).toEqual({ [`/${stored}`]: "long" });
      // The person chooses the same file of the chat for the next message.
      const again = [words("Again"), partOf((await aiFileStore.list({ conversationId: chat.id }))[0]!)];
      const before = await draftOf(chat.id, anna);
      const saved = await ask("PUT", `/${chat.shortId}/draft`, { expectedRevision: before.revision, content: again });
      expect(saved.status, saved.text).toBe(200);
      expect((await draftOf(chat.id, anna)).content).toEqual(again);
    }
  });

  test("a download whose name was cut in the middle of a character gets the next number when it comes again", async () => {
    const chat = await newChat();
    const paths = [await inChat(chat, "/cut\ud83d", "first"), await inChat(chat, "/cut\ud83d", "second")].map((file) => file.path);
    expect(paths).toEqual(["/cut\ufffd", "/cut\ufffd-2"]);
    expect(await chatFiles(chat)).toEqual({ "/cut\ufffd": "first", "/cut\ufffd-2": "second" });
  });

  test("a file never comes into the chat under a path that a draft or a waiting message still names", async () => {
    const chat = await newChat();
    const chosen = partOf(await inChat(chat, "/invoice.pdf", "chosen"));
    await writeDraft(chat.id, anna, [await pdf(chat, "waiting")]);
    expect((await send(chat, { queue: true })).status).toBe(200);
    await writeDraft(chat.id, anna, [words("Check this"), chosen]);
    await aiFileStore.remove({ conversationId: chat.id, path: "/invoice.pdf" });
    expect(await next(chat)).toBeString();
    await endTurn(chat);
    // The upload of an older page and a download of the agent come in on other ways.
    expect((await ask("POST", `/${chat.shortId}/files`, fileForm("invoice.pdf", "older page"))).status).toBe(200);
    await inChat(chat, "/invoice.pdf", "downloaded");
    expect(await chatFiles(chat)).toEqual({
      "/invoice-2.pdf": "waiting",
      "/invoice-3.pdf": "older page",
      "/invoice-4.pdf": "downloaded",
    });
    // The chosen file is gone, and nothing takes its place.
    expect((await send(chat)).text).toContain("does not exist: /invoice.pdf");
    // Nobody names it any more, so the name is free again.
    await writeDraft(chat.id, anna, "Something else");
    expect((await inChat(chat, "/invoice.pdf", "new")).path).toBe("/invoice.pdf");
  });

  test("a waiting message starts with its file of the chat and its upload of the same name, also after the first was deleted", async () => {
    const chat = await newChat();
    const file = partOf(await inChat(chat, "/invoice.pdf", "from the chat"));
    await writeDraft(chat.id, anna, [file, await pdf(chat, "uploaded")]);
    expect((await send(chat, { queue: true })).status).toBe(200);
    await aiFileStore.remove({ conversationId: chat.id, path: "/invoice.pdf" });
    const turn = await next(chat);
    expect(turn).toBeString();
    expect((await turnOf(chat, turn!)).files).toEqual({ "/invoice.pdf": "from the chat", "/invoice-2.pdf": "uploaded" });
  });

  test("a page from before the update sees the text beside a file, and cannot remove the file by saving or sending", async () => {
    const chat = await newChat();
    const older = () => ask("GET", `/${chat.shortId}`);
    await writeDraft(chat.id, anna, "Yesterday");
    const open = (await older()).json().conversation.draft;
    expect(open).toMatchObject({ content: [words("Yesterday")], revision: 1 });
    // The phone adds a photo. The page does not know this kind of part.
    const file = await pdf(chat, "photo");
    const stored = await writeDraft(chat.id, anna, [words("Yesterday, with a photo"), file]);
    for (const { revision } of [open, (await older()).json().conversation.draft]) {
      const save = { expectedRevision: revision, content: [words("Typed in the older page")] };
      expect((await ask("PUT", `/${chat.shortId}/draft`, save)).json()).toMatchObject({ code: "draft_conflict" });
      expect((await ask("POST", `/${chat.shortId}/turns`, { draftRevision: revision })).status).toBe(409);
    }
    expect((await older()).json().conversation.draft.content).toEqual([words("Yesterday, with a photo")]);
    expect(await draftOf(chat.id, anna)).toEqual(stored);
    // Without the file it is a text as every other.
    const { revision } = await writeDraft(chat.id, anna, "No photo");
    expect((await older()).json().conversation.draft).toMatchObject({ content: [words("No photo")], revision });

    // It also reads the queue, and shows a part that has neither `text` nor `path` as an item of Cloud.
    await writeDraft(chat.id, anna, [words("Waiting"), await pdf(chat, "waiting")]);
    expect((await send(chat, { queue: true })).status).toBe(200);
    const queue = async (headers?: Record<string, string>) =>
      (await ask("GET", `/${chat.shortId}/queue`, undefined, anna, headers)).json()[0].content;
    const [, upload] = await queue(AI_SEPARATE_DRAFT_HEADERS);
    expect(upload).toMatchObject({ type: "upload", name: "invoice.pdf", size: 7 });
    expect(await queue()).toEqual([
      words("Waiting"),
      { type: "file", path: `/${upload.id}/invoice.pdf`, mediaType: "application/pdf", size: 7, version: 1 },
    ]);
  });

  test("a chat that is archived meanwhile neither takes nor loses a file", async () => {
    const chat = await newChat();
    const file = await pdf(chat, "kept");
    const archive = async (run: () => Promise<{ status: number }>) => {
      // After the first look at the chat and before its lock.
      const read = spyOn(drafts, "draftPerson").mockImplementationOnce(async (...input) => {
        const person = await original(...input);
        await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chat.id}::uuid`;
        return person;
      });
      try {
        expect((await run()).status).toBe(404);
        expect(read).toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
      await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chat.id}::uuid`;
      expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
    };
    const original = drafts.draftPerson;
    await archive(() => ask("PUT", `/${chat.shortId}/draft/files/${crypto.randomUUID()}`, fileForm("late.txt", "late")));
    await archive(() => ask("DELETE", `/${chat.shortId}/draft/files/${file.id}`));
  });

  test("only what was sent is in the chat: not what was removed, never sent, taken out of the queue, or copied with the draft", async () => {
    const chat = await newChat();
    const [sent, removed] = [await pdf(chat, "sent", "sent.pdf"), await pdf(chat, "removed", "removed.pdf")];
    await writeDraft(chat.id, anna, [words("Look"), sent, removed]);
    await writeDraft(chat.id, anna, [words("Look"), sent]);
    const turn = await send(chat);
    expect(turn.status, turn.text).toBe(201);
    const nothingElse = async (chat: AiConversation) => expect(await chatFiles(chat)).toEqual({ "/sent.pdf": "sent" });
    await nothingElse(chat);
    // The answer is aborted, a waiting message is removed, and another file never leaves the draft.
    await writeDraft(chat.id, anna, [words("Wait"), await pdf(chat, "waited", "waited.pdf")]);
    const queued = await send(chat, { queue: true });
    await sql`UPDATE ai.turns SET status = 'aborted', completed_at = now() WHERE conversation_id = ${chat.id}::uuid`;
    expect((await ask("DELETE", `/${chat.shortId}/queue/${queued.json().id}`)).status).toBe(200);
    expect([...(await sql`SELECT path FROM ai.queued_message_files WHERE message_id = ${queued.json().id}::uuid`)]).toEqual([]);
    await writeDraft(chat.id, anna, [words("Later"), await pdf(chat, "later", "later.pdf")]);
    await nothingElse(chat);
    // The next turn lists the files for the model.
    const other = await send(chat, { content: [words("What is there?")] });
    expect(other.status, other.text).toBe(201);
    const [latest] = await sql<
      { id: string }[]
    >`SELECT id FROM ai.turns WHERE conversation_id = ${chat.id}::uuid ORDER BY created_at DESC LIMIT 1`;
    expect(await turnOf(chat, latest!.id)).toMatchObject({ files: {}, attached: [], available: ["/sent.pdf"], total: 1 });
    expect((await ask("GET", `/${chat.shortId}/files`)).json()).toMatchObject({ files: [{ path: "/sent.pdf" }], totalBytes: 4 });

    const [message] = await aiConversations.listMessages({ conversationId: chat.id });
    const forked = await ask("POST", `/${chat.shortId}/messages/${message!.shortId}/fork`, {});
    const copy = (await aiConversations.getConversationByShortId({
      shortId: forked.json().conversation.id,
      asker: { storedPersonId: anna },
    }))!;
    await nothingElse(copy);
    expect(await draftFiles(copy)).toEqual(["later.pdf"]);
    // The copy has a file of its own: sending it there leaves the draft of the first chat alone.
    expect((await send(copy)).status).toBe(201);
    expect(await chatFiles(copy)).toEqual({ "/sent.pdf": "sent", "/later.pdf": "later" });
    expect((await draftFiles(chat)).sort()).toEqual(["later.pdf", "removed.pdf"]);
    await nothingElse(chat);
  });

  test("a message that comes back from the queue stands behind the draft with its files", async () => {
    const chat = await newChat();
    await writeDraft(chat.id, anna, "Start");
    await send(chat);
    await writeDraft(chat.id, anna, [words("Waiting"), await pdf(chat, "waiting")]);
    const queued = await send(chat, { queue: true });
    expect(await draftFiles(chat)).toEqual([]);
    const meanwhile = await pdf(chat, "meanwhile");
    await writeDraft(chat.id, anna, [words("Meanwhile"), meanwhile]);
    const back = await ask("POST", `/${chat.shortId}/queue/${queued.json().id}/take-back`);
    expect(back.json()).toMatchObject({ missingFiles: [], content: [words("Waiting"), { type: "upload", name: "invoice.pdf" }] });
    const { content: stored } = await draftOf(chat.id, anna);
    expect(stored.map((part) => (part.type === "text" ? part.text : part.type))).toEqual([
      "Meanwhile",
      "upload",
      "\n\n",
      "Waiting",
      "upload",
    ]);
    await endTurn(chat);
    expect((await send(chat)).status).toBe(201);
    expect(await chatFiles(chat)).toEqual({ "/invoice.pdf": "meanwhile", "/invoice-2.pdf": "waiting" });
    // Taking back something that has started changes nothing.
    expect((await ask("POST", `/${chat.shortId}/queue/${queued.json().id}/take-back`)).status).toBe(404);
    expect(await draftFiles(chat)).toEqual([]);
  });

  test("a file that comes back from the queue has its whole time again, also when the draft still had a copy", async () => {
    const chat = await newChat();
    const file = await pdf(chat, "both");
    await writeDraft(chat.id, anna, [words("Draft"), file]);
    const queued = await send(chat, { queue: true, content: [words("Waiting"), file] });
    await writeDraft(chat.id, anna, "New draft");
    await sql`UPDATE ai.message_draft_files SET last_named_at = now() - interval '30 days' WHERE conversation_id = ${chat.id}::uuid`;
    // The cleanup runs after the files are back and before the text is, which another transaction cannot see yet.
    const original = drafts.returnIntoMessageDraft;
    const between = spyOn(drafts, "returnIntoMessageDraft").mockImplementationOnce(async (...input) => {
      const returned = await original(...input);
      await pruneDraftFiles();
      return returned;
    });
    try {
      const back = await ask("POST", `/${chat.shortId}/queue/${queued.json().id}/take-back`);
      expect(back.json()).toMatchObject({ missingFiles: [] });
      expect(between).toHaveBeenCalledTimes(1);
    } finally {
      between.mockRestore();
    }
    expect((await draftOf(chat.id, anna)).content).toContainEqual(file);
    expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
  });

  test("a message beside the draft may name a file that the draft names too, and both have it", async () => {
    const chat = await newChat();
    const file = await pdf(chat, "shared");
    const draft = await writeDraft(chat.id, anna, [words("Draft"), file]);
    expect((await send(chat, { content: [words("Beside"), file] })).status).toBe(201);
    expect(await draftOf(chat.id, anna)).toEqual(draft);
    await endTurn(chat);
    expect((await send(chat)).status).toBe(201);
    expect(await chatFiles(chat)).toEqual({ "/invoice.pdf": "shared", "/invoice-2.pdf": "shared" });
    // Such a copy is a file more, so the limit counts it.
    const full = await newChat();
    const again = await pdf(full, "shared");
    await writeDraft(full.id, anna, [again]);
    await fill(full, AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - 10);
    const refused = await send(full, { content: [again] });
    expect([refused.status, refused.text]).toEqual([400, expect.stringContaining("Not enough space in this chat")]);
    expect(await draftFiles(full)).toEqual(["invoice.pdf"]);
  });

  test("one limit counts the files of the chat, of drafts and of waiting messages, each once on its way", async () => {
    const chat = await newChat();
    await writeDraft(chat.id, anna, "Start");
    await send(chat);
    await fill(chat, AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - 10);
    const upload = (text: string) => ask("PUT", `/${chat.shortId}/draft/files/${crypto.randomUUID()}`, fileForm("a.txt", text));
    // Two at the same moment: only one of them fits.
    const both = await Promise.all([upload("eight by"), upload("eight by")]);
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 400]);
    expect(both.find((answer) => answer.status === 400)!.text).toContain("Not enough space in this chat");
    const tooMuch = async () => {
      expect((await upload("abc")).status).toBe(400);
      await expect(inChat(chat, "/result.pdf", "abc")).rejects.toThrow("storage limit");
      const { conversationId, path, bytes } = { conversationId: chat.id, path: "/result.txt", bytes: new TextEncoder().encode("abc") };
      await expect(aiFileStore.write({ conversationId, path, bytes, origin: "assistant" })).rejects.toThrow();
    };
    await tooMuch();
    const { file } = both.find((answer) => answer.status === 200)!.json();
    await writeDraft(chat.id, anna, [{ type: "upload", ...file }]);
    expect((await send(chat, { queue: true })).status).toBe(200);
    await tooMuch();
    // It was accepted, so it starts, although the chat is full.
    expect(await next(chat)).toBeString();
    expect(Object.keys(await chatFiles(chat))).toEqual(["/a.txt", "/large.bin"]);
    await tooMuch();
    expect((await upload("ab")).status).toBe(200);
  });

  test("a file that does not fit says why in the language of the person", async () => {
    const chat = await newChat();
    await fill(chat, AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT);
    const refusal = async (locale: string, bytes: Uint8Array<ArrayBuffer>) => {
      const path = `/${chat.shortId}/draft/files/${crypto.randomUUID()}`;
      const answer = await ask("PUT", path, fileForm("a.txt", bytes), anna, { "x-cloud-locale": locale });
      expect(answer.status).toBe(400);
      return answer.json().message;
    };
    const [small, large] = [new Uint8Array(1), new Uint8Array(AI_FILES_MAX_FILE_BYTES_DEFAULT + 1)];
    expect(await refusal("en", small)).toBe(
      "Not enough space in this chat. Its files can take up 250 MB together. Recordings and files that are not sent yet count too.",
    );
    expect(await refusal("de", small)).toBe(
      "In diesem Chat ist nicht genug Platz. Zusammen dürfen seine Dateien 250 MB groß sein. Auch Aufnahmen und nicht gesendete Dateien zählen mit.",
    );
    expect(await refusal("en", large)).toBe("This file is too large. A file can take up 50 MB.");
    expect(await refusal("de", large)).toBe("Diese Datei ist zu groß. Eine Datei darf 50 MB groß sein.");
  });

  const MB = 1024 * 1024;
  /** A large file of a draft of which only the size is real. */
  const large = async (chat: AiConversation, name: string, megabytes: number, person = anna) => {
    const file = await attach(chat.id, person, name, name);
    const size = megabytes * MB;
    await sql`UPDATE ai.message_draft_files SET size = ${size} WHERE conversation_id = ${chat.id}::uuid AND id = ${file.id}::uuid`;
    return { ...file, size };
  };
  const put = (chat: AiConversation, name: string, megabytes: number) =>
    ask("PUT", `/${chat.shortId}/draft/files/${crypto.randomUUID()}`, fileForm(name, new Uint8Array(megabytes * MB)));

  test("files that the person removed make room for a new one, the oldest first and no more than it takes", async () => {
    const chat = await newChat();
    const files: AiDraftContentPart[] = [];
    for (const name of ["1.bin", "2.bin", "3.bin", "4.bin", "5.bin"]) files.push(await large(chat, name, 50));
    await writeDraft(chat.id, anna, files);
    expect((await put(chat, "6.bin", 50)).status).toBe(400);
    // The third one goes first, and then all the others.
    await writeDraft(chat.id, anna, files.toSpliced(2, 1));
    await writeDraft(chat.id, anna, []);
    expect((await put(chat, "6.bin", 50)).status).toBe(200);
    expect((await draftFiles(chat)).sort()).toEqual(["1.bin", "2.bin", "4.bin", "5.bin", "6.bin"]);
  }, 30_000);

  test("only removed files of the same person make room, and nothing goes if that is not enough", async () => {
    const chat = await newChat();
    const [removed, named] = [await large(chat, "removed.bin", 10), await large(chat, "named.bin", 10)];
    await large(chat, "just uploaded.bin", 10);
    await writeDraft(chat.id, anna, [removed, named]);
    await writeDraft(chat.id, anna, [named]);
    const theirs = await large(chat, "theirs.bin", 10, ben);
    await sql`UPDATE ai.message_draft_files SET last_named_at = now() - interval '1 day' WHERE id = ${theirs.id}::uuid`;
    await fill(chat, 205 * MB);
    const all = async () =>
      (await sql<{ name: string }[]>`SELECT name FROM ai.message_draft_files WHERE conversation_id = ${chat.id}::uuid ORDER BY name`).map(
        ({ name }) => name,
      );
    const before = await all();
    expect((await put(chat, "new.bin", 16)).status).toBe(400);
    expect(await all()).toEqual(before);
    expect((await put(chat, "new.bin", 15)).status).toBe(200);
    expect(await all()).toEqual(["just uploaded.bin", "named.bin", "new.bin", "theirs.bin"]);
    // Two at the same moment, and room for one: neither takes the place of the other.
    const other = await newChat();
    await writeDraft(other.id, anna, [await large(other, "removed.bin", 1)]);
    await writeDraft(other.id, anna, []);
    await fill(other, 249 * MB);
    const both = await Promise.all([put(other, "a.bin", 1), put(other, "b.bin", 1)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 400]);
    expect(await draftFiles(other)).toEqual([both.find(({ status }) => status === 200)!.json().file.name]);
  }, 30_000);

  test("a waiting message with a file of the chat costs no storage, until the file in the chat goes away", async () => {
    const chat = await newChat();
    await writeDraft(chat.id, anna, "Start");
    await send(chat);
    const part = partOf(await inChat(chat, "/plan.pdf", "123456"));
    for (const text of ["One", "Two"]) {
      await writeDraft(chat.id, anna, [words(text), part]);
      expect((await send(chat, { queue: true })).status).toBe(200);
    }
    await fill(chat, AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - 10);
    const fits = async (size: number) => {
      const id = crypto.randomUUID();
      const { status } = await ask("PUT", `/${chat.shortId}/draft/files/${id}`, fileForm("a.txt", "x".repeat(size)));
      if (status === 200) await ask("DELETE", `/${chat.shortId}/draft/files/${id}`);
      return status === 200;
    };
    expect([await fits(4), await fits(5)]).toEqual([true, false]);
    await aiFileStore.remove({ conversationId: chat.id, path: "/plan.pdf" });
    expect([await fits(4), await fits(5)]).toEqual([true, false]);
  });

  test("a file that no draft names any more stays for some days, and then the cleanup deletes it", async () => {
    const chat = await newChat();
    const [kept, left, never] = [await pdf(chat, "a", "kept.pdf"), await pdf(chat, "b", "left.pdf"), await pdf(chat, "c", "never.pdf")];
    await writeDraft(chat.id, anna, [kept, left]);
    const age = (days: number) =>
      sql`UPDATE ai.message_draft_files SET last_named_at = now() - ${days} * interval '1 day' WHERE conversation_id = ${chat.id}::uuid`;
    await age(AI_DRAFT_FILE_RETENTION_DAYS + 1);
    // From this moment on `left.pdf` has its whole time again: another device may still have the text that names it.
    await writeDraft(chat.id, anna, [kept]);
    await pruneDraftFiles();
    expect((await draftFiles(chat)).sort()).toEqual(["kept.pdf", "left.pdf"]);
    expect(never.name).toBe("never.pdf");
    // A file that no draft has ever named has the same time, from its upload on.
    await pdf(chat, "d", "fresh.pdf");
    await pdf(chat, "e", "forgotten.pdf");
    await sql`UPDATE ai.message_draft_files SET created_at = now() - interval '30 days' WHERE conversation_id = ${chat.id}::uuid AND name <> 'fresh.pdf'`;
    await pruneDraftFiles();
    expect((await draftFiles(chat)).sort()).toEqual(["fresh.pdf", "kept.pdf", "left.pdf"]);
    await sql`DELETE FROM ai.message_draft_files WHERE conversation_id = ${chat.id}::uuid AND name = 'fresh.pdf'`;
    // The phone comes back with its text.
    await writeDraft(chat.id, anna, [words("From the phone"), left]);
    await age(AI_DRAFT_FILE_RETENTION_DAYS - 1);
    await pruneDraftFiles();
    expect((await draftFiles(chat)).sort()).toEqual(["kept.pdf", "left.pdf"]);
    await age(AI_DRAFT_FILE_RETENTION_DAYS + 1);
    await pruneDraftFiles();
    expect(await draftFiles(chat)).toEqual(["left.pdf"]);
    // Now it is too late for the other one. The text stays where it is, and the answer names the file.
    const late = await ask("PUT", `/${chat.shortId}/draft`, { expectedRevision: 3, content: [kept] });
    expect(late.json()).toMatchObject({ code: "draft_file_missing", message: expect.stringContaining("kept.pdf") });
    expect((await ask("DELETE", `/${chat.shortId}/draft/files/${left.id}`)).json()).toMatchObject({ code: "draft_file_in_use" });
  });

  test("an app that opens the Assistant puts its file into the draft of the person, and takes away only its own chat on a failure", async () => {
    const before = await newChat();
    const written = await writeDraft(before.id, anna, [words("Not for the app"), await pdf(before, "mine")]);
    let failing: "upload" | "draft" | null = null;
    const made: string[] = [];
    // The browser of the person: its requests go to the real routes.
    const browser = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (address: string | URL | Request, init?: RequestInit) => {
          const [, path = ""] = /^\/api\/ai\/conversations(.*)$/.exec(String(address)) ?? [];
          const method = init?.method ?? "GET";
          if (failing === "upload" && path.includes("/draft/files/")) return Response.json({ message: "Lost" }, { status: 500 });
          if (failing === "draft" && method === "PUT" && path.endsWith("/draft")) throw new TypeError("Failed to fetch");
          const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
          const answer = await ask(method, path, body);
          if (!path) made.push(answer.json().id);
          return new Response(answer.status === 204 ? null : answer.text, { status: answer.status });
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    try {
      for (const [app, type] of [
        ["mail", "mail.draft"],
        ["notebooks", "notebooks.note"],
        ["pulse", "pulse.base"],
      ] as const) {
        const resource = { type: "resource" as const, ref: { type, id: "Open01" }, title: "What was open", icon: "ti ti-file" };
        const launch = () =>
          launchAssistant({
            launchedByAppId: app,
            draft: { content: [{ type: "text", text: "Help me with this" }, resource] },
            files: [new File([`from ${app}`], "invoice.pdf", { type: "application/pdf" })],
          });
        failing = null;
        const { conversation } = await launch();
        const chat = (await aiConversations.getConversationByShortId({ shortId: conversation.id, asker: { storedPersonId: anna } }))!;
        expect((await draftOf(chat.id, anna)).content).toMatchObject([
          words("Help me with this"),
          { type: "resource", ref: { type } },
          { type: "upload", name: "invoice.pdf" },
        ]);
        expect(await chatFiles(chat)).toEqual({});
        expect((await send(chat)).status).toBe(201);
        expect(await chatFiles(chat)).toEqual({ "/invoice.pdf": `from ${app}` });
        for (failing of ["upload", "draft"] as const) {
          await expect(launch()).rejects.toThrow();
          expect((await ask("GET", `/${made.at(-1)}`)).status).toBe(404);
        }
      }
    } finally {
      browser.mockRestore();
    }
    expect(await draftOf(before.id, anna)).toEqual(written);
    expect((await aiConversations.getConversationUnchecked({ conversationId: before.id }))?.archivedAt).toBeNull();
  });

  test("an application with a database role of its own saves files into a chat with exactly the grant from the update notes", async () => {
    const notes = await Bun.file(new URL("../../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url)).text();
    const grant = /^GRANT .* ON ai\.message_draft_files TO assistant_role;$/m.exec(notes)![0];
    const chat = await newChat();
    await attach(chat.id, anna, "draft.txt", "not sent yet");
    const role = `assistant_${crypto.randomUUID().slice(0, 8)}`;
    await sql
      .unsafe(
        `CREATE ROLE ${role} NOLOGIN; GRANT USAGE ON SCHEMA ai, auth, events TO ${role};
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ai, auth, events TO ${role};
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ai, auth, events TO ${role};
        REVOKE ALL ON ai.message_draft_files FROM ${role}`,
      )
      .simple();
    const application = createSql({ max: 2, connection: { role } });
    const save = async (path: string) => {
      const file = {
        conversationId: chat.id,
        asker: { storedPersonId: anna },
        path,
        bytes: Buffer.from("from Code"),
        mediaType: "text/plain",
      };
      const restore = bindPlatformClients({ sql: application, redis });
      try {
        await createAiConversationArtifact({ ...file, producerCallKey: crypto.randomUUID() });
        await writeAiConversationFile({ ...file, path: `/second${path}`, expectedVersion: null });
      } finally {
        restore();
      }
    };
    try {
      await expect(save("/before.txt")).rejects.toThrow("permission denied for table message_draft_files");
      await sql.unsafe(grant.replace("assistant_role", role)).simple();
      await save("/result.txt");
      expect(await aiFileStore.list({ conversationId: chat.id }).then((files) => files.map(({ path }) => path).sort())).toEqual([
        "/result.txt",
        "/second/result.txt",
      ]);
      await expect(application`SELECT name FROM ai.message_draft_files`.execute()).rejects.toThrow("permission denied");
    } finally {
      await application.close({ timeout: 0 });
      await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`).simple();
    }
  });

  test("the files end with the chat and with the person, and an archived chat keeps them", async () => {
    const leaving = await agents.addPerson("Cleo Example");
    const chat = await newChat();
    await pdf(chat, "mine");
    await attach(chat.id, leaving, "theirs.pdf", "theirs");
    const names = async () =>
      (await sql<{ name: string }[]>`SELECT name FROM ai.message_draft_files WHERE conversation_id = ${chat.id}::uuid ORDER BY name`).map(
        (row) => row.name,
      );
    expect(await names()).toEqual(["invoice.pdf", "theirs.pdf"]);
    expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
    await sql`DELETE FROM auth.users WHERE id = ${leaving}::uuid`;
    expect(await names()).toEqual(["invoice.pdf"]);
    await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chat.id}::uuid`;
    expect((await ask("GET", `/${chat.shortId}/draft/files`)).status).toBe(404);
    expect((await ask("PUT", `/${chat.shortId}/draft/files/${crypto.randomUUID()}`, fileForm("a.txt", "a"))).status).toBe(404);
    await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chat.id}::uuid`;
    expect(await draftFiles(chat)).toEqual(["invoice.pdf"]);
    await sql`DELETE FROM ai.conversations WHERE id = ${chat.id}::uuid`;
    expect(await names()).toEqual([]);
  });

  for (const action of ["upload", "upload into a full chat", "take back"] as const)
    for (const first of [action, "removal"] as const)
      test(`a person is removed from a chat that stays (${action}), the ${first} first: neither blocks the other`, async () => {
        const person = await agents.addPerson("Example leaving");
        sessions.set(person, await createTestSession(person));
        // Only the chat of a shared agent stays when one of its people is removed.
        const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: person }, level: "read" }] });
        const chat = (await aiConversations.getConversationUnchecked({ conversationId: await addChat({ agentId: team.id }) }))!;
        const [removed, kept, waiting] = [
          await attach(chat.id, person, "removed.txt", "1"),
          await attach(chat.id, person, "kept.txt", "2"),
          await attach(chat.id, person, "waiting.txt", "3"),
        ];
        await writeDraft(chat.id, person, [removed, kept]);
        await writeDraft(chat.id, person, [kept]);
        const message = { key: crypto.randomUUID(), content: [kept, waiting], queue: true };
        const queued = await ask("POST", `/${chat.shortId}/turns`, message, person);
        expect(queued.status).toBe(200);
        if (action === "upload into a full chat")
          await fill(chat, AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - (await aiConversationStoredBytes(sql, chat.id)));
        const files = `/${chat.shortId}/draft/files`;
        const upload = async () => (await ask("PUT", `${files}/${crypto.randomUUID()}`, fileForm("new.txt", "4"), person)).status;
        const actions = {
          upload,
          "upload into a full chat": upload,
          "take back": async () => (await ask("POST", `/${chat.shortId}/queue/${queued.json().id}/take-back`, undefined, person)).status,
          removal: () =>
            sql.begin(async (tx) => {
              await tx`SELECT 1 FROM auth.users WHERE id = ${person}::uuid FOR NO KEY UPDATE`;
              await deletePerson(tx, person);
              return 0;
            }),
        };
        const [won, second] = await inLockOrder(
          (holder) => holder`SELECT 1 FROM ai.message_draft_files WHERE conversation_id = ${chat.id}::uuid FOR UPDATE`,
          [actions[first], actions[first === action ? "removal" : action]],
        );
        expect(first === action ? won : second).toBe(first === action ? 200 : 404);
        expect(await sql`SELECT 1 FROM auth.users WHERE id = ${person}::uuid`).toHaveLength(0);
        expect(await sql`SELECT 1 FROM ai.message_draft_files WHERE user_id = ${person}::uuid`).toHaveLength(0);
      });

  /** An agent that Anna and Ben share, a chat with it, and the end of Anna's right while somebody else holds that chat. */
  const sharedChat = async () => {
    const team = await agents.addTeam({ grants: [anna, ben].map((userId) => ({ principal: { type: "user", userId }, level: "read" })) });
    const chat = (await aiConversations.getConversationUnchecked({ conversationId: await addChat({ agentId: team.id }) }))!;
    const loses = (db: typeof sql) =>
      db`DELETE FROM auth.access WHERE user_id = ${anna}::uuid AND id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid)`;
    return { chat, loses };
  };
  const startTurn = (chat: AiConversation) =>
    sql`INSERT INTO ai.turns (short_id, conversation_id, model_profile_id, status, run_config)
      VALUES (${createAiShortId()}, ${chat.id}::uuid, 'mock-files', 'running', '{"kind":"chat"}'::jsonb)`;
  const chatLock = (chat: AiConversation, db: typeof sql) => db`SELECT id FROM ai.conversations WHERE id = ${chat.id}::uuid FOR UPDATE`;
  const userTexts = async (chat: AiConversation) => {
    const rows = await sql<{ text: string }[]>`
      SELECT message->'content'->0->>'text' AS text FROM ai.messages WHERE conversation_id = ${chat.id}::uuid AND role = 'user'
      UNION ALL SELECT content->0->>'text' FROM ai.queued_messages WHERE conversation_id = ${chat.id}::uuid`;
    return rows.map((row) => row.text);
  };
  for (const what of ["a message", "a draft", "a draft with a file", "a message with a file"] as const)
    for (const queue of [undefined, true])
      test(`somebody loses the chat while they send ${what}${queue ? " into the queue" : ""}: like a missing chat, and the next person goes on`, async () => {
        const { chat, loses } = await sharedChat();
        if (queue) await startTurn(chat);
        const said = [words("Pay this"), ...(what.endsWith("file") ? [await pdf(chat, "kept")] : [])];
        const { revision } = await writeDraft(chat.id, anna, said);
        const body = { key: crypto.randomUUID(), queue, ...(what.startsWith("a draft") ? { draftRevision: revision } : { content: said }) };
        const stored = () => sql`SELECT draft.content, draft.revision, (SELECT array_agg(file.id) FROM ai.message_draft_files file
          WHERE file.conversation_id = draft.conversation_id AND file.user_id = draft.user_id) AS files
          FROM ai.message_drafts draft WHERE draft.conversation_id = ${chat.id}::uuid AND draft.user_id = ${anna}::uuid`;
        const before = [...(await stored())];

        // Her right ends with the commit that both of them wait for, so without the wait her message would still be taken.
        const [refused, taken] = await inLockOrder(
          async (holder) => {
            await chatLock(chat, holder);
            await loses(holder);
          },
          [
            () => ask("POST", `/${chat.shortId}/turns`, body),
            () => ask("POST", `/${chat.shortId}/turns`, { key: crypto.randomUUID(), queue, content: [words("And this")] }, ben),
          ],
        );
        const nowhere = await ask("POST", `/${createAiShortId()}/turns`, body);
        expect([refused!.status, refused!.text]).toEqual([404, nowhere.text]);
        expect(taken!.status, taken!.text).toBe(queue ? 200 : 201);
        expect(await userTexts(chat)).toEqual(["And this"]);
        expect([...(await stored())]).toEqual(before);
      });

  for (const order of ["Anna first", "Ben first"] as const)
    for (const lost of ["the first answer", "the second answer"] as const)
      test(`two people send version 1 of their own draft with a file of the same name and size, ${order}, and ${lost} gets lost`, async () => {
        const { chat } = await sharedChat();
        const people = [
          { id: anna, said: "Pay the invoice of Anna", file: "bytes of Anna" },
          { id: ben, said: "Check the invoice of Ben", file: "bytes of Ben." },
        ];
        const path = `/${chat.shortId}`;
        const draft = async (person: string) => (await ask("GET", `${path}/draft`, undefined, person)).json();
        // Both write at the same time, each in a session of their own.
        await Promise.all(
          people.map(async ({ id, said, file }) => {
            const form = fileForm("invoice.pdf", file, "application/pdf");
            const stored = await ask("PUT", `${path}/draft/files/${crypto.randomUUID()}`, form, id);
            expect(stored.status, stored.text).toBe(200);
            const content = [words(said), { type: "upload", ...stored.json().file }];
            const saved = await ask("PUT", `${path}/draft`, { expectedRevision: 0, content }, id);
            expect([saved.status, saved.json().revision], saved.text).toEqual([200, 1]);
          }),
        );
        for (const { id, said } of people) {
          expect(await draft(id)).toMatchObject({ revision: 1, content: [words(said), { type: "upload", name: "invoice.pdf", size: 13 }] });
          expect(await draftFiles(chat, id)).toEqual(["invoice.pdf"]);
        }

        const [first, second] = order === "Anna first" ? people : [...people].reverse();
        const other = await draft(second!.id);
        const attempt = (person: string, queue?: true) => {
          const body = { key: crypto.randomUUID(), draftRevision: 1, queue };
          return () => ask("POST", `${path}/turns`, body, person);
        };
        /** Sends once, or twice when the first answer never arrived. Returns the last answer. */
        const sendOnce = async (send: () => ReturnType<typeof ask>, isLost: boolean) => {
          const answer = await send();
          expect(answer.status, answer.text).toBeLessThan(300);
          if (!isLost) return answer.json();
          const again = (await send()).json();
          expect(again.turn?.id ?? again.id).toBe(answer.json().turn?.id ?? answer.json().id);
          return again;
        };
        const started = await sendOnce(attempt(first!.id), lost === "the first answer");
        // Nothing of the other person went along, and their text is where it was.
        expect(await draft(first!.id)).toMatchObject({ revision: 2, content: [] });
        expect(await draft(second!.id)).toEqual(other);
        await sendOnce(attempt(second!.id, true), lost === "the second answer");
        expect(await draft(second!.id)).toMatchObject({ revision: 2, content: [] });
        expect(await userTexts(chat)).toEqual([first!.said, second!.said]);

        // Each message has the file of its own person, and runs for this person.
        const running = await aiConversations.getTurnByShortId({ conversationId: chat.id, shortId: started.turn.id });
        const turns = [running!.id, (await next(chat))!];
        for (const [index, person] of [first!, second!].entries()) {
          const turn = await turnOf(chat, turns[index]!);
          expect(turn.message).toHaveLength(1);
          expect(turn.input).toEqual(turn.message);
          expect(turn.files[turn.message[0]!]).toBe(person.file);
          const config = await aiConversations.getTurnRunConfig({ conversationId: chat.id, turnId: turns[index]! });
          expect(config).toMatchObject({ actor: { user: { id: person.id } } });
        }
        expect(Object.values(await chatFiles(chat)).sort()).toEqual(["bytes of Anna", "bytes of Ben."]);
        expect(await next(chat)).toBeNull();
      });

  test("whoever lost the chat does not learn what became of a message from before", async () => {
    const { chat, loses } = await sharedChat();
    const body = { key: crypto.randomUUID(), content: [words("Pay this")] };
    expect((await ask("POST", `/${chat.shortId}/turns`, body)).status).toBe(201);
    expect((await ask("POST", `/${chat.shortId}/turns`, body)).status).toBe(200);
    await loses(sql);
    const nowhere = await ask("POST", `/${createAiShortId()}/turns`, body);
    const again = await ask("POST", `/${chat.shortId}/turns`, body);
    expect([again.status, again.text]).toEqual([404, nowhere.text]);
    expect(await userTexts(chat)).toEqual(["Pay this"]);
  });

  for (const state of ["locked", "expired", "expired since the dispatcher waits"] as const)
    test(`a waiting message fails while the account of its person is ${state}, and starts only when they send it again`, async () => {
      const clara = await agents.addPerson("Clara Example");
      sessions.set(clara, await createTestSession(clara));
      const chat = await newChat(clara);
      await startTurn(chat);
      const queued = await ask(
        "POST",
        `/${chat.shortId}/turns`,
        { key: crypto.randomUUID(), queue: true, content: [words("Later")] },
        clara,
      );
      expect(queued.status, queued.text).toBe(200);
      await endTurn(chat);
      const rests = (db: typeof sql) =>
        state === "locked"
          ? db`UPDATE auth.users SET status = 'locked' WHERE id = ${clara}::uuid`
          : db`UPDATE auth.users SET account_expires = clock_timestamp() WHERE id = ${clara}::uuid`;
      const before = state === "locked" || state === "expired";
      const waiting = async () =>
        (await sql`SELECT status, error, submitted_turn_id FROM ai.queued_messages WHERE id = ${queued.json().id}::uuid`)[0];

      // The dispatcher has chosen the chat already and waits for it, and then the account does not count any more.
      await inLockOrder(
        async (holder) => {
          await chatLock(chat, holder);
          if (before) await rests(holder);
        },
        // An end that comes second lies behind the start of the transaction that waits already.
        [() => next(chat).then((turnId) => expect(turnId).toBeNull()), ...(before ? [] : [async () => void (await rests(sql))])],
      );
      const failed = { status: "failed", error: "source_restricted", submitted_turn_id: null };
      expect(await waiting()).toEqual(failed);

      await sql`UPDATE auth.users SET status = 'active', account_expires = NULL WHERE id = ${clara}::uuid`;
      expect(await next(chat)).toBeNull();
      expect(await waiting()).toEqual(failed);
      expect((await ask("POST", `/${chat.shortId}/queue/${queued.json().id}/retry`, undefined, clara)).status).toBe(200);
      const turnId = await next(chat);
      expect(turnId).toBeString();
      expect(await waiting()).toEqual({ status: "submitted", error: null, submitted_turn_id: turnId });
      expect(await next(chat)).toBeNull();
    });

  test("everything that touches the files at the same moment comes to an end, in both orders", async () => {
    type Scene = { chat: AiConversation; person: string; parts: AiDraftContentPart[]; revision: number; queued: string };
    const scene = async (): Promise<Scene> => {
      const person = await agents.addPerson("Dora Example");
      sessions.set(person, await createTestSession(person));
      const chat = await newChat(person);
      await writeDraft(chat.id, person, "Start");
      await ask("POST", `/${chat.shortId}/turns`, { key: crypto.randomUUID(), draftRevision: 1 }, person);
      await writeDraft(chat.id, person, [await attach(chat.id, person, "queued.txt", "queued")]);
      const waiting = await ask("POST", `/${chat.shortId}/turns`, { key: crypto.randomUUID(), draftRevision: 3, queue: true }, person);
      const parts = [await attach(chat.id, person, "a.txt", "a"), await attach(chat.id, person, "b.txt", "b")];
      const { revision } = await writeDraft(chat.id, person, parts);
      await attach(chat.id, person, "old.txt", "old");
      await sql`UPDATE ai.message_draft_files SET last_named_at = now() - interval '30 days' WHERE conversation_id = ${chat.id}::uuid`;
      return { chat, person, parts, revision, queued: waiting.json().id };
    };
    const actions: Record<string, (scene: Scene) => Promise<unknown>> = {
      upload: ({ chat, person }) => ask("PUT", `/${chat.shortId}/draft/files/${crypto.randomUUID()}`, fileForm("c.txt", "c"), person),
      save: ({ chat, person, parts, revision }) =>
        ask("PUT", `/${chat.shortId}/draft`, { expectedRevision: revision, content: [...parts].reverse().slice(1) }, person),
      send: ({ chat, person, revision }) =>
        ask("POST", `/${chat.shortId}/turns`, { key: crypto.randomUUID(), draftRevision: revision, queue: true }, person),
      "take back": ({ chat, person, queued }) => ask("POST", `/${chat.shortId}/queue/${queued}/take-back`, undefined, person),
      cleanup: () => pruneDraftFiles(),
      "end of the chat": ({ chat }) => sql`DELETE FROM ai.conversations WHERE id = ${chat.id}::uuid`,
      "end of the person": ({ person }) =>
        sql.begin(async (tx) => {
          await tx`SELECT auth.lock_chats_before_end(${person}::uuid, NULL::uuid)`;
          await tx`DELETE FROM auth.users WHERE id = ${person}::uuid`;
        }),
    };
    const names = Object.keys(actions);
    const pairs = names.flatMap((first) => names.filter((second) => second !== first).map((second) => [first, second] as const));
    const failed: string[] = [];
    const play = async ([first, second]: readonly [string, string]) => {
      const now = await scene();
      const results = await Promise.allSettled([actions[first]!(now), actions[second]!(now)]);
      for (const [index, result] of results.entries()) {
        const status = result.status === "fulfilled" ? (result.value as { status?: number } | undefined)?.status : undefined;
        if (result.status === "rejected" || (status ?? 200) >= 500)
          failed.push(
            `${first} + ${second}: ${[first, second][index]} ${result.status === "rejected" ? result.reason : JSON.stringify(result.value)}`,
          );
      }
    };
    for (let index = 0; index < pairs.length; index += 4) await Promise.all(pairs.slice(index, index + 4).map(play));
    expect(failed).toEqual([]);
  }, 60_000);
});
