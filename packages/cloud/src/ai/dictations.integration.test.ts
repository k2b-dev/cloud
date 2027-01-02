import { afterAll, beforeAll, expect, test } from "bun:test";
import { inLockOrder } from "../../../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { deletePerson } from "../services/account-lifecycle/delete-person";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat, inBrowser } from "./agents/chat-access.test-fixture";
import { aiConversationFileBytes, aiConversationStoredBytes } from "./conversation-storage";
import { processAiDictation, sweepAiDictations } from "./dictation-runtime";
import { aiDictations, aiRecordings } from "./dictations";
import { allowAudioModel, record as recordIn, spoken } from "./dictations.test-fixture";
import { migrateRecordings } from "./dictations-migrate";
import { aiFileStore } from "./files-store";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT } from "./limits";
import { AiMessageDraftError } from "./message-drafts";
import { aiConversations } from "./store";

if (testInfra.database) {
  const database = await useMigratedDatabase("ai_recordings");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}

const MODEL = "mock-recordings";
const SIZE = spoken().byteLength;
const never = new AbortController().signal;
const says = (text: string) => async () => ({ text, modelId: MODEL });
type Recorded = Awaited<ReturnType<typeof recordIn>>;
/** Why somebody gets nothing, or null. */
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof AiMessageDraftError ? error.reason : String(error)),
  );

suiteFor("database")("a recording belongs to the person who spoke", () => {
  const agents = prepareAgents();
  let anna: string;
  let ben: string;
  beforeAll(async () => {
    [anna, ben] = [await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
    await allowAudioModel(MODEL);
  }, 60_000);

  const newChat = (userId = anna) => addChat({ userId });
  /** A chat of a shared agent, which nobody of them started. */
  const sharedChat = async (...people: string[]) => {
    const team = await agents.addTeam({ grants: people.map((userId) => ({ principal: { type: "user", userId }, level: "read" })) });
    return { team, chat: await addChat({ agentId: team.id }) };
  };
  const leave = (teamId: string, userId: string) =>
    sql`DELETE FROM auth.access WHERE user_id = ${userId}::uuid AND id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${teamId}::uuid)`;
  const record = (chat: string, person = anna, more: { mark?: number; done?: string } = {}) =>
    recordIn(chat, person, { modelId: MODEL, ...more });
  const rowOf = async ({ rowId }: Recorded) => {
    const [row] = await sql<{ status: string; disposition: string; error_code: string | null; result: string | null; sound: boolean }[]>`
      SELECT status, disposition, error_code, result, source_bytes IS NOT NULL AS sound FROM ai.dictations WHERE id = ${rowId}::uuid`;
    return row ? { ...row } : null;
  };
  const filesOf = (conversationId: string) => aiFileStore.list({ conversationId });

  test("the sound is no file of the chat; the person lists, reads and deletes it, also after the text was inserted", async () => {
    const chat = await newChat();
    const recorded = await record(chat);
    expect(await filesOf(chat)).toEqual([]);
    const listed = [
      { id: recorded.id, name: `dictation-${recorded.id}.wav`, mediaType: "audio/wav", size: SIZE, recordedAt: recorded.createdAt },
    ];
    expect(await aiRecordings.list(recorded)).toEqual(listed);
    await processAiDictation(recorded.rowId, never, async (request) => {
      expect(new Uint8Array(await request.file.arrayBuffer())).toEqual(spoken());
      expect(request.model).toEqual({ id: MODEL });
      return { text: "Das Memo", modelId: MODEL };
    });
    expect((await aiDictations.get(recorded))?.text).toBe("Das Memo");
    await expect(aiDictations.apply({ ...recorded, content: [], expectedRevision: 1 })).rejects.toThrow();
    const applied = await aiDictations.apply({ ...recorded, content: [{ type: "text", text: "Prompt" }], expectedRevision: 0 });
    expect(applied.draft?.content).toEqual([{ type: "text", text: "Prompt\n\nDas Memo" }]);
    expect(await aiDictations.apply({ ...recorded, content: [], expectedRevision: 0 })).toEqual({ disposition: "applied", draft: null });
    expect((await aiDictations.list(recorded)).items).toEqual([]);

    expect(await aiRecordings.list(recorded)).toEqual(listed);
    expect((await aiRecordings.read(recorded))?.bytes).toEqual(spoken());
    expect(await aiRecordings.remove(recorded)).toBe(true);
    expect(await aiRecordings.remove(recorded)).toBe(false);
    expect([await aiRecordings.list(recorded), await aiRecordings.read(recorded)]).toEqual([[], null]);
    expect(await aiConversationStoredBytes(sql, chat)).toBe(0);
  });

  test("the limit counts a recording once on its whole way, and only the files of the chat show to everybody", async () => {
    const chat = await newChat();
    await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin)
      VALUES (${chat}::uuid, '/full.bin', ''::bytea, 'application/octet-stream', ${AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - SIZE}, 'user')`;
    const recorded = await record(chat);
    const counted = async () => [await aiConversationStoredBytes(sql, chat), await aiConversationFileBytes(sql, chat)];
    const full = [AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT, AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - SIZE];
    expect(await counted()).toEqual(full);
    await processAiDictation(recorded.rowId, never, says("Memo"));
    expect(await counted()).toEqual(full);
    await aiDictations.apply({ ...recorded, content: [], expectedRevision: 0 });
    expect(await counted()).toEqual(full);
    await expect(record(chat)).rejects.toThrow("storage limit");
    const text = { conversationId: chat, path: "/more.txt", bytes: new Uint8Array(1), mediaType: "text/plain" };
    await expect(aiFileStore.createUserUpload(text)).rejects.toThrow("storage limit");
    await aiRecordings.remove(recorded);
    expect((await aiFileStore.createUserUpload(text)).path).toBe("/more.txt");
  });

  test("the same upload again is the same recording, and another sound under its key is refused", async () => {
    const chat = await newChat();
    const input = { authority: await inBrowser(anna), conversationId: chat, operationId: crypto.randomUUID(), bytes: spoken() };
    const unused = async () => {
      throw new Error("Changed config must not affect retry");
    };
    await expect(aiDictations.start({ ...input, resolveModel: unused })).rejects.toThrow("Changed config");
    const recorded = await record(chat);
    const again = { ...input, operationId: recorded.operationId, resolveModel: unused };
    expect((await aiDictations.start(again)).id).toBe(recorded.id);
    await expect(aiDictations.start({ ...again, bytes: spoken(1) })).rejects.toThrow("different audio");
    expect(await aiRecordings.list(recorded)).toHaveLength(1);
  });

  test("an open recording blocks only the input of its person", async () => {
    const { chat } = await sharedChat(anna, ben);
    const first = await record(chat);
    await expect(record(chat)).rejects.toThrow("Finish or discard");
    const other = await record(chat, ben, { mark: 1 });
    // Neither finds the recording of the other, by any way.
    for (const [mine, theirs] of [
      [first, other],
      [other, first],
    ] as const) {
      const foreign = { ...theirs, authority: mine.authority };
      expect((await aiDictations.list(mine)).items.map((item) => item.id)).toEqual([mine.id]);
      expect((await aiRecordings.list(mine)).map((item) => item.id)).toEqual([mine.id]);
      expect([await aiDictations.get(foreign), await aiRecordings.read(foreign), await aiRecordings.remove(foreign)]).toEqual([
        null,
        null,
        false,
      ]);
      const before = await rowOf(theirs);
      await aiDictations.discard(foreign);
      await aiDictations.discardOperation(foreign);
      await aiDictations.retry(foreign);
      await expect(aiDictations.apply({ ...foreign, content: [], expectedRevision: 0 })).rejects.toThrow("unavailable");
      expect(await rowOf(theirs)).toEqual(before);
    }
    await aiDictations.discard(first);
    const second = await record(chat);
    expect((await aiRecordings.list(first)).map((item) => item.id)).toEqual([second.id, first.id]);
  });

  test("a discarded recording stays to listen to, and nothing makes a text from it any more", async () => {
    const chat = await newChat();
    const recorded = await record(chat);
    await processAiDictation(recorded.rowId, never, async () => {
      await aiDictations.discard(recorded);
      return { text: "Too late", modelId: MODEL };
    });
    expect(await rowOf(recorded)).toEqual({ status: "canceled", disposition: "discarded", error_code: null, result: null, sound: true });
    expect(await aiDictations.apply({ ...recorded, content: [], expectedRevision: 0 })).toEqual({ disposition: "discarded", draft: null });
    expect((await aiRecordings.read(recorded))?.bytes).toEqual(spoken());
  });

  test("a sound that is deleted while its text is made still becomes the text, and is gone afterwards", async () => {
    const chat = await newChat();
    const recorded = await record(chat);
    await processAiDictation(recorded.rowId, never, async () => {
      expect(await aiRecordings.remove(recorded)).toBe(true);
      expect(await aiRecordings.list(recorded)).toEqual([]);
      return { text: "Memo", modelId: MODEL };
    });
    expect(await rowOf(recorded)).toMatchObject({ status: "succeeded", result: "Memo", sound: false });
    const discarded = await record(await newChat());
    await aiRecordings.remove(discarded);
    await aiDictations.discardOperation(discarded);
    expect(await rowOf(discarded)).toMatchObject({ disposition: "discarded", sound: false });
  });

  test("discard before start fences a delayed upload", async () => {
    const input = { authority: await inBrowser(anna), conversationId: await newChat(), operationId: crypto.randomUUID() };
    const start = () => aiDictations.start({ ...input, bytes: spoken(), resolveModel: () => Promise.reject(new Error("Not reached")) });
    expect(await aiDictations.discardOperation(input)).toEqual({ disposition: "discarded" });
    expect(await aiDictations.discardOperation(input)).toEqual({ disposition: "discarded" });
    await expect(start()).rejects.toThrow("discarded");
    expect([(await aiDictations.list(input)).items, await aiRecordings.list(input)]).toEqual([[], []]);
    expect(await refusal(aiDictations.discardOperation({ ...input, authority: await inBrowser(ben) }))).toBe("not_found");
  });

  test("inserting and discarding at the same moment never lose an inserted text", async () => {
    const recorded = await record(await newChat(), anna, { done: "Saved words" });
    const [applied] = await Promise.all([
      aiDictations.apply({ ...recorded, expectedRevision: 0, content: [] }),
      aiDictations.discardOperation(recorded),
    ]);
    expect((await aiDictations.get(recorded))?.disposition).toBe(applied.disposition);
    if (applied.disposition === "applied") {
      expect(await aiDictations.discardOperation(recorded)).toEqual({ disposition: "applied" });
      expect(applied.draft?.content).toEqual([{ type: "text", text: "Saved words" }]);
    } else expect(applied.draft).toBeNull();
  });

  test("an expired worker is replaced, and a doubled delivery asks the provider once", async () => {
    const recorded = await record(await newChat());
    await sql`UPDATE ai.dictations SET status = 'running', attempts = 1, lease_token = ${crypto.randomUUID()}, lease_until = now() - interval '1 minute'
      WHERE id = ${recorded.rowId}`;
    let calls = 0;
    const run = async () => {
      calls++;
      await Bun.sleep(50);
      return { text: "Recovered", modelId: MODEL };
    };
    await Promise.all([processAiDictation(recorded.rowId, never, run), processAiDictation(recorded.rowId, never, run)]);
    expect(calls).toBe(1);
    expect(await rowOf(recorded)).toMatchObject({ status: "succeeded", result: "Recovered", sound: true });
  });

  test("the recovery gives up a recording after its last attempt and waits for none that somebody holds", async () => {
    const [held, free] = [await record(await newChat()), await record(await newChat())];
    await sql`UPDATE ai.dictations SET attempts = 3 WHERE id IN (${held.rowId}, ${free.rowId})`;
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM ai.dictations WHERE id = ${held.rowId} FOR UPDATE`;
      // The queue is not connected here. It comes after the update.
      await sweepAiDictations().catch(() => undefined);
      expect([(await rowOf(held))?.status, (await rowOf(free))?.status]).toEqual(["queued", "failed"]);
    });
  });

  const lost = { status: "failed", disposition: "pending", error_code: "transcription_chat_unavailable", result: null, sound: true };
  test("no text arrives for a person who lost the right to write, before the work or during it, and it can come later", async () => {
    for (const moment of ["before", "during"] as const) {
      const { team, chat } = await sharedChat(anna, ben);
      const recorded = await record(chat);
      let asked = false;
      if (moment === "before") await leave(team.id, anna);
      await processAiDictation(recorded.rowId, never, async () => {
        asked = true;
        await leave(team.id, anna);
        return { text: "Too late", modelId: MODEL };
      });
      expect([moment, asked]).toEqual([moment, moment === "during"]);
      expect(await rowOf(recorded)).toEqual(lost);
      // She finds nothing of it any more, and Ben never does.
      expect(await refusal(aiRecordings.list(recorded))).toBe("not_found");
      expect(await refusal(aiDictations.retry(recorded))).toBe("not_found");
      expect(await aiRecordings.list({ ...recorded, authority: await inBrowser(ben) })).toEqual([]);

      await sql`WITH entry AS (INSERT INTO auth.access (user_id, permission) VALUES (${anna}::uuid, 'read') RETURNING id)
        INSERT INTO ai.agent_access (agent_id, access_id, short_id) SELECT ${team.id}::uuid, id, ${recorded.id} FROM entry`;
      await aiDictations.retry(recorded);
      await processAiDictation(recorded.rowId, never, says("Back again"));
      expect(await rowOf(recorded)).toMatchObject({ status: "succeeded", result: "Back again", error_code: null });
    }
  });

  test("two people speak at the same time in the chat of a team: who loses it meanwhile sends nothing, and the other goes on", async () => {
    const { team, chat } = await sharedChat(anna, ben);
    // Anna's words are on their way while Ben still speaks: his sound is only in his browser.
    const annas = await record(chat);
    const transcribed = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const work = processAiDictation(annas.rowId, never, async () => {
      reached.resolve();
      await transcribed.promise;
      return { text: "Words of Anna", modelId: MODEL };
    });
    await reached.promise;

    // Both at one moment: his upload waits for the chat, and his access ends before it goes on.
    let upload!: Promise<string | null>;
    await sql.begin(async (tx) => {
      const [self] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid FOR UPDATE`;
      upload = refusal(record(chat, ben, { mark: 1 }));
      const waits = () => sql`SELECT 1 FROM pg_stat_activity WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
      for (const deadline = Date.now() + 10_000; !(await waits()).length; await Bun.sleep(10))
        if (Date.now() > deadline) throw new Error("The upload does not wait for the chat");
      await leave(team.id, ben);
    });
    expect(await upload).toBe("not_found");
    // Again, as a page does that got no answer.
    expect(await refusal(record(chat, ben, { mark: 1 }))).toBe("not_found");

    transcribed.resolve();
    await work;
    const applied = await aiDictations.apply({ ...annas, content: [], expectedRevision: 0 });
    expect(applied.draft?.content).toEqual([{ type: "text", text: "Words of Anna" }]);
    const left = await sql<{ user_id: string }[]>`
      SELECT user_id FROM ai.dictations WHERE conversation_id = ${chat}::uuid
      UNION ALL SELECT user_id FROM ai.message_drafts WHERE conversation_id = ${chat}::uuid`;
    expect(left.map(({ user_id }) => user_id)).toEqual([anna, anna]);
    expect(await filesOf(chat)).toEqual([]);
  });

  test("a locked person gets no text, and an archived chat neither", async () => {
    const dora = await agents.addPerson("Dora Example");
    const expired = await record(await newChat(dora), dora);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${dora}::uuid`;
    const archived = await record(await newChat());
    await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${archived.conversationId}::uuid`;
    for (const recorded of [expired, archived]) {
      await processAiDictation(recorded.rowId, never, says("Nobody reads this"));
      expect(await rowOf(recorded)).toEqual(lost);
    }
  });

  test("in a private chat the text arrives, although the worker is not the person", async () => {
    const support = await agents.addPrivateChats({ grants: [{ principal: { type: "user", userId: anna }, level: "read" }] });
    const recorded = await record(await addChat({ agentId: support.id, privateTo: anna }));
    await processAiDictation(recorded.rowId, never, says("Private words"));
    expect(await rowOf(recorded)).toMatchObject({ status: "succeeded", result: "Private words" });
  });

  test("a recording from before the update is still worked on, inserted and found among the files of the chat", async () => {
    const chat = await newChat();
    const recorded = await record(chat);
    // The release before this one put the sound among the files and kept a copy for the work.
    await sql`UPDATE ai.dictations SET keeps_sound = false WHERE id = ${recorded.rowId}`;
    await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, dictation_recorded_at)
      SELECT conversation_id, source_path, source_bytes, media_type, ${SIZE}, 'user', created_at FROM ai.dictations WHERE id = ${recorded.rowId}`;
    expect([await aiRecordings.list(recorded), await aiRecordings.read(recorded), await aiRecordings.remove(recorded)]).toEqual([
      [],
      null,
      false,
    ]);
    await processAiDictation(recorded.rowId, never, says("Older words"));
    expect(await rowOf(recorded)).toMatchObject({ status: "succeeded", sound: false });
    const applied = await aiDictations.apply({ ...recorded, content: [], expectedRevision: 0 });
    expect(applied.draft?.content).toEqual([{ type: "text", text: "Older words" }]);
    const [file] = await filesOf(chat);
    expect(file).toMatchObject({ path: `/dictation-${recorded.id}.wav`, dictationRecordedAt: recorded.createdAt });
    expect(await aiConversationStoredBytes(sql, chat)).toBe(SIZE);
  });

  /** What the start of cloud-v0.103.0 does to the triggers. */
  const startOlderCore = () =>
    sql`DROP TRIGGER IF EXISTS ai_live_dictations_changed ON ai.dictations;
      DROP TRIGGER IF EXISTS ai_live_dictations_state_changed ON ai.dictations;
      CREATE TRIGGER ai_live_dictations_changed AFTER INSERT OR DELETE ON ai.dictations
        FOR EACH ROW EXECUTE FUNCTION ai.live_conversation_child_changed('conversation-dictations');
      CREATE TRIGGER ai_live_dictations_state_changed AFTER UPDATE ON ai.dictations
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.disposition IS DISTINCT FROM NEW.disposition)
        EXECUTE FUNCTION ai.live_conversation_child_changed('conversation-dictations')`.simple();
  // The SQL of cloud-v0.103.0. Its worker looks for waiting recordings by itself, so nobody has to do anything for the first one.
  const olderCore: Record<string, (recorded: Recorded) => Promise<unknown>> = {
    "makes the text": async ({ rowId }) => {
      const token = crypto.randomUUID();
      await sql`UPDATE ai.dictations SET status = 'running', lease_token = ${token}, lease_until = now() + interval '45 seconds',
        attempts = attempts + 1, updated_at = now() WHERE id = ${rowId} AND disposition = 'pending' AND source_bytes IS NOT NULL`;
      await sql`UPDATE ai.dictations SET status = 'succeeded', result = ${"Memo"}, source_bytes = NULL, lease_token = NULL, lease_until = NULL,
        error_code = NULL, updated_at = now() WHERE id = ${rowId} AND lease_token = ${token} AND status = 'running' AND disposition = 'pending'`;
    },
    "discards the recording": ({ conversationId, id }) =>
      sql`UPDATE ai.dictations SET disposition = 'discarded', status = CASE WHEN status IN ('queued', 'running') THEN 'canceled' ELSE status END,
        source_bytes = NULL, lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE conversation_id = ${conversationId} AND user_id = ${anna} AND short_id = ${id} AND disposition = 'pending'`,
    "discards the upload": ({ conversationId, operationId }) =>
      sql`UPDATE ai.dictations SET disposition = 'discarded', status = 'canceled',
        source_bytes = NULL, lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE conversation_id = ${conversationId} AND user_id = ${anna} AND operation_id = ${operationId} AND disposition = 'pending'`,
  };
  for (const [what, run] of Object.entries(olderCore))
    test(`an older Core that runs by mistake ${what}: the sound of a new recording stays until the person deletes it`, async () => {
      const [kept, deleted, former] = [await record(await newChat()), await record(await newChat()), await record(await newChat())];
      await aiRecordings.remove(deleted);
      await sql`UPDATE ai.dictations SET keeps_sound = false WHERE id = ${former.rowId}`;
      await startOlderCore();
      for (const recorded of [kept, deleted, former]) {
        await run(recorded);
        expect((await rowOf(recorded))?.status).toBe(what === "makes the text" ? "succeeded" : "canceled");
      }
      await migrateRecordings(sql);
      expect(await aiRecordings.list(kept)).toMatchObject([{ id: kept.id, size: SIZE }]);
      expect((await aiRecordings.read(kept))?.bytes).toEqual(spoken());
      // What the person deleted goes, and so does the copy of a recording from before the update.
      expect([await rowOf(deleted), await rowOf(former)]).toMatchObject([{ sound: false }, { sound: false }]);
      expect(await aiRecordings.remove(kept)).toBe(true);
      expect(await rowOf(kept)).toMatchObject({ sound: false });
    });

  test("such an older file keeps what it is through a rename, a copy and the files of a turn; an uploaded sound is none", async () => {
    const input = { conversationId: await newChat() };
    const recordedAt = "2026-11-02T09:00:00.000Z";
    await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, dictation_recorded_at)
      VALUES (${input.conversationId}::uuid, '/dictation-old.wav', ${spoken()}, 'audio/wav', ${SIZE}, 'user', ${recordedAt})`;
    const upload = await aiFileStore.createUserUpload({ ...input, path: "/manual.m4a", bytes: spoken(), mediaType: "audio/mp4" });
    expect(upload.dictationRecordedAt).toBeUndefined();
    await aiFileStore.rename({ ...input, from: "/dictation-old.wav", to: "/renamed.wav" });
    const file = (await aiFileStore.stat({ ...input, path: "/renamed.wav" }))!;
    expect(file.dictationRecordedAt).toBe(recordedAt);
    await expect(aiFileStore.write({ ...input, path: file.path, bytes: spoken(), origin: "assistant" })).rejects.toThrow(
      "Cannot overwrite",
    );
    const target = await newChat();
    await aiFileStore.copyToConversation({ sourceConversationId: input.conversationId, targetConversationId: target });
    expect((await aiFileStore.stat({ conversationId: target, path: file.path }))?.dictationRecordedAt).toBe(recordedAt);
    const { turn } = await aiConversations.submitChatTurn({
      ...input,
      modelId: "test",
      runConfig: {
        kind: "chat",
        input: "Inspect recording",
        toolSource: { kind: "none" },
        files: { attached: [file], available: [file, upload], total: 2 },
      },
      userMessage: { role: "user", content: ["Inspect recording"] },
    });
    await aiFileStore.write({ ...input, path: file.path, bytes: spoken(1), origin: "user", allowUserOverwrite: true });
    expect((await aiFileStore.stat({ ...input, path: file.path }))?.dictationRecordedAt).toBeUndefined();
    expect((await aiFileStore.readTurnFile({ turnId: turn.id, path: file.path }))?.dictationRecordedAt).toBe(recordedAt);
  });

  const removal = {
    person: ({ person }: Scene) =>
      sql.begin(async (tx) => {
        await tx`SELECT 1 FROM auth.users WHERE id = ${person}::uuid FOR NO KEY UPDATE`;
        await deletePerson(tx, person);
      }),
    chat: ({ recorded }: Scene) => sql`DELETE FROM ai.conversations WHERE id = ${recorded.conversationId}::uuid`,
  };
  type Scene = { person: string; recorded: Recorded };
  /** Every write of a recording: how its recording stands before, and the write. */
  const writes: Record<string, { before: "open" | "done" | "failed" | "discarded"; run: (scene: Scene) => Promise<unknown> }> = {
    "a new recording": { before: "discarded", run: ({ person, recorded }) => record(recorded.conversationId, person, { mark: 1 }) },
    insert: { before: "done", run: ({ recorded }) => aiDictations.apply({ ...recorded, content: [], expectedRevision: 0 }) },
    discard: { before: "done", run: ({ recorded }) => aiDictations.discard(recorded) },
    "discard by operation": { before: "open", run: ({ recorded }) => aiDictations.discardOperation(recorded) },
    "another try": { before: "failed", run: ({ recorded }) => aiDictations.retry(recorded) },
    "delete the sound": { before: "done", run: ({ recorded }) => aiRecordings.remove(recorded) },
  };
  const scene = async (before: string): Promise<Scene> => {
    const person = await agents.addPerson("Example leaving");
    const { chat } = await sharedChat(person, ben);
    const recorded = await record(chat, person, before === "done" ? { done: "Memo" } : {});
    if (before === "failed") await sql`UPDATE ai.dictations SET status = 'failed' WHERE id = ${recorded.rowId}`;
    if (before === "discarded") await aiDictations.discard(recorded);
    return { person, recorded };
  };
  const nothingLeft = async ({ person, recorded }: Scene, what: keyof typeof removal) => {
    const left =
      await sql`SELECT 1 FROM ai.dictations WHERE ${what === "person" ? sql`user_id = ${person}::uuid` : sql`conversation_id = ${recorded.conversationId}::uuid`}`;
    expect(left).toHaveLength(0);
  };
  const held = (now: Scene) => (holder: Awaited<ReturnType<typeof sql.reserve>>) =>
    holder`SELECT 1 FROM ai.dictations WHERE id = ${now.recorded.rowId} FOR UPDATE`;
  for (const what of ["person", "chat"] as const) {
    for (const [name, { before, run }] of Object.entries(writes))
      for (const order of ["first", "last"] as const)
        test(`the ${what} is removed from a shared chat, ${name} comes ${order}: neither blocks the other`, async () => {
          const now = await scene(before);
          const write = () => refusal(run(now));
          const remove = () => removal[what](now).then(() => "removed");
          const [won, second] = await inLockOrder<string | null>(held(now), order === "first" ? [write, remove] : [remove, write]);
          expect([won, second]).toEqual(order === "first" ? [null, "removed"] : ["removed", "not_found"]);
          await nothingLeft(now, what);
        });
    for (const order of ["first", "last"] as const)
      test(`the ${what} is removed from a shared chat, the finished text comes ${order}: neither blocks the other`, async () => {
        const now = await scene("open");
        const transcribed = Promise.withResolvers<void>();
        const reached = Promise.withResolvers<void>();
        const work = processAiDictation(now.recorded.rowId, never, async () => {
          reached.resolve();
          await transcribed.promise;
          return { text: "Memo", modelId: MODEL };
        });
        await reached.promise;
        const finish = async () => {
          transcribed.resolve();
          await work;
        };
        const remove = async () => void (await removal[what](now));
        await inLockOrder(held(now), order === "first" ? [finish, remove] : [remove, finish]);
        await nothingLeft(now, what);
      });
  }

  test("the news of a recording goes only to the key of the person's own sessions", async () => {
    const chat = await newChat();
    const [{ short_id: shortId }] = (await sql<{ short_id: string }[]>`SELECT short_id FROM ai.conversations WHERE id = ${chat}::uuid`) as [
      { short_id: string },
    ];
    const news = async () => {
      const rows = await sql<
        { key: string; data: string }[]
      >`DELETE FROM events.outbox WHERE kind = 'live' AND payload::text LIKE ${`%${shortId}%`}
        RETURNING payload->>'k' AS key, (payload->'d')::text AS data`;
      return rows.map((row) => [row.key, JSON.parse(row.data)]);
    };
    await news();
    const one = [`d:${anna}`, { type: "ai.recordings_changed", conversationId: shortId }];
    const recorded = await record(chat);
    expect(await news()).toEqual([one]);
    await processAiDictation(recorded.rowId, never, says("Memo"));
    // The work begins, and the text is there.
    expect(await news()).toEqual([one, one]);
    await aiRecordings.remove(recorded);
    expect(await news()).toEqual([one]);
    await aiDictations.discard(recorded);
    expect(await news()).toEqual([one]);
    await sql`UPDATE ai.dictations SET updated_at = now(), lease_until = now() WHERE id = ${recorded.rowId}`;
    expect(await news()).toEqual([]);
  });

  test("the triggers stand in the database exactly as the migration writes them, and a second start changes nothing", async () => {
    const definitions = () => sql<
      { id: number; definition: string }[]
    >`SELECT oid::int AS id, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid = 'ai.dictations'::regclass AND NOT tgisinternal ORDER BY tgname`;
    const before = [...(await definitions())];
    const source = (await Bun.file(new URL("./dictations-migrate.ts", import.meta.url)).text()).replace(/" \+\n\s*"/g, "");
    expect(before).toHaveLength(3);
    for (const { definition } of before) expect(source).toContain(definition);
    await migrateRecordings(sql);
    expect([...(await definitions())]).toEqual(before);
    await startOlderCore();
    await migrateRecordings(sql);
    expect((await definitions()).map(({ definition }) => definition)).toEqual(before.map(({ definition }) => definition));
  });
});
