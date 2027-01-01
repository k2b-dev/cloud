// The texts that people had in the input of a chat before the update become their drafts, while a Core of the release before
// can still run. Its writes are the SQL of cloud-v0.102.0. Here because it needs the conversion of Core and the server of the
// drafts. The conversion alone stands in `agent-changeover-message-drafts.integration.test.ts`.

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { decodeContainer } from "../../apps/cloud/services/core/src/jsonb-container";
import { messageDraftsStep } from "../../apps/cloud/services/core/src/migrate/core/agent-changeover-message-drafts";
import { prepareAgents } from "../../packages/cloud/src/ai/agents/agents.test-fixture";
import { inBrowser } from "../../packages/cloud/src/ai/agents/chat-access.test-fixture";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT } from "../../packages/cloud/src/ai/limits";
import { listDraftFiles, readDraftFile } from "../../packages/cloud/src/ai/message-draft-files";
import { readMessageDraft, saveMessageDraft, takeMessageDraft } from "../../packages/cloud/src/ai/message-drafts";
import { attach } from "../../packages/cloud/src/ai/message-drafts.test-fixture";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "../../packages/cloud/src/ai/model-fixture";
import { aiRoutes } from "../../packages/cloud/src/ai/routes";
import * as aiSettings from "../../packages/cloud/src/ai/settings";
import { createAiShortId } from "../../packages/cloud/src/ai/short-id";
import type { AiDraftContentPart } from "../../packages/cloud/src/ai/types";
import { sql } from "../../packages/cloud/src/runtime/clients";
import { settleBackgroundIndexBuilds } from "../../packages/cloud/src/services/concurrent-index";
import { useRegisteredTestApp } from "../../packages/cloud/src/services/identity/application.test-fixture";
import { createTestSession } from "../../packages/cloud/src/services/session/session.test-fixture";
import { inLockOrder } from "../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("chat_drafts_update");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../scripts/fixtures/authorization-preload");

const text = (value: string) => ({ type: "text" as const, text: value });
const quote = (value: string) => ({ type: "quote" as const, messageId: "abc234", from: "user" as const, text: value });
const GAP = text("\n\n");
const KINDS = ["a list", "a list as JSON in a string"] as const;
type Kind = (typeof KINDS)[number];

suiteFor(
  "database",
  "valkey",
  "nats",
)("the texts in the input of a chat during the update", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  let anna: string;
  let authority: Awaited<ReturnType<typeof inBrowser>>;
  beforeAll(async () => {
    anna = await agents.addPerson("Anna Example");
    authority = await inBrowser(anna);
  }, 60_000);
  beforeEach(async () => void (await sql`DELETE FROM ai.conversations`));

  /** A chat as the release before leaves it. The triggers did not exist there, so they stay silent for this row. */
  const addStored = async (content: unknown, revision = 3) => {
    const id = crypto.randomUUID();
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`INSERT INTO ai.conversations (id, short_id, title, created_by_user_id, draft_content, draft_revision, draft_updated_at)
        VALUES (${id}::uuid, ${createAiShortId()}, 'Example', ${anna}::uuid, ${JSON.stringify(content)}::text::jsonb,
          ${revision}, now())`;
    });
    return id;
  };
  const storedAs = (kind: Kind, parts: unknown[]) => (kind === "a list" ? parts : JSON.stringify(parts));
  const convert = () => sql.begin((tx) => messageDraftsStep.run(tx));

  /** What the older Core does. Sending empties the text in the same way as saving an empty one. */
  const older = {
    create: async (parts: unknown[]) => {
      const id = crypto.randomUUID();
      await sql`INSERT INTO ai.conversations (id, short_id, title, created_by_user_id, draft_content, draft_revision, draft_updated_at)
        VALUES (${id}::uuid, ${createAiShortId()}, 'Example', ${anna}::uuid, ${JSON.stringify(parts)}::text::jsonb, 1, now())`;
      return id;
    },
    write: (chat: string, parts: unknown[]) =>
      sql`UPDATE ai.conversations SET draft_content = ${JSON.stringify(parts)}::text::jsonb, draft_revision = draft_revision + 1,
        draft_updated_at = now() WHERE id = ${chat}::uuid`,
    send: (chat: string) =>
      sql`UPDATE ai.conversations SET draft_content = '[]'::jsonb, draft_revision = draft_revision + 1, draft_updated_at = now()
        WHERE id = ${chat}::uuid`,
  };
  const newer = {
    read: (chat: string) => readMessageDraft({ authority, conversationId: chat }),
    write: async (chat: string, content: AiDraftContentPart[], seen?: number) => {
      const expectedRevision = seen ?? (await newer.read(chat)).revision;
      return sql.begin((tx) => saveMessageDraft(tx, { authority, conversationId: chat, expectedRevision, content }));
    },
    send: async (chat: string) => {
      const { revision } = await newer.read(chat);
      await sql.begin(async (tx) => {
        await tx`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid FOR UPDATE`;
        await takeMessageDraft(tx, { authority, conversationId: chat, revision });
      });
    },
  };
  const content = async (chat: string) => (await newer.read(chat)).content;

  // ---- fixed orders
  for (const kind of KINDS) {
    const converted = async (...parts: unknown[]) => {
      const chat = await addStored(storedAs(kind, parts));
      await convert();
      return chat;
    };
    test(`${kind}: the older Core edits or sends the text that was converted`, async () => {
      const edited = await converted(text("draft"));
      await older.write(edited, [text("draft edited")]);
      expect(await newer.read(edited)).toMatchObject({ content: [text("draft edited")], revision: 4 });
      const sent = await converted(text("draft"));
      await older.send(sent);
      expect(await newer.read(sent)).toMatchObject({ content: [], revision: 4 });
    });

    test(`${kind}: the older Core writes while it waits for the end of the conversion`, async () => {
      for (const [write, expected] of [
        [(chat: string) => older.write(chat, [text("draft edited")]), [text("draft edited")]],
        [older.send, []],
      ] as const) {
        const chat = await addStored(storedAs(kind, [text("draft")]));
        await inLockOrder(async (holder) => void (await messageDraftsStep.run(holder)), [async () => void (await write(chat))]);
        expect(await newer.read(chat)).toMatchObject({ content: expected, revision: 4 });
      }
    });

    // Two rules by the versions that do not hold: "equal versions mean that nobody has written here since the conversion".
    test(`${kind}: versions that are equal by chance never cost a text`, async () => {
      const chat = await converted(text("old"));
      await newer.write(chat, [text("mine")]);
      await older.send(chat);
      // A page that is still open knows the version of the older Core, and not the text that is stored here.
      const [{ revision }] = await sql`SELECT draft_revision::int AS revision FROM ai.conversations WHERE id = ${chat}::uuid`;
      await expect(newer.write(chat, [text("typed on the open page")], revision)).rejects.toThrow("conflict");
      await older.write(chat, [text("next")]);
      expect(await content(chat)).toEqual([text("mine"), GAP, text("next")]);
    });
    test(`${kind}: a text that the older Core sends or edits leaves the draft also when something stands beside it`, async () => {
      for (const [beside, sent, edited] of [
        [(old: AiDraftContentPart[]) => [...old, quote("q")], [quote("q")], [text("draft edited"), quote("q")]],
        [(old: AiDraftContentPart[]) => [quote("q"), ...old], [quote("q")], [quote("q"), text("draft edited")]],
        // A message that was taken back from the queue.
        [(old: AiDraftContentPart[]) => [...old, GAP, text("back")], [text("back")], [text("draft edited"), GAP, text("back")]],
        [
          (old: AiDraftContentPart[]) => [text("a"), GAP, ...old, GAP, text("b")],
          [text("a"), GAP, text("b")],
          [text("a"), GAP, text("draft edited"), GAP, text("b")],
        ],
        // Gaps elsewhere are from the person.
        [
          (old: AiDraftContentPart[]) => [GAP, text("a"), GAP, GAP, text("b"), ...old],
          [GAP, text("a"), GAP, GAP, text("b")],
          [GAP, text("a"), GAP, GAP, text("b"), text("draft edited")],
        ],
      ] as const) {
        const first = await converted(text("draft"));
        await newer.write(first, [...beside(await content(first))]);
        await older.send(first);
        expect(await content(first)).toEqual([...sent]);
        const second = await converted(text("draft"));
        await newer.write(second, [...beside(await content(second))]);
        await older.write(second, [text("draft edited")]);
        expect(await content(second)).toEqual([...edited]);
      }
    });
    test(`${kind}: what the older Core saves again and again stays in its place, the last one where the old text stood`, async () => {
      const chat = await converted(text("draft"));
      await newer.write(chat, [text("draft"), GAP, text("draft"), quote("q")]);
      for (const words of ["draft 1", "draft 2", "draft 3"]) {
        await older.write(chat, [text(words)]);
        expect(await content(chat)).toEqual([text("draft"), GAP, text(words), quote("q")]);
      }
    });
    test(`${kind}: a write that only raises the version leaves the text as it is`, async () => {
      const raise = (chat: string) => sql`UPDATE ai.conversations SET draft_revision = draft_revision + 1 WHERE id = ${chat}::uuid`;
      const chat = await converted(text("draft"));
      await raise(chat);
      expect(await content(chat)).toEqual([text("draft")]);
      await newer.write(chat, [text("draft"), quote("q")]);
      await raise(chat);
      expect(await content(chat)).toEqual([text("draft"), quote("q")]);
      const before = await addStored(storedAs(kind, [text("before the conversion")]));
      await raise(before);
      await convert();
      expect(await content(before)).toEqual([text("before the conversion")]);
    });
    test(`${kind}: an upload beside the converted text outlasts what the older Core does, also when the chat needs room`, async () => {
      const chat = await converted(text("draft"));
      const plan = await attach(chat, anna, "plan.txt", "the plan");
      await newer.write(chat, [text("draft"), plan]);
      // The person took this one out again, so it is the one that may go.
      const removed = await attach(chat, anna, "removed.txt", "no longer needed");
      await newer.write(chat, [text("draft"), plan, removed]);
      await newer.write(chat, [text("draft"), plan]);

      await older.write(chat, [text("draft edited")]);
      expect(await content(chat)).toEqual([text("draft edited"), plan]);
      await older.send(chat);
      expect(await content(chat)).toEqual([plan]);

      // The chat is full to the last byte, and the next file is as large as the removed one.
      const rest = AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT - plan.size - removed.size;
      await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin)
        VALUES (${chat}::uuid, '/large.bin', '', 'application/octet-stream', ${rest}, 'user')`;
      const owner = { conversationId: chat, userId: anna };
      const stored = async () => (await listDraftFiles(owner)).map((file) => file.id);
      expect(await stored()).toEqual([plan.id, removed.id]);
      const next = await attach(chat, anna, "next.txt", "x".repeat(removed.size));
      expect(await stored()).toEqual([plan.id, next.id]);
      expect(await content(chat)).toEqual([plan]);
      expect(new TextDecoder().decode((await readDraftFile(owner, plan.id))?.bytes)).toBe("the plan");
    });
    test(`${kind}: only the whole old text goes, once, and never what the person made of it`, async () => {
      const twice = await converted(text("same"));
      await newer.write(twice, [text("same"), quote("q"), text("same")]);
      await older.send(twice);
      expect(await content(twice)).toEqual([text("same"), quote("q")]);

      const sentHere = await converted(text("draft"));
      await newer.send(sentHere);
      await newer.write(sentHere, [text("new thought")]);
      await older.send(sentHere);
      expect(await content(sentHere)).toEqual([text("new thought")]);

      // The person took the quote out, so the old parts no longer stand in a row.
      const partOf = await converted(text("words"), quote("q"));
      await newer.write(partOf, [text("words")]);
      await older.send(partOf);
      expect(await content(partOf)).toEqual([text("words")]);
    });
  }

  test("the trigger reads a string as the conversion did, and refuses the same ones without an error", async () => {
    const readable = [
      String.raw`[{"type":"quote","type":"text","text":"first","text":"second"}]`,
      String.raw`[{"type":"text","text":"caf\u00e9 \/ \"x\" \\u0000 \t"}]`,
      String.raw`[{"type":"text","text":"\ud83d\ude00"}]`,
      JSON.stringify([text("\u{1F600}")]),
      String.raw`[{"type":"file","path":"/a.txt","mediaType":"text/plain","size":1.0,"version":2e0}]`,
      ` [ { "text" : "spaces" , "type" : "text" } ] `,
    ];
    const refused = [
      "",
      "no JSON",
      '[{"type":"text","text":"cut',
      "null",
      "7",
      '{"type":"text","text":"no list"}',
      JSON.stringify(JSON.stringify([text("two strings deep")])),
      String.raw`[{"type":"text","text":"NUL \u0000"}]`,
      String.raw`[{"type":"text","text":"half \ud83d"}]`,
      String.raw`[{"type":"text","text":"half \ude00"}]`,
    ];
    for (const string of [...readable, ...refused]) {
      const parts = decodeContainer(string, "array") as AiDraftContentPart[] | null;
      expect(parts !== null, string).toBe(readable.includes(string));
      const chat = await addStored(string);
      await convert();
      expect(await content(chat), string).toEqual(parts ?? []);
      await sql`UPDATE ai.message_drafts SET content = content || ${JSON.stringify([quote("q")])}::text::jsonb, revision = revision + 1
        WHERE conversation_id = ${chat}::uuid`;
      await older.write(chat, [text("edited")]);
      expect(await content(chat), string).toEqual(parts ? [text("edited"), quote("q")] : [quote("q"), GAP, text("edited")]);
    }
  });

  // ---- random orders
  /** A text or a quote. Every word is unique, so each one is in the draft once or not at all. */
  type Entry = AiDraftContentPart[];
  /** What must hold, without any knowledge of how the trigger finds a text. `old` is what the older Core shows. */
  type Model = { chat: string; draft: Entry[]; old: Entry | null; carried: boolean };
  const isGap = (part: AiDraftContentPart) => part.type === "text" && part.text === "\n\n";
  /** As a page joins them: an empty line stands between two texts. */
  const compose = (entries: Entry[]) =>
    entries.reduce<AiDraftContentPart[]>(
      (all, entry) => [...all, ...(all.at(-1)?.type === "text" && entry[0]!.type === "text" ? [GAP] : []), ...entry],
      [],
    );

  const playSequence = async (kind: Kind, seed: number) => {
    let state = seed * 7919 + 1;
    const below = (limit: number) => {
      state = (state * 48271) % 2147483647;
      return state % limit;
    };
    let words = 0;
    const word = () => `w${++words}.`;
    /** Two of five texts have a quote in the middle, and so more than one part. */
    const newText = (): Entry => (below(5) < 2 ? [text(word()), quote(word()), text(word())] : [text(word())]);
    const steps: string[] = [];
    const versions = new Map<string, { content: string; revision: number }>();

    const olderStep = async (model: Model) => {
      const at = model.old ? model.draft.indexOf(model.old) : -1;
      const next = model.old && below(3) === 0 ? null : newText();
      steps.push(`older ${next ? "writes" : "sends"} in ${model.chat.slice(0, 4)}`);
      // The model changes before the write, because a step during the conversion ends later.
      if (at >= 0) model.draft.splice(at, 1, ...(next ? [next] : []));
      else if (next) model.draft.push(next);
      model.old = next;
      model.carried = true;
      await (next ? older.write(model.chat, next) : older.send(model.chat));
    };
    const newerStep = async (model: Model) => {
      const action = (["behind", "quote behind", "in front", "quote in front", "change", "replace", "empty", "send"] as const)[below(8)]!;
      const some = below(Math.max(model.draft.length, 1));
      if (action === "send" && !model.draft.length) return;
      steps.push(`newer ${action} in ${model.chat.slice(0, 4)}`);
      if (action === "behind") model.draft.push(newText());
      if (action === "quote behind") model.draft.push([quote(word())]);
      if (action === "in front") model.draft.unshift(newText());
      if (action === "quote in front") model.draft.unshift([quote(word())]);
      // The person changes one part of a text, which is theirs from then on.
      if (action === "change" && model.draft[some]) model.draft[some] = [text(word()), ...model.draft[some].slice(1)];
      if (action === "replace") model.draft = [newText()];
      if (action === "empty" || action === "send") model.draft = [];
      model.carried = true;
      if (action === "send") await newer.send(model.chat);
      else await newer.write(model.chat, compose(model.draft));
    };
    const check = async (model: Model, isConverted: boolean) => {
      const played = `${kind}, seed ${seed}:\n${steps.join("\n")}`;
      const [row] = await sql<{ content: AiDraftContentPart[]; revision: number; old_revision: number; old: unknown }[]>`
        SELECT draft.content, draft.revision::int, chat.draft_revision::int AS old_revision, chat.draft_content AS old
        FROM ai.conversations chat LEFT JOIN ai.message_drafts draft ON draft.conversation_id = chat.id WHERE chat.id = ${model.chat}::uuid`;
      if (!isConverted && !model.carried) return expect(row!.content, played).toBeNull();
      const parts = row!.content ?? [];
      expect(
        parts.filter((part) => !isGap(part)),
        played,
      ).toEqual(model.draft.flat());
      expect(
        parts.some((part, at) => isGap(part) && (at === 0 || at === parts.length - 1 || isGap(parts[at + 1]!))),
        played,
      ).toBe(false);
      if (!row!.content) return;
      // Whoever asks both servers by turns meets one version only with one text.
      const old = typeof row!.old === "string" ? JSON.parse(row!.old) : row!.old;
      expect(row!.revision, played).toBeGreaterThanOrEqual(row!.old_revision);
      if (row!.revision === row!.old_revision) expect(parts, played).toEqual(old);
      const before = versions.get(model.chat);
      const now = { content: JSON.stringify(parts), revision: row!.revision };
      if (before && before.content !== now.content) expect(now.revision, played).toBeGreaterThan(before.revision);
      versions.set(model.chat, now);
    };

    const models: Model[] = [];
    for (let chat = 0; chat < 3; chat++) {
      const stored = newText();
      models.push({ chat: await addStored(storedAs(kind, stored)), draft: [stored], old: stored, carried: false });
    }
    models.push({ chat: await addStored([], 0), draft: [], old: null, carried: true });
    models.push({ chat: await addStored(storedAs(kind, []), 5), draft: [], old: null, carried: false });
    const step = async () => {
      if (below(12) === 0) {
        const created = newText();
        steps.push("older creates a chat");
        models.push({ chat: await older.create(created), draft: [created], old: created, carried: true });
        return;
      }
      const model = models[below(models.length)]!;
      // Core answers nobody before its conversion, so the new server knows only what the trigger has carried over by then.
      await (below(2) && (model.carried || isConverted) ? newerStep(model) : olderStep(model));
    };
    let isConverted = false;
    const checkAll = async () => {
      for (const model of models) await check(model, isConverted);
    };
    for (let number = 0; number < 4; number++) {
      await step();
      await checkAll();
    }
    steps.push("the conversion begins");
    const during = models.filter(() => below(2));
    await inLockOrder(
      async (holder) => void (await messageDraftsStep.run(holder)),
      during.map((model) => () => (below(2) && model.carried ? newerStep(model) : olderStep(model))),
    );
    steps.push("the conversion ends");
    isConverted = true;
    await checkAll();
    for (let number = 0; number < 20; number++) {
      await step();
      await checkAll();
    }
  };
  for (const kind of KINDS)
    test(`random orders from ${kind}: each text is in the draft once, and none that was sent`, async () => {
      for (let seed = 1; seed <= 15; seed++) await playSequence(kind, seed);
    }, 120_000);

  // ---- a page that was open before the update
  /** Calls the server as the page of this chat does. It answers with the status. */
  const onPage = async (chat: string, use: (ask: (method: string, path: string, body: unknown) => Promise<number>) => Promise<void>) => {
    const settings = spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
      aiSettingsFixture({
        profiles: [aiModelFixture({ id: "mock-update", modelId: "mock-update", providerId: "mock-update", model: "mock-update" })],
        assignments: [aiAssignmentFixture("balanced", "mock-update")],
      }),
    );
    try {
      await sql`INSERT INTO ai.model_access_resources (model_id) VALUES ('mock-update') ON CONFLICT DO NOTHING`;
      await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
        INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-update', id FROM entry`;
      const token = await createTestSession(anna);
      const [{ short_id: shortId }] = await sql`SELECT short_id FROM ai.conversations WHERE id = ${chat}::uuid`;
      await use(async (method, path, body) => {
        const response = await aiRoutes.request(`/conversations/${shortId}${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return response.status;
      });
    } finally {
      settings.mockRestore();
    }
  };
  const sentMessages = async (chat: string) =>
    (
      await sql<{ words: string }[]>`SELECT message::text AS words FROM ai.messages
        WHERE conversation_id = ${chat}::uuid AND role = 'user'`
    ).map((row) => row.words);

  for (const kind of KINDS) {
    test(`${kind}: a page that opened the chat before the update saves and sends with the version it knows`, async () => {
      const chat = await addStored(storedAs(kind, [text("Quote for linen")]), 7);
      await onPage(chat, async (ask) => {
        const save = () => ask("PUT", "/draft", { expectedRevision: 7, content: [text("Quote for linen and wool")] });
        // Without the conversion, its version fits nothing.
        expect(await save()).toBe(409);
        await convert();
        expect(await save()).toBe(200);
        expect(await ask("POST", "/turns", { draftRevision: 8, clientToolIds: [] })).toBe(201);
      });
      expect(await newer.read(chat)).toMatchObject({ content: [], revision: 9 });
      const sent = await sentMessages(chat);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("Quote for linen and wool");
    });

    test(`${kind}: a converted draft is sent with exactly the file of the chat that it names`, async () => {
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x0a]);
      const plan = { type: "file", path: "/plan.pdf", mediaType: "application/pdf", size: bytes.byteLength, version: 1 };
      const chat = await addStored(storedAs(kind, [text("Please check"), plan]));
      // The older Core put an upload into the chat at once. The second file is there too, and the draft does not name it.
      for (const [path, stored] of [
        [plan.path, bytes],
        ["/other.pdf", new Uint8Array([1, 2, 3])],
      ] as const)
        await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
          VALUES (${chat}::uuid, ${path}, ${stored}, 'application/pdf', ${stored.byteLength}, 'user', now())`;
      await convert();
      await onPage(chat, async (ask) => {
        expect(await ask("POST", "/turns", { draftRevision: 3, clientToolIds: [] })).toBe(201);
      });
      expect(await content(chat)).toEqual([]);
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
