import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ListLine, readTreeList, TreeStore, unsafeSegment } from "./cli-tree-store";

const folders: string[] = [];
const newFolder = async () => {
  const folder = await mkdtemp(join(tmpdir(), "files-tree-"));
  folders.push(folder);
  return folder;
};
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const header = {
  format: "cloud-files-save",
  version: 1,
  source: "cloud/users/alex:/",
  files: 1,
  folders: 1,
  missing: 0,
  extra: 0,
  bytes: 3,
  neverListed: [],
};
const file = { type: "file", path: "Ordner/ü.txt", size: 3, sha256: "a".repeat(64) };
const read = async (lines: unknown[], end = "\n") => {
  const path = join(await newFolder(), "list.jsonl");
  await writeFile(path, lines.map((line) => JSON.stringify(line)).join("\n") + end);
  const found: ListLine[] = [];
  const list = readTreeList(path);
  for (;;) {
    const next = await list.next();
    if (next.done) return { found, header: next.value };
    found.push(next.value);
  }
};

test("a list is taken only whole", async () => {
  const folder = { type: "folder", path: "Ordner" };
  expect((await read([header, folder, file])).found.map(({ path }) => path)).toEqual(["Ordner", "Ordner/ü.txt"]);
  await expect(read([header, folder])).rejects.toThrow("The list is incomplete.");
  await expect(read([header, folder, file], "")).rejects.toThrow("The list is incomplete.");
  await expect(read([header, folder, { ...file, size: 4 }])).rejects.toThrow("The list is incomplete.");
  await expect(read([folder, file])).rejects.toThrow("is not the list of a saved storage");
  await expect(read([header, folder, { ...file, sha256: "x" }])).rejects.toThrow("The list is damaged at line 3.");
});

test("a problem is counted by the header and may have any name", async () => {
  const problems = [
    { type: "extra", path: "b.txt", reason: "it lies in the folder, but not in the storage" },
    { type: "missing", path: "/", reason: "entries can be missing" },
    { type: "missing", path: "..", reason: "this computer cannot store the name" },
  ];
  const lines = [{ type: "folder", path: "Ordner" }, file, ...problems];
  expect((await read([{ ...header, missing: 2, extra: 1 }, ...lines])).found.map(({ path }) => path)).toContain("/");
  for (const counted of [header, { ...header, missing: 2 }, { ...header, missing: 3 }])
    await expect(read([counted, ...lines])).rejects.toThrow("The list is incomplete.");
  // Several entries behind one path count each.
  const several = { type: "missing", path: "Gr\uFFFDn.txt", reason: "3 entries arrive under this name", entries: 3 };
  expect((await read([{ ...header, missing: 5, extra: 1 }, ...lines, several])).found.at(-1)).toEqual(several as ListLine);
  await expect(read([{ ...header, missing: 3, extra: 1 }, ...lines, several])).rejects.toThrow("The list is incomplete.");
});

test("no name in a list leads out of its folder", async () => {
  for (const path of ["../x", "a/../../x", "/etc/passwd", "a//b", "a/./b", "a\0b"])
    await expect(read([header, { type: "folder", path: "Ordner" }, { ...file, path }])).rejects.toThrow("The list is damaged at line 3.");
  expect(["a\\b", "c:x", "NUL.txt", "end."].map((name) => unsafeSegment(name, "win32"))).toEqual([true, true, true, true]);
  expect(["a\\b", "c:x", "NUL.txt", "end."].map((name) => unsafeSegment(name, "linux"))).toEqual([false, false, false, false]);
});

test("one command works with a folder at a time, and the next one finds what the last one stored", async () => {
  const path = join(await newFolder(), "state.sqlite");
  const store = TreeStore.open(path)!;
  store.put("a/1.txt", { kind: "file", size: 3, inode: "1:2", written: 1 });
  // SQLite would keep both bytes as the same character.
  for (const name of ["Gr\udcfcn", "Gr\udcf6n", "Gr\uFFFDn"]) store.put(name, { kind: "extra", reason: name });
  expect(store.problems().map(({ path }) => path)).toEqual(["Gr\udcf6n", "Gr\udcfcn", "Gr\uFFFDn"]);
  expect(store.get("Gr\udcfcn")).toMatchObject({ path: "Gr\udcfcn", reason: expect.anything() });
  for (const name of ["Gr\udcfcn", "Gr\udcf6n", "Gr\uFFFDn"]) store.remove(name);
  expect(store.problems()).toEqual([]);
  expect(TreeStore.open(path)).toBeNull();
  store.close();
  const next = TreeStore.open(path)!;
  expect(next.run).toBe(2);
  // Only the run that wrote a file may take it back.
  expect(next.get("a/1.txt")).toMatchObject({ kind: "file", size: 3, run: 1, written: 0 });
  expect(next.withInode("1:2", "b.txt")).toEqual(["a/1.txt"]);
  next.close();
});
