import { describe, expect, test } from "bun:test";
import { baseCodeOf } from "./code-nav";

const pages = {
  pages: [
    { title: null, path: "/", href: "/code/c_w7f3a9/", entrypoint: "pages/index.tsx", isRoot: true },
    { title: "Mahnliste", path: "/mahnliste", href: "/code/c_w7f3a9/mahnliste", entrypoint: "pages/mahnliste.tsx", isRoot: false },
    { title: null, path: "/export", href: "/code/c_w7f3a9/export", entrypoint: "pages/export.tsx", isRoot: false },
  ],
  hasMore: false,
};

describe("Grids v2 › the sidebar's Code of a base", () => {
  test("who manages the base sees Automationen even before Core answers; others once Core shows them the Code or its pages", () => {
    expect(baseCodeOf(true, null, null, "de")).toEqual({ attention: false, pages: [] });
    expect(baseCodeOf(false, null, null, "de")).toBeUndefined();
    expect(baseCodeOf(false, { visible: false, attention: false }, null, "de")).toBeUndefined();
    expect(baseCodeOf(false, { visible: false, attention: false }, { pages: [], hasMore: false }, "de")).toBeUndefined();
    expect(baseCodeOf(false, { visible: true, attention: true }, null, "de")).toEqual({ attention: true, pages: [] });
  });

  test("a member without Code rights sees the pages Core lists them, and Automationen without a dot", () => {
    const member = baseCodeOf(false, { visible: false, attention: false }, pages, "de");
    expect(member?.attention).toBe(false);
    expect(member?.pages.map((page) => page.href)).toEqual(pages.pages.map((page) => page.href));
    // Core did not answer about the Code in time: the listed pages still stand.
    expect(baseCodeOf(false, null, pages, "de")?.pages).toHaveLength(3);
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
