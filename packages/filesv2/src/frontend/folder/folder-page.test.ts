import { expect, test } from "bun:test";
import { testActor, testCall } from "../../../test/files-call";
import type { DirectoryResult, FileEntry } from "../../contracts";
import { bases } from "../start/files-start.fixture";
import { keptLevels, OPEN_LEVELS, TREE_LEVELS, TREE_RESTART } from "./folder-model";
import { loadFolder, openLevels } from "./folder-page";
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
    storagePeople: async () => null,
    entry: async () => {
      throw new Error("not read");
    },
    versions: async () => [],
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

test("the address keeps whole branches at the budget: a level never stands there without its parent", () => {
  const top = "F";
  const at = (...below: string[]) => below.map((path) => `${top}/${path}`);
  // a level below a level, then five beside it: the oldest without an open level below it leaves, its parent stays
  const nested = keptLevels(top, at("A", "A/Kind", "B", "C", "D", "E", "G"));
  expect(nested).toEqual(at("A", "B", "C", "D", "E", "G"));
  // seven levels inside each other: the deepest leaves, the way down to it stays whole
  const chain = Array.from({ length: 7 }, (_, index) => `${top}/${["a", "b", "c", "d", "e", "f", "g"].slice(0, index + 1).join("/")}`);
  expect(keptLevels(top, chain)).toEqual(chain.slice(0, OPEN_LEVELS));
  // seven beside each other: the first opened leaves
  expect(keptLevels(top, at("R1", "R2", "R3", "R4", "R5", "R6", "R7"))).toEqual(at("R2", "R3", "R4", "R5", "R6", "R7"));
  // a level whose parent was shut does not stand in the address
  expect(keptLevels(top, at("A/Kind", "B"))).toEqual(at("B"));
  // what the address keeps, the server reads again whole
  for (const kept of [nested, chain.slice(0, OPEN_LEVELS)])
    expect(
      openLevels(
        top,
        kept.map((path) => path.slice(top.length + 1)),
      ),
    ).toEqual(kept);
});

test("an open level the server could not read stays open, without its things, so the browser loads its start", async () => {
  const path = "Projekte";
  const service: Parameters<typeof loadFolder>[2] = {
    bases: async () => ({ items: bases, issues: [], editor: null }),
    listMany: async (_call, inputs) =>
      Promise.allSettled(
        inputs.map(async (input): Promise<DirectoryResult> => {
          if (input.path === `${path}/Kaputt`) throw new Error("unavailable");
          const items = input.path === path ? [folder(`${path}/Heil`), folder(`${path}/Kaputt`)] : [];
          return { base: werkstatt, path: input.path ?? "", items, next: null, readme: null };
        }),
      ),
    search: async () => {
      throw new Error("no search");
    },
    activity: async () => {
      throw new Error("no activity");
    },
    activeShareCount: async () => 0,
    storagePeople: async () => null,
    entry: async () => {
      throw new Error("not read");
    },
    versions: async () => [],
    preview: async () => {
      throw new Error("no preview");
    },
  };
  const props = await loadFolder(
    testCall(testActor),
    {
      baseId: werkstatt.id,
      path,
      state: folderQuery("de").reset(),
      layout: "tree",
      open: ["Heil", "Kaputt"],
      now: "2026-12-02T10:00:00Z",
      timeZone: "Europe/Berlin",
    },
    service,
  );
  expect(props!.open).toEqual([
    [`${path}/Heil`, { items: [], next: null }],
    [`${path}/Kaputt`, { items: [], next: TREE_RESTART }],
  ]);
});
