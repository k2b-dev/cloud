import { describe, expect, test } from "bun:test";
import { checkAccessGrantComparisons, grantComparisons } from "./access-grant-comparisons";

const found = (source: string) => grantComparisons(source).length;

describe("a comparison with the account of a grant", () => {
  test("counts on either side, with every alias and without one", () => {
    expect(found("sql`SELECT 1 FROM auth.access a WHERE a.service_account_id = ${id}`")).toBe(1);
    expect(found("sql`SELECT 1 FROM auth.access AS grants WHERE ${id}::uuid = grants.service_account_id`")).toBe(1);
    expect(found("sql`JOIN auth.access entry ON entry.service_account_id = account.id`")).toBe(1);
    expect(found("sql`SELECT 1 FROM auth.access WHERE permission = 'read' AND service_account_id = ${id}`")).toBe(1);
    expect(found("sql`a.service_account_id = ANY(${ids}::uuid[])`")).toBe(1);
    expect(found("sql`a.service_account_id IN (SELECT id FROM wanted)`")).toBe(1);
    expect(found("sql`a.service_account_id IS NOT DISTINCT FROM ${id}`")).toBe(1);
    expect(found("sql`EXISTS (SELECT 1 FROM auth.service_accounts sa WHERE sa.id = a.service_account_id AND sa.status = 'active')`")).toBe(
      1,
    );
    // The filters that gave a right in Mail and Files before.
    expect(found("sql`(NOT c.is_user AND a.service_account_id = c.user_id) OR (c.is_user AND a.user_id = c.user_id)`")).toBe(1);
  });

  test("does not count where nothing is compared with an account", () => {
    expect(found("sql`LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id`")).toBe(0);
    expect(found("sql`JOIN auth.service_accounts account ON a.service_account_id = account.id`")).toBe(0);
    expect(found("sql`SELECT a.service_account_id FROM auth.access a WHERE a.service_account_id IS NOT NULL`")).toBe(0);
    expect(found("sql`SELECT 1 FROM auth.service_account_credentials c WHERE c.service_account_id = ${id}`")).toBe(0);
    expect(
      found("columns: { serviceAccountId: sql`a.service_account_id`, basisId: sql`a.basis_id`, basisInherited: sql`a.basis_inherited` }"),
    ).toBe(0);
    expect(found("sql`UPDATE auth.access SET permission = 'read' WHERE id = ${id}`")).toBe(0);
  });

  test("is a finding, unless the file may hold it, and an outdated allowance is one, too", () => {
    const source = "sql`\n  SELECT 1 FROM auth.access a\n  WHERE a.service_account_id = ${id}`";
    const check = (count?: number) =>
      checkAccessGrantComparisons([{ file: "apps/x.ts", source }], count === undefined ? {} : { "apps/x.ts": { count, why: "test" } });
    expect(check()).toMatchObject([{ file: "apps/x.ts", line: 3 }]);
    expect(check(1)).toEqual([]);
    expect(check(2)[0]?.message).toContain("lower the count");
    expect(checkAccessGrantComparisons([], { "apps/gone.ts": { count: 1, why: "test" } })[0]?.message).toContain("remove it");
  });
});
