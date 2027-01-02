import { expect, test } from "bun:test";
import { chatQuestionFindings } from "./chat-questions-under-lock";

const lines = (source: string) => chatQuestionFindings("packages/cloud/src/ai/example.ts", source).map(({ line }) => line);

test.each([
  [
    "in the statement itself",
    'await tx`SELECT 1 FROM ai.conversations chat WHERE ${chatsOfAskerSql(asker, { atLeast: "use", alias: "chat" })} FOR SHARE`;',
  ],
  [
    "by the condition of an authority",
    "await tx`SELECT 1 FROM ai.conversations c WHERE ${chatAccessSql(authority, options).condition} FOR NO KEY UPDATE OF c`;",
  ],
  [
    "in a fragment",
    "await tx`SELECT 1 FROM ai.conversations c WHERE id = ${id} ${asker ? sql`AND ${chatsOfAskerSql(asker, o)}` : sql``} FOR UPDATE`;",
  ],
  [
    "under another name",
    "const mayUse = storedPersonChatAccessSql(person, o); await tx`SELECT 1 FROM ai.conversations c WHERE ${mayUse} FOR UPDATE`;",
  ],
  [
    "by a function of the file",
    "const asked = (input) => chatsOfAskerSql(input.asker, o); await tx`SELECT 1 FROM ai.conversations c WHERE ${asked(input)} FOR UPDATE`;",
  ],
])("a question in the statement that waits for the lock is found: %s", (_, source) => {
  expect(lines(source)).toEqual([1]);
});

test.each([
  ["an UPDATE", "await tx`UPDATE ai.conversations c SET done = true WHERE id = ${id} AND ${chatsOfAskerSql(asker, o)}`;"],
  ["a DELETE", "await tx`DELETE FROM ai.files f USING ai.conversations c WHERE ${chatAccessSql(authority, o).condition}`;"],
  [
    "an UPDATE inside a query",
    "await tx`WITH done AS (UPDATE ai.conversations c SET done = true WHERE ${chatsOfAskerSql(asker, o)}) SELECT 1`;",
  ],
])("a statement that asks and changes at once is found: %s", (_, source) => {
  expect(lines(source)).toEqual([1]);
});

const LOCK = "await tx`SELECT id FROM ai.conversations WHERE id = ${id} FOR UPDATE`;";
test.each([
  ["a statement", "const act = async () => {\n await sql`SELECT 1 FROM ai.conversations c WHERE ${chatsOfAskerSql(asker, o)}`;"],
  ["a function of the store", "const act = async () => {\n if (!(await aiConversations.getConversationToUse({ asker, id })).ok) return;"],
  ["the rule for one chat", "const act = async () => {\n const { level } = await chatAccess(authority, id);"],
])("a lock after the question, with no question after it, is found: %s", (_, asks) => {
  expect(lines(`${asks}\n ${LOCK}\n};`)).toEqual([3]);
  expect(lines(`${asks}\n await sql.begin(async (tx) => {\n ${LOCK}\n });\n};`)).toEqual([4]);
  // The same with a question after the lock, and with the lock in another function.
  expect(lines(`${asks}\n ${LOCK}\n if (!(await chatAccess(authority, id, { db: tx })).level) return;\n};`)).toEqual([]);
  expect(lines(`${asks}\n};\nconst other = async () => {\n ${LOCK}\n};`)).toEqual([]);
});

test("a question after the lock is free, and so is a lock that never waits", () => {
  for (const source of [
    "await tx`SELECT 1 FROM ai.conversations WHERE id = ${id} FOR UPDATE`; await tx`SELECT 1 FROM ai.conversations c WHERE ${chatsOfAskerSql(asker, o)}`;",
    "askUnderLock((lock) => tx`SELECT 1 FROM ai.conversations c WHERE ${chatsOfAskerSql(asker, o)} ${lock ? tx`FOR UPDATE` : tx``}`);",
    "await tx`SELECT 1 FROM ai.conversations c WHERE ${chatsOfAskerSql(asker, o)} FOR UPDATE OF c SKIP LOCKED`;",
    "await tx`SELECT 1 FROM ai.conversations c WHERE ${chatsOfAskerSql(asker, o)} FOR SHARE NOWAIT`;",
    // The rows of a question are no question.
    "const chats = await sql`SELECT id FROM ai.conversations c WHERE ${chatsOfAskerSql(asker, o)}`; await tx`SELECT 1 FROM ai.files WHERE id IN ${sql(chats)} FOR UPDATE`;",
  ])
    expect(lines(source), source).toEqual([]);
});
