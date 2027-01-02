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
