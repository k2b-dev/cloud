import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import type { SQL } from "bun";
import { prepareAgents } from "../../../../../../../scripts/fixtures/agents";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { AGENT_CHANGEOVER_STEPS, migrate } from "./agent-changeover";
import { messageDraftsStep } from "./agent-changeover-message-drafts";

const SAVED = "2026-05-04T10:20:30.123Z";
const text = (value: string) => [{ type: "text", text: value }];

databaseSuite()("the conversion gives the text of each chat to its person", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_changeover_drafts");
  }, 60_000);
  beforeEach(async () => {
    await agents.cleanUp();
    await sql`DELETE FROM ai.agent_changeover`;
    await sql`DELETE FROM ai.conversations`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  let count = 0;
  /** A chat as the newest release leaves it. Its triggers did not exist there, so they stay silent for this row. */
  const addChat = async (owner: { user?: string; account?: string }, draft: { content: unknown; revision: number; archived?: true }) => {
    const id = crypto.randomUUID();
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`INSERT INTO ai.conversations (id, short_id, title, created_by_user_id, created_by_service_account_id, archived_at,
          draft_content, draft_revision, draft_updated_at)
        VALUES (${id}::uuid, ${`old-${++count}`}, 'Example', ${owner.user ?? null}::uuid, ${owner.account ?? null}::uuid,
          ${draft.archived ? "2026-06-01T00:00:00Z" : null}::timestamptz, ${JSON.stringify(draft.content)}::text::jsonb, ${draft.revision},
          ${draft.revision ? SAVED : null}::timestamptz)`;
    });
    return id;
  };
  const drafts = async () =>
    (
      await sql<{ chat: string; person: string; content: unknown; revision: number; at: Date | null }[]>`
        SELECT conversation_id AS chat, user_id AS person, content, revision::int, updated_at AS at FROM ai.message_drafts ORDER BY 1, 2`
    ).map((row) => ({ ...row, at: row.at?.toISOString() ?? null }));
  const oldColumns = async () => [
    ...(await sql`SELECT id, draft_content, draft_revision, draft_updated_at, updated_at, last_used_at FROM ai.conversations ORDER BY id`),
  ];
  const announced = async () => (await sql`SELECT 1 FROM events.outbox WHERE payload::text LIKE '%ai.draft_changed%'`).length;
  const convert = async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await migrate(sql, [messageDraftsStep]);
      return log.mock.calls.map(([line]) => String(line));
    } finally {
      log.mockRestore();
    }
  };

  test("it is a step of the conversion", () => {
    expect(AGENT_CHANGEOVER_STEPS).toContain(messageDraftsStep);
  });

  test("texts, empty ones with a version and those of archived chats arrive word for word; the rest is only counted", async () => {
    const [anna, removed] = [await agents.addPerson("Anna"), await agents.addPerson("Removed")];
    const program = await serviceAccounts.createStandalone({ name: "Example program" });
    if (!program.ok) throw new Error(program.error.message);
    // A file of a former Project, and everything else that a draft can hold.
    const parts = [
      { type: "text", text: "  Zwei\n\nZeilen \u{1F600} " },
      { type: "project-file", path: "/plan/roof.pdf", inline: true },
      { type: "resource", ref: { type: "mail.message", id: "m1" }, title: "Example", inline: true },
      { type: "file", path: "/a.txt", mediaType: "text/plain", size: 3, version: 2 },
      { type: "quote", messageId: "abc234", from: "user", text: "quoted" },
    ];
    const full = await addChat({ user: anna }, { content: parts, revision: 7 });
    const empty = await addChat({ user: anna }, { content: [], revision: 12 });
    const archived = await addChat({ user: anna }, { content: text("archived"), revision: 3, archived: true });
    // An old error stored the list as JSON in a string.
    const string = await addChat({ user: anna }, { content: JSON.stringify(text("in a string")), revision: 2 });
    // One that was emptied that way is empty and not unreadable.
    const emptyString = await addChat({ user: anna }, { content: "[]", revision: 4 });
    const broken = await addChat({ user: anna }, { content: "[broken", revision: 2 });
    await addChat({ user: anna }, { content: [], revision: 0 });
    await addChat({ account: program.data.id }, { content: text("of a program"), revision: 1 });
    // It gets no draft at all, so it does not count as one that became empty.
    await addChat({ account: program.data.id }, { content: "[broken", revision: 1 });
    await addChat({ user: removed }, { content: text("of nobody"), revision: 1 });
    await sql`DELETE FROM auth.users WHERE id = ${removed}::uuid`;
    const before = await oldColumns();
    const events = await announced();

    const lines = await convert();
    expect(lines).toEqual([
      "  ✓ agents: message drafts, drafts 6, of them empty 3, of service accounts, not converted 2, without a person, not converted 1, unreadable, now empty 1",
    ]);
    const expected = [
      { chat: full, content: parts, revision: 7 },
      { chat: empty, content: [], revision: 12 },
      { chat: archived, content: text("archived"), revision: 3 },
      { chat: string, content: text("in a string"), revision: 2 },
      { chat: emptyString, content: [], revision: 4 },
      { chat: broken, content: [], revision: 2 },
    ]
      .map((draft) => ({ ...draft, person: anna, at: SAVED }))
      .sort((a, b) => (a.chat < b.chat ? -1 : 1));
    expect(await drafts()).toEqual(expected);
    // The old columns and the chats themselves stay as they were, and nobody hears of a change that is none.
    expect(await oldColumns()).toEqual(before);
    expect(await announced()).toBe(events);

    // A second run changes nothing: the mark stops it, and the step alone finds every draft.
    expect(await convert()).toEqual([]);
    expect(await sql.begin((tx) => messageDraftsStep.run(tx))).toMatchObject({ drafts: 0 });
    expect(await drafts()).toEqual(expected);
  });

  test("no stored row stops the conversion: each one is read, or becomes an empty draft and is counted", async () => {
    const anna = await agents.addPerson();
    const string = (value: unknown) => JSON.stringify(value);
    /** What the database holds, and the draft that comes of it. */
    const good: Array<{ stored: unknown; content: unknown }> = [
      { stored: text("normal"), content: text("normal") },
      { stored: string(text("whole \u{1F600} and typed \\u0000 \\\\ud83d")), content: text("whole \u{1F600} and typed \\u0000 \\\\ud83d") },
      { stored: '[{"type":"text","text":"too large","n":1e999999}]', content: [{ type: "text", text: "too large", n: null }] },
    ];
    // Broken off, no JSON, no list, or with a character that PostgreSQL refuses: half of an emoji, or a NUL.
    const broken: unknown[] = ["", "[broken", "no JSON", "null", '{"type":"text"}', { type: "text" }, null, 7];
    for (const part of ["\ud83d start", "in \ude00 between", "end \ud83d", "a\0b"]) broken.push(string(text(part)));
    broken.push(string([{ type: "text", text: "key", "\ud83d": 1 }]));
    // Random texts of all that is special in JSON, whole and cut off somewhere. The seed is fixed.
    const pieces = ["\ud83d", "\ude00", "\u{1F600}", "\0", "\\", "u0000", "ud83d", '"', "\n", "\u0001", "\ufffd", "ü", " word ", "[", "}"];
    let state = 7322;
    const below = (limit: number) => {
      state = (state * 48271) % 2147483647;
      return state % limit;
    };
    for (let row = 0; row < 80; row++) {
      const words = Array.from({ length: 1 + below(6) }, () => pieces[below(pieces.length)]).join("");
      const stored = string(text(words));
      if (words.isWellFormed() && !words.includes("\0")) good.push({ stored, content: text(words) });
      else broken.push(stored);
      broken.push(stored.slice(0, below(stored.length)).toWellFormed());
    }
    // Both kinds are among the random ones.
    expect(good.length).toBeGreaterThan(20);
    expect(broken.length).toBeGreaterThan(110);

    const expected: unknown[] = [];
    for (const { stored, content } of [...good, ...broken.map((stored) => ({ stored, content: [] }))]) {
      const chat = await addChat({ user: anna }, { content: stored, revision: 1 });
      expected.push({ chat, person: anna, content, revision: 1, at: SAVED });
    }
    const before = await oldColumns();
    const [line] = await convert();
    expect(line).toContain(` drafts ${expected.length}, of them empty ${broken.length},`);
    expect(line).toEndWith(` unreadable, now empty ${broken.length}`);
    const converted = await drafts();
    expect(converted).toHaveLength(expected.length);
    expect(converted).toEqual(expect.arrayContaining(expected));
    expect(await oldColumns()).toEqual(before);

    expect(await convert()).toEqual([]);
    expect(await sql.begin((tx) => messageDraftsStep.run(tx))).toMatchObject({ drafts: 0 });
    expect(await drafts()).toEqual(converted);

    // An older Core that still runs writes into each of these chats without an error, and every draft becomes its text. Only
    // the number that PostgreSQL cannot hold stays outside: no program of Cloud ever stored one.
    await sql`DELETE FROM ai.conversations WHERE draft_content #>> '{}' LIKE '%1e999999%'`;
    await sql`UPDATE ai.conversations SET draft_content = ${JSON.stringify(text("edited"))}::text::jsonb, draft_revision = draft_revision + 1,
      draft_updated_at = now()`;
    const edited = await drafts();
    expect(edited).toHaveLength(expected.length - 1);
    for (const draft of edited) expect(draft).toMatchObject({ content: text("edited"), revision: 2 });
  }, 30_000);

  test("a text that is newer than the conversion stays, whoever wrote it", async () => {
    const anna = await agents.addPerson();
    const chat = await addChat({ user: anna }, { content: text("old"), revision: 4 });
    // An older Core saves after the tables were made and before the conversion ran.
    await sql`UPDATE ai.conversations SET draft_content = ${JSON.stringify(text("newer"))}::text::jsonb, draft_revision = 5,
      draft_updated_at = now() WHERE id = ${chat}::uuid`;
    await convert();
    expect(await drafts()).toEqual([expect.objectContaining({ chat, content: text("newer"), revision: 5 })]);
  });

  test("an older Core that writes while the conversion runs waits, and its text arrives", async () => {
    const anna = await agents.addPerson();
    const chat = await addChat({ user: anna }, { content: text("old"), revision: 4 });
    const writer = await sql.reserve();
    let write: Promise<unknown> | undefined;
    try {
      const [{ pid: writing }] = await writer`SELECT pg_backend_pid()::int AS pid`;
      await sql.begin(async (tx) => {
        await messageDraftsStep.run(tx);
        const [{ pid: converting }] = await tx`SELECT pg_backend_pid()::int AS pid`;
        write = writer`UPDATE ai.conversations SET draft_content = ${JSON.stringify(text("during"))}::text::jsonb, draft_revision = 5,
          draft_updated_at = now() WHERE id = ${chat}::uuid`.execute();
        // This writer waits for this conversion before its transaction ends.
        const waits = async () =>
          (await sql`SELECT ${converting}::int = ANY(pg_blocking_pids(${writing}::int)) AS waits`)[0].waits as boolean;
        const deadline = performance.now() + 5_000;
        while (!(await waits())) {
          if (performance.now() >= deadline)
            throw new Error("The write of the older Core did not wait for the conversion within 5 seconds");
          await Bun.sleep(10);
        }
      });
      await write;
    } finally {
      await Promise.allSettled([write]);
      writer.release();
    }
    expect(await drafts()).toEqual([expect.objectContaining({ chat, content: text("during"), revision: 5 })]);
  });

  test("a failure later in the conversion leaves no draft, and the next start does all of it", async () => {
    const anna = await agents.addPerson();
    const chat = await addChat({ user: anna }, { content: text("kept"), revision: 1 });
    const fails = { name: "later", run: () => Promise.reject(new Error("stopped in the middle")) };
    await expect(migrate(sql, [messageDraftsStep, fails])).rejects.toThrow("stopped in the middle");
    expect(await drafts()).toEqual([]);
    // The same when the connection breaks off in the middle, as when the process ends.
    const breaks = { name: "breaks off", run: async (tx: SQL) => void (await tx`SELECT pg_terminate_backend(pg_backend_pid())`) };
    await expect(migrate(sql, [messageDraftsStep, breaks])).rejects.toThrow("breaks off");
    expect(await drafts()).toEqual([]);
    await convert();
    expect(await drafts()).toEqual([expect.objectContaining({ chat, content: text("kept"), revision: 1 })]);
  });
});
