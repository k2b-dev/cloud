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

const header = { format: "cloud-files-save", version: 1, source: "cloud/users/alex:/", files: 1, folders: 1, missing: 0, bytes: 3 };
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

test("no name in a list leads out of its folder", async () => {
  for (const path of ["../x", "a/../../x", "/etc/passwd", "a//b", "a/./b", "a\0b"])
    await expect(read([header, { type: "folder", path: "Ordner" }, { ...file, path }])).rejects.toThrow("The list is damaged at line 3.");
  expect(["a\\b", "c:x", "NUL.txt", "end."].map((name) => unsafeSegment(name, "win32"))).toEqual([true, true, true, true]);
  expect(["a\\b", "c:x", "NUL.txt", "end."].map((name) => unsafeSegment(name, "linux"))).toEqual([false, false, false, false]);
});

test("a blocked folder holds back exactly what lies in it, and one command works with a folder at a time", async () => {
  const path = join(await newFolder(), "state.sqlite");
  const store = TreeStore.open(path)!;
  for (const name of ["a/1", "a/b/2", "a-c/3", "a0", "ab/4"]) store.put(name, { kind: "file", state: "present" });
  store.put("a", { kind: "folder", state: "present" });
  expect(store.block("a")).toBe(2);
  const blocked = [...store.pages("")].flat().filter((row) => row.state === "blocked");
  expect(blocked.map((row) => row.path)).toEqual(["a", "a/1", "a/b/2"]);
  expect(TreeStore.open(path)).toBeNull();
  store.close();
  const next = TreeStore.open(path)!;
  expect(next.run).toBe(2);
  expect(next.get("ab/4")?.kind).toBe("file");
  next.close();
});
