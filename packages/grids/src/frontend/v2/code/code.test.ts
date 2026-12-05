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
