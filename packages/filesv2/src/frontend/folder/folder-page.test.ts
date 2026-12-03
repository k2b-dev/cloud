import { expect, test } from "bun:test";
import { testActor, testCall } from "../../../test/files-call";
import type { DirectoryResult, FileEntry } from "../../contracts";
import { bases } from "../start/files-start.fixture";
import { TREE_LEVELS, TREE_RESTART } from "./folder-model";
import { loadFolder } from "./folder-page";
import { folderQuery } from "./folder-query";

// The sidebar's way down to a folder deeper than the levels the server reads, through a level whose folders are read
// but do not hold the way down on their first page, and one that could not be read.

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const folder = (path: string): FileEntry => ({
  name: path.split("/").at(-1)!,
  path,
  directory: true,
  size: 0,
  modified: "2026-12-01T10:00:00Z",
});

test("every level of a deep folder's way down holds the folder that leads on; deeper levels load their others later", async () => {
  const parts = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const path = parts.join("/");
  const listed: string[] = [];
  const list = async (input: { path?: string; type?: string }): Promise<DirectoryResult> => {
    const at = input.path ?? "";
    if (input.type === "directories") listed.push(at);
    // "a" holds "a/b" only on a later page; "a/b/c" cannot be read
    if (at === "a/b/c" && input.type === "directories") throw new Error("unavailable");
    const items =
      at === "a"
        ? [folder("a/aa"), folder("a/ab")]
        : at === path
          ? []
          : [folder(`${at ? `${at}/` : ""}${parts[at.split("/").filter(Boolean).length]}`)];
    return { base: werkstatt, path: at, items, next: at === "a" ? "cursor" : null, readme: null };
  };
  const service: Parameters<typeof loadFolder>[2] = {
    bases: async () => ({ items: bases, issues: [], editor: null }),
    listMany: async (_call, inputs) => Promise.allSettled(inputs.map((input) => list(input))),
    search: async () => {
      throw new Error("no search");
    },
    activity: async () => ({
      items: [],
      next: null,
      visibleCount: 0,
      batches: [],
      exhausted: true,
      scanLimitReached: false,
      searchLimitReached: false,
    }),
    activeShareCount: async () => 0,
    preview: async () => {
      throw new Error("no preview");
    },
  };
  const props = await loadFolder(
    testCall(testActor),
    { baseId: werkstatt.id, path, state: folderQuery("de").reset(), now: "2026-12-02T10:00:00Z", timeZone: "Europe/Berlin" },
    service,
  );
  // the server reads the folders of the first levels only, one listing each
  expect(listed).toEqual(["", "a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e"].slice(0, TREE_LEVELS));
  const tree = new Map(props!.tree.map(([key, page]) => [key.split("\u0000")[1], page]));
  expect([...tree.keys()]).toEqual(["", "a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e", "a/b/c/d/e/f", "a/b/c/d/e/f/g"]);
  // a level whose first page lacks the way down holds it after its folders, and keeps its own continuation
  expect(tree.get("a")).toEqual({
    items: [
      { name: "aa", path: "a/aa" },
      { name: "ab", path: "a/ab" },
      { name: "b", path: "a/b" },
    ],
    next: "cursor",
  });
  // a level that could not be read, and every level below the read ones, holds the way down alone
  expect(tree.get("a/b/c")).toEqual({ items: [{ name: "d", path: "a/b/c/d" }], next: TREE_RESTART });
  expect(tree.get("a/b/c/d/e/f/g")).toEqual({ items: [{ name: "h", path }], next: TREE_RESTART });
});
