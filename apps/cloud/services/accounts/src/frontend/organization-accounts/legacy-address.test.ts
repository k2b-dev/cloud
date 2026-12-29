import { describe, expect, test } from "bun:test";
import { accountRecordHref, legacyRecordHref } from "./legacy-address";

describe("the address of the record of a service account", () => {
  const account = "0b2f5c7e-0000-4000-8000-0000000000bb";
  test("a service account lives in the one account record", () => {
    expect(accountRecordHref(account)).toBe(`/app/accounts/users/${account}`);
  });
  test("its former page leads to its record and keeps the open key; order and page fall away", () => {
    const at = (query: string) => legacyRecordHref(account, new URLSearchParams(query));
    expect(at("")).toBe(`/app/accounts/users/${account}`);
    expect(at("sort=name&page=3")).toBe(`/app/accounts/users/${account}`);
    expect(at("sort=name&key=new&page=3")).toBe(`/app/accounts/users/${account}?key=new`);
    expect(at("key=4d1e8a20-0000-4000-8000-000000000001&sort=used")).toBe(
      `/app/accounts/users/${account}?key=4d1e8a20-0000-4000-8000-000000000001`,
    );
    // anything that is no key's id and not "new" falls away, so the record never opens a guess
    expect(at("key=a%26b%3Dc")).toBe(`/app/accounts/users/${account}`);
  });
});
