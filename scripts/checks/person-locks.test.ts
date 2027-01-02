import { expect, test } from "bun:test";
import { personLockFindings } from "./person-locks";

const messages = (source: string) => personLockFindings("packages/cloud/src/services/example.ts", source).map(({ message }) => message);

test.each([
  ["by a condition", "SELECT id FROM auth.users WHERE source = ${source} FOR UPDATE"],
  ["by a list", "SELECT id FROM auth.users WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE"],
  ["by a join", "SELECT u.id FROM auth.users u JOIN reports r ON r.id = u.id FOR UPDATE OF u"],
  [
    "in a subquery",
    "UPDATE auth.users u SET x = 1 FROM (SELECT id FROM auth.users WHERE source = ${source} FOR UPDATE) d WHERE u.id = d.id",
  ],
])("a strong lock on several accounts is found: %s", (_, statement) => {
  expect(messages(`await tx\`${statement}\`;`)).toEqual([expect.stringContaining("locks several accounts `FOR UPDATE`")]);
  expect(messages(`await tx\`${statement.replace("FOR UPDATE", "FOR NO KEY UPDATE")}\`;`)).toEqual([]);
});

test("a strong lock on one account is free, and so is one on another table", () => {
  for (const statement of [
    "SELECT source FROM auth.users WHERE id=${id}::uuid FOR UPDATE",
    "SELECT u.source FROM auth.users u LEFT JOIN auth.sources s ON s.id=u.source WHERE u.id=${id}::uuid FOR UPDATE OF u",
    "SELECT chat.id FROM ai.conversations chat JOIN auth.users person ON person.id = chat.owner_id FOR UPDATE OF chat",
    "SELECT id FROM files.storages s WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = s.owner_id) FOR UPDATE",
  ])
    expect(messages(`await tx\`${statement}\`;`), statement).toEqual([]);
});

test("a file that changes many accounts in one transaction locks none of them strongly", () => {
  const lock = (strength: string) =>
    `
    const lockAccount = (tx, id) => tx\`SELECT id FROM auth.users WHERE id = \${id}::uuid FOR \${""}${strength}\`.values();
    export const run = async (tx) => { await lockPeople({ leaving, renamed }); await lockAccount(tx, id); };`.replace('${""}', "");
  expect(messages(lock("UPDATE"))).toEqual([expect.stringContaining("changes many accounts")]);
  expect(messages(lock("NO KEY UPDATE"))).toEqual([]);
});

test("a removal that locks the account before takes the chats first", () => {
  const remove = (first: string) => `export const remove = () => transaction(async (tx) => {
    ${first}
    await tx\`SELECT id FROM auth.users WHERE id = \${id}::uuid FOR NO KEY UPDATE\`;
    await deletePerson(tx, id);
  });`;
  expect(messages(remove(""))).toEqual([expect.stringContaining("takes the chats first")]);
  expect(messages(remove("await lockPersonBeforeEnd(tx, id);"))).toEqual([]);
  expect(messages("export const remove = (tx, id) => deletePerson(tx, id);")).toEqual([]);
});

test("a transaction that removes several people takes the chats of all of them first", () => {
  const remove = (first: string) => `export const remove = () => transaction(async (tx) => {
    ${first}
    for (const id of ids) await deletePerson(tx, id);
  });`;
  expect(messages(remove("await lockPersonBeforeEnd(tx, ids[0]);"))).toEqual([
    expect.stringContaining("several people in one transaction"),
  ]);
  expect(messages(remove("await lockPeople({ leaving: ids, renamed: [] });"))).toEqual([]);
  expect(messages("export const remove = async () => { for (const id of ids) await transaction((tx) => deletePerson(tx, id)); };")).toEqual(
    [],
  );
});

test("an update names the username only when it changes", () => {
  expect(messages("await tx`UPDATE auth.users SET uid = ${handle}, mail = ${mail} WHERE id = ${id}::uuid`;")).toEqual([
    expect.stringContaining("names the username in every case"),
  ]);
  expect(messages("await tx`UPDATE auth.users SET mail = ${mail}, uid = ${handle} WHERE id = ${id}::uuid`;")).toHaveLength(1);
  for (const free of [
    "await tx`UPDATE auth.users SET ${handle === row.uid ? sql`` : sql`uid = ${handle},`} mail = ${mail} WHERE id = ${id}::uuid`;",
    "await tx`UPDATE auth.users SET mail = ${mail} WHERE uid = ${handle}`;",
    "await tx`UPDATE auth.users SET mail = ${mail}, account_expires = CASE WHEN uid=${name} THEN NULL ELSE now() END WHERE id = ${id}::uuid`;",
  ])
    expect(messages(free), free).toEqual([]);
});
