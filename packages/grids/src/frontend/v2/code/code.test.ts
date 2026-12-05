import { describe, expect, test } from "bun:test";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { WERKSTATT_CODE_ACCOUNT, WERKSTATT_CODE_GRANT } from "../_fixtures/code";
import { baseCodeOf } from "./code-nav";
import { missingCodeGrant } from "./grant";

const pages = {
  pages: [
    { title: null, path: "/", href: "/code/c_w7f3a9/", entrypoint: "pages/index.tsx", isRoot: true },
    { title: "Mahnliste", path: "/mahnliste", href: "/code/c_w7f3a9/mahnliste", entrypoint: "pages/mahnliste.tsx", isRoot: false },
    { title: null, path: "/export", href: "/code/c_w7f3a9/export", entrypoint: "pages/export.tsx", isRoot: false },
  ],
  hasMore: false,
};

describe("Grids v2 › the sidebar's Code of a base", () => {
  test("who manages the base sees Automationen even before Core answers; others only once Core lets them see the Code", () => {
    expect(baseCodeOf(true, null, null, "de")).toEqual({ attention: false, pages: [] });
    expect(baseCodeOf(false, null, null, "de")).toBeUndefined();
    expect(baseCodeOf(false, { visible: false, attention: false }, pages, "de")).toBeUndefined();
    expect(baseCodeOf(false, { visible: true, attention: true }, null, "de")).toEqual({ attention: true, pages: [] });
  });

  test("a page without a title reads Startseite at the root, else its path", () => {
    expect(baseCodeOf(true, { visible: true, attention: false }, pages, "de")?.pages).toEqual([
      { title: "Startseite", href: "/code/c_w7f3a9/" },
      { title: "Mahnliste", href: "/code/c_w7f3a9/mahnliste" },
      { title: "/export", href: "/code/c_w7f3a9/export" },
    ]);
    expect(baseCodeOf(true, null, pages, "en")?.pages[0]?.title).toBe("Home page");
  });
});

describe("Grids v2 › Edit for the base's Code account", () => {
  const grant = (permission: AccessEntry["permission"]): AccessEntry => ({
    id: "77777777-7777-4777-8777-777777777777",
    principal: WERKSTATT_CODE_ACCOUNT.principal,
    permission,
    displayName: WERKSTATT_CODE_ACCOUNT.display.displayName,
    createdAt: "2026-12-05T09:00:00.000Z",
  });

  test("an active account without Edit or Manage gets Edit proposed", () => {
    expect(missingCodeGrant(WERKSTATT_CODE_ACCOUNT, [])).toEqual(WERKSTATT_CODE_GRANT);
    expect(missingCodeGrant(WERKSTATT_CODE_ACCOUNT, [grant("read")])).toEqual(WERKSTATT_CODE_GRANT);
  });

  test("a direct Edit or Manage, no account or a disabled one proposes nothing", () => {
    expect(missingCodeGrant(WERKSTATT_CODE_ACCOUNT, [grant("write")])).toEqual([]);
    expect(missingCodeGrant(WERKSTATT_CODE_ACCOUNT, [grant("admin")])).toEqual([]);
    expect(missingCodeGrant(null, [])).toEqual([]);
    expect(missingCodeGrant({ ...WERKSTATT_CODE_ACCOUNT, status: "disabled" }, [])).toEqual([]);
  });
});
