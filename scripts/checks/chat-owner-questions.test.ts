import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkChatOwnerSource, collectOwnerFunctions, formatBaseline, type OwnerFunctions, rule } from "./chat-owner-questions";

/** A platform of its own, in the shapes from which the rule reads who takes the owner of a chat. */
const platform = {
  "packages/cloud/src/ai/types.ts": `
type AiConversationOwnerInput = { owner: string } | { ownerUserId: string };
export type AiConversationService = {
  createConversation(input: AiConversationOwnerInput & { title: string }): Promise<string>;
  getConversation(input: Partial<AiConversationOwnerInput> & { conversationId: string }): Promise<string>;
  listMessages(input: { conversationId: string }): Promise<string[]>;
  findDraft(input: AiConversationOwnerInput): Promise<string>;
};`,
  "packages/cloud/src/ai/maps.ts": `
export const aiMaps = { save: async (conversationId: string, ownerUserId: string, value: string) => value, get: async (conversationId: string) => conversationId };
export const listQuestions = (input: { ownerUserId: string; limit?: number }) => input;
export function readReview(location: string, ownerUserId?: string) { return location + ownerUserId; }
const hidden = (ownerUserId: string) => ownerUserId;`,
  // The owner of an agent is not the owner of a chat.
  "packages/cloud/src/ai/agents/agents.ts": "export const listAgents = (input: { ownerUserId: string }) => input;",
};

let root: string;
let known: OwnerFunctions;
const write = async (folder: string, files: Record<string, string>) => {
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), source);
  }
};
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "chat-owner-"));
  await write(root, platform);
  known = collectOwnerFunctions(root);
});
afterAll(() => rm(root, { recursive: true, force: true }));

const FILE = "apps/notes/src/chats.ts";
const linesOf = (source: string, file = FILE) => checkChatOwnerSource(file, source, known).map(({ line }) => line);

test("the functions that take the owner of a chat are read from the platform", () => {
  expect([...known.methods]).toEqual(["getConversation", "findDraft"]);
  expect([...known.functions].sort()).toEqual([
    ["aiMaps.save", 1],
    ["listQuestions", null],
    ["readReview", 1],
  ]);
});

/** Each case is a source and the findings it has, by line. */
const counted: Record<string, [source: string, lines: number[]]> = {
  "the bare column": [
    "sql`SELECT id FROM ai.conversations WHERE id = ${id} AND created_by_user_id = ${user}`;\nsql`DELETE FROM ai.conversations WHERE created_by_service_account_id = ${account}`;\nsql`UPDATE ai.conversations SET title = ''\n  WHERE created_by_user_id = ${user}`;",
    [1, 2, 4],
  ],
  "a column that is only read": [
    "sql`SELECT id,created_by_user_id AS owner FROM ai.conversations`;\nsql`SELECT 1 FROM ai.conversations GROUP BY created_by_user_id`;",
    [1, 2],
  ],
  "an alias, in any case and on more lines": [
    "sql`select C.CREATED_BY_USER_ID\n  from ai.conversations as C\n  where C.created_by_user_id is not null`;",
    [1, 3],
  ],
  "the whole name and quoted names": [
    'sql`SELECT ai.conversations.created_by_user_id FROM ai.conversations`;\nsql`SELECT "c"."created_by_user_id" FROM "ai"."conversations" "c"`;',
    [1, 2],
  ],
  "a joined table": [
    "sql`SELECT t.id FROM ai.turns t\n  JOIN ai.conversations c ON c.id = t.conversation_id AND c.created_by_user_id = t.user_id`;\nsql`SELECT 1 FROM auth.users u, ai.conversations c WHERE c.created_by_user_id = u.id`;\nsql`UPDATE ai.turns t SET state = 1 FROM ai.conversations c WHERE c.created_by_user_id = t.user_id`;",
    [2, 3, 4],
  ],
  "a subquery inside the statement of another table": [
    "sql`INSERT INTO ai.usage (user_id) VALUES ((SELECT created_by_user_id FROM ai.conversations WHERE id = ${id}))`;\nsql`SELECT 1 FROM notes.items n WHERE EXISTS (SELECT 1 FROM ai.conversations c WHERE c.created_by_user_id = n.user_id)`;",
    [1, 2],
  ],
  "the owner that a CTE or a subquery passes on": [
    "sql`WITH mine AS (SELECT id, created_by_user_id FROM ai.conversations)\n  SELECT m.id FROM mine m WHERE m.created_by_user_id = ${user}`;\nsql`SELECT 1 FROM (SELECT c.* FROM ai.conversations c) chats\n  WHERE chats.created_by_user_id = ${user}`;",
    [1, 2, 4],
  ],
  "a fragment apart from its table": [
    "const mine = sql`c.created_by_user_id = ${user}`;\nsql`SELECT 1 FROM ai.conversations c WHERE ${mine}`;\nsql`SELECT 1 FROM ai.conversations d WHERE ${all ? sql`TRUE` : sql`d.created_by_user_id = ${user}`}`;",
    [1, 3],
  ],
  "a fragment whose table stands in another file": ["export const mine = sql`AND conversation.created_by_user_id = ${user}`;", [1]],
  "a name that code hands to SQL": [
    "sql`SELECT 1 FROM ai.conversations WHERE ${sql.unsafe('created_by_user_id')} = ${user}`;\nsql`${sql.unsafe(person ? 'created_by_user_id' : 'created_by_service_account_id')} = ${user}`;",
    [1, 2, 2],
  ],
  "a string instead of a template": ["db.unsafe('SELECT 1 FROM ai.conversations WHERE created_by_user_id = $1', [user]);", [1]],
  "the filter, also under another name": [
    "import { conversationOwnerFilter as mine } from './owner';\nconversationOwnerFilter(input);\nsql`WHERE ${mine(input, 'conversation')}`;",
    [2, 3],
  ],
  "a method of the service": [
    "aiConversations.getConversation({ conversationId, ownerUserId });\nstore.getConversation({ conversationId, owner: { type: 'user', userId } });\n(deps.store ?? aiConversations).getConversation({ conversationId, ownerUserId: user.id });",
    [1, 2, 3],
  ],
  // Neither a `conversationId` nor the name of the method helps here.
  "a method of the service, however the service is reached": [
    [
      "aiConversations.findDraft({ ownerUserId });",
      "(aiConversations).findDraft({ ownerUserId });",
      "(deps.store ?? aiConversations).findDraft({ ownerUserId });",
      "(deps.store || aiConversations)?.findDraft({ ownerUserId });",
      "(ready && aiConversations).findDraft({ ownerUserId });",
      "(test ? fake : aiConversations).findDraft({ ownerUserId });",
      "deps.store!.findDraft({ ownerUserId });",
      "stores[0].findDraft({ ownerUserId });",
      "storeOf(deps).findDraft({ ownerUserId });",
      "(await import('./store')).aiConversations.findDraft({ ownerUserId });",
      "(store satisfies Store as Store).findDraft({ ownerUserId });",
      "(deps.find ?? aiConversations.findDraft)({ ownerUserId });",
      "const { findDraft } = aiConversations; findDraft({ ownerUserId });",
      "const { findDraft: find } = aiConversations; find({ ownerUserId });",
      "const load = ({ findDraft: one }: Store) => one({ ownerUserId });",
    ].join("\n"),
    Array.from({ length: 15 }, (_, index) => index + 1),
  ],
  "a function of the platform, however it is reached": [
    [
      "(deps.maps ?? aiMaps).save(id, user.id, value);",
      "deps.aiMaps!.save(id, user.id, value);",
      "(aiMaps).save(id, user.id, value);",
      "const { save } = aiMaps; save(id, user.id, value);",
      "ai.listQuestions({ ownerUserId });",
      "(deps.questions ?? listQuestions)({ ownerUserId });",
      "(await import('@k2b/cloud/ai')).readReview(location, user.id);",
    ].join("\n"),
    [1, 2, 3, 4, 5, 6, 7],
  ],
  "an owner that is handed over only sometimes": [
    "aiConversations.findDraft(person ? { ownerUserId } : { owner });\naiConversations.findDraft({ ...(person ? { ownerUserId } : {}) });\ndeps.stat(person ? { conversationId, ownerUserId } : {});",
    [1, 2, 3],
  ],
  "an owner in an object from this file": [
    "const input = { ownerUserId: user.id };\naiConversations.getConversation({ ...input, conversationId });\naiConversations.getConversation(input);\nconst load = (query: { ownerUserId: string; conversationId: string }) => aiConversations.getConversation(query);",
    [2, 3, 4],
  ],
  "a function of the platform": [
    "import { listQuestions as questions } from '@k2b/cloud/ai';\nquestions({ ownerUserId: user.id });\naiMaps.save(id, user.id, value);\nreadReview(location, user.id);",
    [2, 3, 4],
  ],
  "an owner next to a chat, under every function name": [
    "deps.stat({ conversationId, ownerUserId: user.id, path });\ndeps.conversation({ ownerUserId: user.id, ref });",
    [1, 2],
  ],
  "the stored owner of a chat": [
    "if (chat.createdByUserId !== user.id) stop();\ncall(input.conversation?.createdByServiceAccountId);\nconst row = await store.getConversation({ conversationId });\ncall(row.createdByUserId);\nconst { createdByUserId } = row;\nconst own = (one: AiConversation) => one.createdByUserId === user.id;\nconst maybe = id ? await (deps.store ?? store).getConversation({ conversationId }) : null;\ncall(maybe?.createdByUserId, (chat ?? other).createdByUserId);",
    [1, 2, 4, 5, 6, 8, 8],
  ],
};
for (const [name, [source, lines]] of Object.entries(counted)) test(`counts: ${name}`, () => expect(linesOf(source)).toEqual(lines));

const free: Record<string, string> = {
  "the questions of the one rule": `const { condition, level } = chatAccessSql(authority, { atLeast: "read", alias: "c" });
sql\`SELECT \${level} FROM ai.conversations c WHERE \${condition}\`;
sql\`SELECT w.id FROM ai.wakeups w JOIN ai.conversations c ON c.id = w.conversation_id
  WHERE \${storedPersonChatAccessSql(sql\`w.created_by\`, { atLeast: "use", alias: "c" })}\`;
sql\`SELECT 1 FROM ai.conversations c WHERE c.id = \${conversationId} AND \${storedPersonChatAccessSql(ownerUserId, { atLeast: "read", alias: "c" })}\`;
sql\`SELECT \${chatCountsForPersonSql("c")} AS person FROM ai.conversations c GROUP BY person\`;`,
  "the same column of other tables": `sql\`SELECT created_by_user_id FROM notes.items WHERE created_by_user_id = \${user}\`;
sql\`SELECT i.created_by_user_id FROM ai.conversations c JOIN notes.items i ON i.chat_id = c.id\`;
sql\`SELECT 1 FROM ai.conversations c WHERE EXISTS (SELECT 1 FROM notes.items WHERE created_by_user_id = \${user})\`;
sql\`SELECT 1 FROM ai.conversation_drafts WHERE created_by_user_id = \${user}\`;`,
  "a fragment for another table": `const columns = sql\`id, created_by_user_id\`;
const mine = sql\`m.created_by_user_id = \${user}\`;
sql\`SELECT \${columns} FROM notes.items m WHERE \${mine}\`;`,
  "a CTE that passes on something else": `sql\`WITH chats AS (SELECT id FROM ai.conversations), items AS (SELECT created_by_user_id FROM notes.items)
  SELECT i.created_by_user_id FROM items i JOIN chats ON true\`;`,
  "writing the owner of a chat": `sql\`INSERT INTO ai.conversations (id, created_by_user_id, title) VALUES (\${id}, \${user}, '')\`;
sql\`UPDATE ai.conversations SET title = '', created_by_user_id = \${user} WHERE id = \${id}\`;
aiConversations.createConversation({ ownerUserId: user.id, title });`,
  "other owners and other creators": `savedViews.list({ ownerUserId: user.id });
listAgents({ ownerUserId: user.id });
mailbox.createdByUserId === user.id;
const { createdByUserId } = mailbox;
z.object({ conversationId: z.string(), ownerUserId: z.string() });
maps.save(id, user.id, value);
(deps.maps ?? maps).save(id, user.id, value);
const { save } = notes;
save(id, user.id, value);
const findDraft = (input: { ownerUserId: string }) => input;
findDraft({ ownerUserId: user.id });
(mailbox ?? other).createdByUserId;`,
  "reading a chat without an owner": `aiConversations.getConversation({ conversationId });
aiMaps.get(id);
aiConversations.listMessages({ conversationId });`,
  "the row of a statement, types, keys and comments": `type Row = { created_by_user_id: string; createdByUserId: string };
const key = "created_by_user_id";
call(row["created_by_user_id"], row.created_by_user_id, { created_by_user_id: 1 });
// SELECT created_by_user_id FROM ai.conversations
sql\`SELECT id FROM ai.conversations -- not created_by_user_id
  /* nor created_by_user_id */ WHERE id = \${id}\`;`,
  "the author of a message, a usage entry and an approval": `sql\`SELECT m.author_id FROM ai.messages m JOIN ai.conversations c ON c.id = m.conversation_id WHERE m.author_id = \${user}\`;
sql\`SELECT user_id FROM ai.inference_calls WHERE user_id = \${user}\`;
sql\`SELECT decided_by FROM ai.approvals WHERE decided_by = \${user}\`;`,
  "an index": `const index = { name: "mine", table: "ai.conversations", definition: "(created_by_user_id, id) WHERE archived_at IS NULL" };`,
};
for (const [name, source] of Object.entries(free)) test(`does not count: ${name}`, () => expect(linesOf(source)).toEqual([]));

test("migrations, tests and fixtures do not count, and a file that does not parse is not passed over", () => {
  const source = "sql`SELECT created_by_user_id FROM ai.conversations`;";
  for (const file of [
    "packages/cloud/src/ai/migrate.ts",
    "packages/cloud/src/ai/agents/chat-columns-migrate.ts",
    "apps/cloud/services/core/src/migrate/core/code.ts",
    "apps/notes/src/chats.test.ts",
    "apps/notes/src/chats.integration.test.ts",
    "apps/notes/src/chats.test-fixture.ts",
  ])
    expect(linesOf(source, file)).toEqual([]);
  expect(linesOf(source, "apps/notes/src/migrate-dialog.ts")).toEqual([1]);
  expect(checkChatOwnerSource(FILE, `const = ; ${source}`, known).length).toBeGreaterThan(1);
});

const inPlatform = "packages/cloud/src/ai/chats.ts";
const place = "sql`SELECT created_by_user_id FROM ai.conversations`;\n";
const LISTS = "scripts/checks/chat-owner-questions.baseline";
/** A repository with these files and lists. */
const repository = async (files: Record<string, string>, lists: { platform?: Record<string, number>; apps?: Record<string, number> }) => {
  const folder = await mkdtemp(join(root, "repository-"));
  await write(folder, files);
  for (const list of ["platform", "apps"] as const)
    await write(folder, { [`${LISTS}/${list}`]: formatBaseline(list, new Map(Object.entries(lists[list] ?? {}))) });
  return {
    run: (fix = false) => rule.run({ workspaceRoot: folder, fix, flags: new Set() }),
    list: (name: "platform" | "apps") => readFile(join(folder, LISTS, name), "utf8"),
    writeList: (name: string, text: string) => write(folder, { [`${LISTS}/${name}`]: text }),
  };
};

test("each list starts with its total, and known places pass", async () => {
  const data = await repository(
    { [inPlatform]: place, [FILE]: `${place}${place}` },
    { platform: { [inPlatform]: 1 }, apps: { [FILE]: 2 } },
  );
  expect(await data.run()).toEqual([]);
  expect((await data.list("platform")).split("\n")[0]).toBe("total | 1");
  expect((await data.list("apps")).split("\n")[0]).toBe("total | 2");
});

test("a new place fails, also with --fix, which raises nothing, and the message names the one rule", async () => {
  const data = await repository({ [inPlatform]: place, [FILE]: `${place}${place}` }, { apps: { [FILE]: 1 } });
  const before = await data.list("apps");
  for (const fix of [false, true]) {
    const found = await data.run(fix);
    expect(found.map(({ file, line }) => `${file}:${line}`)).toEqual([`${inPlatform}:1`, `${FILE}:1`, `${FILE}:2`]);
    expect(found[0]!.message).toContain("chatAccess()");
  }
  expect(await data.list("apps")).toBe(before);
});

test("a place that is gone but still listed fails until --fix lowers the list and its total", async () => {
  const gone = "apps/notes/src/gone.ts";
  const data = await repository({ [FILE]: place }, { platform: { [inPlatform]: 1 }, apps: { [FILE]: 2, [gone]: 1 } });
  const found = await data.run();
  expect(found.map(({ file, message }) => `${file}: ${message.slice(0, message.indexOf(";"))}`)).toEqual([
    `${LISTS}/platform: ${inPlatform} has 0 finding(s), below its baseline of 1`,
    `${LISTS}/apps: ${FILE} has 1 finding(s), below its baseline of 2`,
    `${LISTS}/apps: ${gone} has 0 finding(s), below its baseline of 1`,
  ]);
  expect(await data.run(true)).toEqual([]);
  expect(await data.run()).toEqual([]);
  expect(await data.list("platform")).toBe(formatBaseline("platform", new Map()));
  expect(await data.list("apps")).toBe(formatBaseline("apps", new Map([[FILE, 1]])));
});

test("a list with a wrong total, a foreign file or an unknown name is refused", async () => {
  const data = await repository({ [FILE]: place }, { apps: { [FILE]: 1 } });
  const refusal = async (name: string, text: string) => {
    await data.writeList(name, text);
    return (await data.run())[0]?.message;
  };
  expect(await refusal("apps", `total | 2\n${FILE} | 1\n`)).toContain("is 1, not 2");
  expect(await refusal("apps", `${FILE} | 1\n`)).toContain("is 1, not null");
  expect(await refusal("apps", `total | 1\n${inPlatform} | 1\n`)).toContain("Invalid chat-owner-questions baseline entry in apps");
  await data.writeList("apps", formatBaseline("apps", new Map([[FILE, 1]])));
  expect(await refusal("core", "total | 0\n")).toContain("Unknown chat-owner-questions baseline: core");
});
