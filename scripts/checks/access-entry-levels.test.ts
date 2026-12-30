import { describe, expect, test } from "bun:test";
import { checkAccessEntryLevels } from "./access-entry-levels";

const columns = (permission: string) => `{
  userId: sql\`a.user_id\`, groupId: sql\`a.group_id\`, serviceAccountId: sql\`a.service_account_id\`,
  authenticatedOnly: sql\`a.authenticated_only\`, basisId: sql\`a.basis_id\`, basisInherited: sql\`a.basis_inherited\`,
  permission: ${permission},
}`;
const LEVEL = "sql`a.permission`";
/** The access file of an application, which wraps the shared functions as Spaces and Grids do. */
const access = (permission = LEVEL) => `import { sql } from "@k2b/cloud";
import { buildAccessPrincipalCondition, buildAccessPrincipalPermission } from "@k2b/cloud/server";
const accessRow = () => (${columns(permission)});
export const itemCondition = (subject) => buildAccessPrincipalCondition({ subject, columns: accessRow() });
export const itemLevel = (subject) => buildAccessPrincipalPermission({ subject, columns: accessRow() });
export const visibleItems = (subject) => sql\`\${itemCondition(subject)} AND a.permission <> 'none'\`;
export const grantOf = (subject) => {
  const columns = accessRow();
  return { matches: buildAccessPrincipalCondition({ subject, columns }), level: buildAccessPrincipalPermission({ subject, columns }) };
};`;

const ACCESS = "apps/cloud/services/demo/src/service/access.ts";
const ITEMS = "apps/cloud/services/demo/src/service/items.ts";
/** The lines with a finding in a file that uses the wrapper from the access file. */
const linesOf = (body: string, accessFile = access()) =>
  checkAccessEntryLevels(
    [
      { file: ACCESS, source: accessFile },
      {
        file: ITEMS,
        source: `import { sql } from "@k2b/cloud"; import { grantOf, itemCondition, itemLevel, visibleItems } from "./access";\n${body}`,
      },
    ],
    {},
  ).map(({ file, line }) => `${file === ITEMS ? "items" : file}:${line}`);
const FROM = "FROM demo.item_access ia JOIN auth.access a ON a.id = ia.access_id";

describe("a query that reads the level of the entry itself", () => {
  // As the applications wrote them before an account could be limited to reading what is public.
  test("is found as it was in Spaces: the comparison is a fragment, the condition comes from another file", () => {
    expect(
      linesOf(`export const list = async (params) => {
  const principalMatch = itemCondition(params.subject);
  const permissionMatch =
    params.requiredLevel === "admin"
      ? sql\`a.permission = 'admin'::auth.permission_level\`
      : params.requiredLevel === "write"
        ? sql\`a.permission IN ('write'::auth.permission_level, 'admin'::auth.permission_level)\`
        : sql\`a.permission <> 'none'::auth.permission_level\`;
  return sql\`SELECT ia.item_id ${FROM} WHERE \${permissionMatch} AND \${principalMatch}\`;
};`),
    ).toEqual(["items:6", "items:8"]);
  });

  test("is found as it was in Notebooks, Contacts and Grids: the highest level is returned as a number", () => {
    const query = (condition: string) => `export const list = (subject) => sql\`
  SELECT ia.item_id, MAX(CASE a.permission WHEN 'admin' THEN 3 WHEN 'write' THEN 2 ELSE 1 END)::int AS permission_rank
  ${FROM} WHERE \${${condition}} GROUP BY ia.item_id\`;`;
    expect(linesOf(query("visibleItems(subject)"))).toEqual(["items:3"]);
    expect(linesOf(query("itemCondition(subject)"))).toEqual(["items:3"]);
  });

  test("is found as it was in Pulse: the condition is a member of an object", () => {
    expect(
      linesOf(`export const nav = (subject) => {
  const { matches } = grantOf(subject);
  return sql\`WITH visible AS (
      SELECT ia.item_id, bool_or(a.permission = 'admin') AS admin ${FROM} WHERE \${matches} AND a.permission <> 'none' GROUP BY 1
    ) SELECT * FROM visible\`;
};`),
    ).toEqual(["items:5"]);
    expect(
      linesOf(`export const levels = (subject) => sql\`SELECT MAX(a.permission)::text ${FROM} WHERE \${grantOf(subject).matches}\`;`),
    ).toEqual(["items:2"]);
  });

  test("is found when it is returned, sorted by, or taken with the whole row", () => {
    const find = (select: string, order = "") =>
      linesOf(`export const rows = (subject) => sql\`SELECT ${select} ${FROM} WHERE \${itemCondition(subject)} ${order}\`;`);
    expect(find("a.permission")).toEqual(["items:2"]);
    expect(find("permission")).toEqual(["items:2"]);
    expect(find("a.*")).toEqual(["items:2"]);
    expect(find("*")).toEqual(["items:2"]);
    expect(find("ia.item_id", "ORDER BY a.permission DESC")).toEqual(["items:2"]);
  });

  test("is found when a caller in another file passes the condition or the comparison", () => {
    expect(
      linesOf(`import type { SQLQuery } from "bun";
const read = (match: SQLQuery) => sql\`SELECT 1 ${FROM} WHERE a.permission = 'admin' AND \${match}\`;
export const mine = (subject) => read(itemCondition(subject));`),
    ).toEqual(["items:3"]);
  });

  test("is found next to the shared function itself, also under another alias", () => {
    const source = `import { sql } from "@k2b/cloud"; import { buildAccessPrincipalCondition as match } from "@k2b/cloud/server";
export const mine = (subject) => sql\`SELECT 1 FROM auth.access grants WHERE grants.permission >= 'write'
  AND \${match({ subject, columns: ${columns("sql`grants.permission`").replaceAll("a.", "grants.")} })}\`;`;
    expect(checkAccessEntryLevels([{ file: ITEMS, source }], {})).toMatchObject([{ file: ITEMS, line: 2 }]);
  });
});

describe("what the check cannot read counts as the level", () => {
  const wrong = `export const list = (subject) => sql\`SELECT 1 ${FROM} WHERE a.permission = 'admin' AND \${itemCondition(subject)}\`;`;
  const right = wrong.replace("a.permission", "${itemLevel(subject)}");

  // The first two are how this repository names a column of an alias.
  for (const column of [
    "sql`${sql(`${alias}.permission`)}`",
    "sql(`${alias}.permission`)",
    "sql`${sql(alias)}.permission`",
    'sql.unsafe("a.permission")',
    "levelOf(alias)",
    "alias ? null : levelOf(alias)",
  ])
    test(`the column of the shared condition is ${column}`, () => {
      const accessFile = access(column).replace("accessRow = ()", 'accessRow = (alias = "a")');
      expect(linesOf(wrong, accessFile)).toEqual(["items:2"]);
      expect(linesOf(right, accessFile)).toEqual([]);
    });

  for (const level of [
    '${sql("a.permission")}',
    '${sql.unsafe("a.permission")}',
    "${sql(`${alias}.permission`)}",
    "${sql(alias)}.permission",
  ])
    test(`the query compares ${level}`, () => {
      const query = `const alias = "a";\n${wrong.replace("a.permission", level)}`;
      expect(linesOf(query)).toEqual(["items:3"]);
      expect(linesOf(query.replace("= 'admin'", "<> 'none'"))).toEqual([]);
      expect(linesOf(query, access("null"))).toEqual([]);
    });

  test("the condition is a parameter with a default value", () => {
    expect(
      linesOf(`const read = (match = sql\`true\`) => sql\`SELECT 1 ${FROM} WHERE a.permission = 'admin' AND \${match}\`;
export const mine = (subject) => read(itemCondition(subject));`),
    ).toEqual(["items:2"]);
  });
});

describe("a query is fine", () => {
  test("when it takes the level from the shared function", () => {
    expect(
      linesOf(`export const list = (subject) => sql\`SELECT max(\${itemLevel(subject)}) AS permission ${FROM}
  WHERE \${itemLevel(subject)} IN ('write', 'admin') AND \${itemCondition(subject)} ORDER BY permission\`;`),
    ).toEqual([]);
  });

  test("when it asks for no more than View", () => {
    for (const level of ["a.permission <> 'none'", "a.permission IN ('read', 'write', 'admin')", "a.permission >= 'read'"])
      expect(linesOf(`export const list = (subject) => sql\`SELECT 1 ${FROM} WHERE ${level} AND \${itemCondition(subject)}\`;`)).toEqual(
        [],
      );
  });

  test("when its condition says that public entries do not count", () => {
    const query = `export const list = (subject) => sql\`SELECT a.permission ${FROM} WHERE \${itemCondition(subject)}\`;`;
    expect(linesOf(query)).toHaveLength(1);
    expect(linesOf(query, access("null"))).toEqual([]);
  });

  test("when the level belongs to another SELECT, or no shared condition stands in the statement", () => {
    expect(
      linesOf(`export const list = (subject) => sql\`SELECT (SELECT count(*) FROM auth.access a WHERE a.permission = 'admin') AS managers
  FROM demo.items i WHERE EXISTS (SELECT 1 ${FROM} WHERE \${itemCondition(subject)})\`;
export const entries = (id) => sql\`SELECT a.id, a.permission ${FROM} WHERE ia.item_id = \${id}\`;`),
    ).toEqual([]);
  });
});

test("an allowed query needs the right number, and an outdated allowance is a finding", () => {
  const source = `${access()}\nexport const admin = (subject) => sql\`SELECT 1 ${FROM} WHERE a.permission = 'admin' AND \${itemCondition(subject)}\`;`;
  const check = (count: number) => checkAccessEntryLevels([{ file: ACCESS, source }], { [ACCESS]: { count, why: "test" } });
  expect(check(0)).toHaveLength(1);
  expect(check(1)).toEqual([]);
  expect(check(2)[0]?.message).toContain("lower the count");
});
