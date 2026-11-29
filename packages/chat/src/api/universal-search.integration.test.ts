import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, UniversalSearchDataSchema } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { chatCapabilities } from "../capabilities";
import { messageFixtures, type Person } from "./messages.test-fixture";

// Cloud's search finds Chat through the `conversation.search` Query: a chat by its title and a direct message by the
// other person's name come first, a chat the reader cannot read never shows, and one search is one statement.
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

  test("one search is one statement, and it returns no more than its limit", async () => {
    const mark = crypto.randomUUID().slice(0, 8);
    const reader = await f.person(`Lea ${mark}`);
    for (const suffix of ["A", "B", "C"]) await named(reader, `Projekt ${mark} ${suffix}`);
    const meter = await meterSql();
    try {
      let found: Awaited<ReturnType<typeof searchFor>> = [];
      const statements = await meter.during(async () => {
        found = await searchFor(reader, `Projekt ${mark}`, 2);
      });
      expect(found).toHaveLength(2);
      expect(statements).toHaveLength(1);
      expect(statements[0]).toStartWith("WITH member_conversations AS MATERIALIZED");
      // an empty text asks nothing
      expect(await meter.during(() => searchFor(reader, "  "))).toEqual([]);
    } finally {
      await meter.close();
    }
  }, 30_000);
});
