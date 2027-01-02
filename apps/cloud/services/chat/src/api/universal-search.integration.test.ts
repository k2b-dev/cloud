import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, UniversalSearchDataSchema } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { chatCapabilities } from "../capabilities";
import { messageFixtures, type Person } from "./messages.test-fixture";

// Cloud's search finds Chat through the `conversation.search` Query: a chat by its title and a direct message by the
// other person's name come first, a chat the reader cannot read never shows, and one search is one statement
// after the one that finds the Codes whose names it needs.
suiteFor(
  "database",
  "nats",
  "valkey",
)("Chat in Cloud's search", () => {
  const f = messageFixtures();
  const context = (person: Person): CapabilityExecutionContext => ({
    actor: person.context.actor,
    accessSubject: person.context.accessSubject,
    user: person.context.actor.kind === "user" ? person.context.actor.user : null,
    locale: "en",
    requestId: "chat-universal-search",
    origin: "http",
    via: null,
    signal: new AbortController().signal,
    query: async () => ({ ok: false, error: { code: "NOT_FOUND", status: 404, message: "Not used" } }),
  });
  const searchFor = async (person: Person, query: string, limit = 10) => {
    const result = await chatCapabilities.queries["conversation.search"].run({ query, tags: [], limit }, context(person));
    if (!result.ok) throw new Error(result.error.message);
    return UniversalSearchDataSchema.parse(result.data.data);
  };
  const named = async (owner: Person, name: string, members: Person[] = []) => {
    const chat = await f.fixture(
      owner,
      members.map((person) => ({ person, permission: "write" as const })),
    );
    await sql`UPDATE chat.conversations SET name = ${name} WHERE id = ${chat.id}::uuid`;
    return chat.shortId;
  };

  test("a chat by its title and a direct message by the person's name come first, and a chat the reader cannot read never shows", async () => {
    const mark = crypto.randomUUID().slice(0, 8);
    const reader = await f.person(`Lea ${mark}`);
    const partner = await f.person(`Nora Weber ${mark}`);
    const outsider = await f.person(`Sam ${mark}`);
    // the word stands inside other titles too; its exact title ranks first, the most recent one after it
    const exact = await named(reader, `Lieferung ${mark}`);
    await named(reader, `Alte Lieferung ${mark} Archiv`);
    await named(reader, `Lieferung ${mark} Nachfragen`);
    const hidden = await named(outsider, `Lieferung ${mark}`);
    const direct = await f.create(reader, [partner]);
    // a group with the same person also names her (the fixture's first name is the whole name), after the direct message
    const group = await f.create(reader, [partner, outsider]);

    const byTitle = await searchFor(reader, `Lieferung ${mark}`);
    expect(byTitle[0]).toEqual({
      ref: { type: "chat.conversation", id: exact },
      title: `Lieferung ${mark}`,
      icon: "ti ti-messages",
      // the chat's general thread, as conversation.read links it
      links: [{ rel: "open", href: `/app/chat/c/${exact}/t/general` }],
    });
    expect(byTitle.map((view) => view.ref.id)).not.toContain(hidden);
    expect(byTitle).toHaveLength(3);

    const byName = await searchFor(reader, `Nora Weber ${mark}`);
    // the group's title lists its people in their own order; only the direct message's title is her name alone
    expect(byName.map((view) => view.ref.id)).toEqual([direct.shortId, group.shortId]);
    expect(byName[0]?.title).toBe(`Nora Weber ${mark}`);

    // the outsider reads only their own chat
    expect((await searchFor(outsider, `Lieferung ${mark}`)).map((view) => view.ref.id)).toEqual([hidden]);
    // the partner finds the same direct message by the reader's name
    expect((await searchFor(partner, `Lea ${mark}`)).map((view) => view.ref.id)).toContain(direct.shortId);
  }, 30_000);

  const thread = async (owner: Person, conversation: string, name: string) => {
    const shortId = testShortId();
    await sql`INSERT INTO chat.threads (short_id, conversation_id, name, created_by_type, created_by_id)
      SELECT ${shortId}, id, ${name}, 'user', ${owner.id}::uuid FROM chat.conversations WHERE short_id = ${conversation}`;
    return shortId;
  };

  test("a thread comes back by its name, says the chat it is in and opens there; a thread in a chat the reader cannot read never shows", async () => {
    const mark = crypto.randomUUID().slice(0, 8);
    const reader = await f.person(`Lea ${mark}`);
    const outsider = await f.person(`Sam ${mark}`);
    const mine = await named(reader, `Lager ${mark}`);
    const theirs = await named(outsider, `Geheim ${mark}`);
    const pickup = await thread(reader, mine, `Abholung ${mark}`);
    const hidden = await thread(outsider, theirs, `Abholung ${mark} intern`);

    const found = await searchFor(reader, `Abholung ${mark}`);
    expect(found).toEqual([
      {
        ref: { type: "chat.thread", id: pickup },
        title: `Abholung ${mark}`,
        context: `Thread in Lager ${mark}`,
        icon: "ti ti-message-circle",
        links: [{ rel: "open", href: `/app/chat/c/${mine}/t/${pickup}` }],
      },
    ]);
    expect(found.map((view) => view.ref.id)).not.toContain(hidden);
    // the outsider finds the thread in their own chat
    expect((await searchFor(outsider, `Abholung ${mark}`)).map((view) => view.ref.id)).toEqual([hidden]);
    // a chat's own name finds the chat, not its threads whose names do not match
    expect((await searchFor(reader, `Lager ${mark}`)).map((view) => view.ref.type)).toEqual(["chat.conversation"]);
  }, 30_000);

  test("one search reads the Codes of the reader and then is one statement, and it returns no more than its limit", async () => {
    const mark = crypto.randomUUID().slice(0, 8);
    const reader = await f.person(`Lea ${mark}`);
    for (const suffix of ["A", "B"]) await named(reader, `Projekt ${mark} ${suffix}`);
    // a thread is part of the same statement
    await thread(reader, await named(reader, `Werkstatt ${mark}`), `Projekt ${mark} C`);
    const meter = await meterSql();
    try {
      let found: Awaited<ReturnType<typeof searchFor>> = [];
      const statements = await meter.during(async () => {
        found = await searchFor(reader, `Projekt ${mark}`, 2);
      });
      expect(found).toHaveLength(2);
      expect((await searchFor(reader, `Projekt ${mark}`, 10)).map((view) => view.ref.type).sort()).toEqual([
        "chat.conversation",
        "chat.conversation",
        "chat.thread",
      ]);
      expect(statements).toHaveLength(2);
      expect(statements[0]).toStartWith("SELECT DISTINCT names.code_name, names.code_title");
      expect(statements[1]).toStartWith("WITH member_conversations AS MATERIALIZED");
      // an empty text asks nothing
      expect(await meter.during(() => searchFor(reader, "  "))).toEqual([]);
    } finally {
      await meter.close();
    }
  }, 30_000);
});
