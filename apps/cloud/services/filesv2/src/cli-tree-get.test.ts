import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { hc } from "hono/client";
import type { AdminBrowseResult, AdminEntry } from "./contracts";

/**
 * A disk that keeps names as they are written but takes some for the same, as Windows, macOS and external disks do:
 * capital letters, composed letters, and a dot at the end. Only paths below a folder that a test names behave so.
 */
let forgiving: { root: string; names: Map<string, string> } | null = null;
const onDisk = (path: string, create = false): string => {
  if (!forgiving || !path.startsWith(`${forgiving.root}/`)) return path;
  const parent = onDisk(dirname(path));
  const key = join(parent, basename(path).normalize("NFC").toLowerCase().replace(/\.+$/, ""));
  const known = forgiving.names.get(key);
  if (known) return known;
  const actual = join(parent, basename(path));
  if (create) forgiving.names.set(key, actual);
  return actual;
};
const real = { ...fs };
mock.module("node:fs", () => ({
  ...real,
  lstatSync: (path: string, options: { bigint: true }) => real.lstatSync(onDisk(path), options),
  linkSync: (from: string, to: string) => real.linkSync(from, onDisk(to, true)),
  mkdirSync: (path: string, options: fs.MakeDirectoryOptions) => real.mkdirSync(onDisk(path, true), options),
}));
const waits: number[] = [];
let realPauses = false;
const wait = { ...(await import("./cli-wait")) };
mock.module("./cli-wait", () => ({
  ...wait,
  pause: async (ms: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    waits.push(ms);
    if (realPauses) await wait.pause(ms, signal);
  },
}));
/** Every limit of time runs a hundred times faster: 60 seconds are 0.6. */
const shortLimits = () => {
  const limit = AbortSignal.timeout.bind(AbortSignal);
  return spyOn(AbortSignal, "timeout").mockImplementation((ms) => limit(ms / 100));
};
const { saveTree } = await import("./cli-tree-get");

const folders: string[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];
const newFolder = async () => {
  const folder = await mkdtemp(join(tmpdir(), "files-save-"));
  folders.push(folder);
  return folder;
};
afterEach(async () => {
  forgiving = null;
  waits.length = 0;
  realPauses = false;
  mock.restore();
  for (const server of servers.splice(0)) await server.stop(true);
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

type Stored = { content: string; revision: string; modified?: string };
type Answer = Response | undefined | Promise<Response | undefined>;
/** A storage in memory behind the two routes that a save calls. `entries`, `lease` and `content` step in front of an answer. */
function storage(files: Record<string, string>, pageSize = 50) {
  const stored = new Map<string, Stored>(Object.entries(files).map(([path, content]) => [path, { content, revision: "1" }]));
  const emptyFolders = new Set<string>();
  /** More entries that arrive under the path of a file or folder, because their names are not UTF-8. */
  const twins = new Map<string, number>();
  const hooks: {
    entries?: (path: string, after: string | null) => Answer;
    lease?: (path: string, signal: AbortSignal | null | undefined) => Answer;
    content?: (path: string) => Answer;
  } = {};
  const requests = { entries: [] as string[], leases: [] as string[], other: [] as string[] };
  const list = (folder: string): AdminEntry[] => {
    const prefix = folder ? `${folder}/` : "";
    const found = new Map<string, AdminEntry>();
    const directory = (name: string) =>
      found.set(name, { name, path: prefix + name, directory: true, size: 0, modified: "2026-05-15T12:00:00Z" });
    for (const [path, { content, revision, modified = "2026-05-15T12:00:00Z" }] of stored) {
      if (!path.startsWith(prefix)) continue;
      const name = path.slice(prefix.length);
      if (name.includes("/")) directory(name.slice(0, name.indexOf("/")));
      else
        found.set(name, {
          name,
          path,
          directory: false,
          size: Buffer.byteLength(content),
          modified,
          revision,
        });
    }
    for (const path of emptyFolders)
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) directory(path.slice(prefix.length));
    return [...found.values()]
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .flatMap((item) => Array.from({ length: 1 + (twins.get(item.path) ?? 0) }, () => item));
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname.slice(1));
      return (await hooks.content?.(path)) ?? new Response(stored.get(path)?.content ?? null, { status: stored.has(path) ? 200 : 404 });
    },
  });
  servers.push(server);
  const cloud = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname === "/api/filesv2/admin/entries" && (init?.method ?? "GET") === "GET") {
      const path = url.searchParams.get("path") ?? "";
      const after = url.searchParams.get("after");
      requests.entries.push(path);
      const answer = await hooks.entries?.(path, after);
      if (answer) return answer;
      const items = list(path);
      if (path !== "" && items.length === 0 && !emptyFolders.has(path)) return refusal(404, "The file or folder was not found.");
      const start = Number(after ?? 0);
      const size = Math.min(pageSize, Number(url.searchParams.get("limit") ?? 50));
      const next = start + size < items.length ? String(start + size) : null;
      return Response.json({ items: items.slice(start, start + size), next } satisfies Pick<AdminBrowseResult, "items" | "next">);
    }
    if (url.pathname === "/api/filesv2/admin/download" && init?.method === "POST") {
      const { path }: { path: string } = JSON.parse(String(init.body));
      requests.leases.push(path);
      const url = `${server.url}${path.split("/").map(encodeURIComponent).join("/")}`;
      return (await hooks.lease?.(path, init.signal)) ?? Response.json({ url, method: "GET", expires: "2099-01-01T00:00:00Z" });
    }
    requests.other.push(`${init?.method} ${url.pathname}`);
    return new Response(null, { status: 404 });
  };
  const ctx: CloudCliContext = {
    args: [],
    flags: {},
    options: { profile: "test", server: "http://cloud.test", token: "token", output: "json", locale: "en" },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: ((base: string) => hc(`http://cloud.test${base}`, { fetch: cloud })) as CloudCliContext["createApiClient"],
    fetch: async () => {
      throw new Error("Unexpected fetch");
    },
    readJson: async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(`${response.status} ${body.message}`);
      return body;
    },
    print: () => {},
    write: async () => {},
    error: () => {},
    json: () => {},
    jsonLine: () => {},
    table: () => {},
  };
  /** Whoever has only the folder learns the same as whoever saw the command: each of its problems is a line of the list. */
  const save = async (output: string, path = "") => {
    const locator = { area: "cloud", kind: "users", name: "alex" } as const;
    const saved = await saveTree(ctx, { locator, path, source: `cloud/users/alex:/${path}`, output });
    const [header, ...lines] = await listOf(output);
    const named = lines.filter((line) => line.reason !== undefined);
    expect(named.map(({ type: _type, ...problem }) => problem)).toEqual(saved.problems);
    expect(header.missing + header.extra).toBe(saved.problems.reduce((sum, { entries }) => sum + (entries ?? 1), 0));
    expect(header.neverListed).toEqual(saved.neverListed);
    return saved;
  };
  return { stored, emptyFolders, twins, hooks, requests, save };
}
const refusal = (status: number, message = "refused") => Response.json({ message }, { status });
const listOf = async (folder: string) =>
  (await readFile(join(folder, "list.jsonl"), "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
const reasons = (saved: { problems: { path: string; reason: string }[] }) =>
  Object.fromEntries(saved.problems.map(({ path, reason }) => [path, reason]));

test("two names that this computer takes for one file: the first is saved and the second named, also when both arrive at once", async () => {
  const files = {
    "Bericht.txt": "eins",
    // Nothing but the disk itself knows that these are the same, so both downloads run at the same time.
    "Bericht.txt.": "zwei",
    "Gleich.txt": "gleich",
    "Gleich.txt.": "gleich",
    "Ordner/a.txt": "a",
    "ordner/b.txt": "b",
    "Übung.txt": "zusammengesetzt",
    "U\u0308bung.txt": "zerlegt",
    "README.txt": "groß",
    "readme.txt": "klein",
  };
  const cloud = storage(files);
  const folder = await newFolder();
  forgiving = { root: join(folder, "files"), names: new Map() };
  const both = Promise.withResolvers<void>();
  const arriving = new Set<string>();
  let together = 0;
  cloud.hooks.content = async (path) => {
    if (!path.startsWith("Bericht") && !path.startsWith("Gleich")) return undefined;
    arriving.add(path);
    together = Math.max(together, arriving.size);
    if (arriving.size === 4) both.resolve();
    await both.promise;
    return undefined;
  };
  const saved = await cloud.save(folder);
  expect(together).toBe(4);

  const names = await readdir(join(folder, "files"));
  const listed = await listOf(folder);
  const files1 = listed.filter((line) => line.type === "file");
  // Each local file stands in the list once, with the hash of the bytes that lie there.
  expect(files1.map((line) => line.path).sort()).toEqual([...names.filter((name) => name !== "Ordner"), "Ordner/a.txt"].sort());
  for (const line of files1) {
    const bytes = await readFile(join(folder, "files", line.path));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(line.sha256);
    expect(bytes.toString()).toBe(files[line.path as keyof typeof files]);
  }
  // Every other name is a named gap: nothing is lost in silence.
  const missing = Object.keys(files).filter((path) => !files1.some((line) => line.path === path) && path !== "ordner/b.txt");
  expect(saved.problems.map(({ path }) => path).sort()).toEqual([...missing, "ordner"].sort());
  for (const { reason } of saved.problems) expect(reason).toContain("this computer takes the name for the same as");
  // Where the command itself knows that names are alike, the first one always wins.
  expect(reasons(saved)).toMatchObject({
    "readme.txt": 'this computer takes the name for the same as "README.txt", which is saved already',
    ordner: 'this computer takes the name for the same as "Ordner", which is saved already (the folder with everything in it)',
  });
  // A second run finds the same.
  expect((await cloud.save(folder)).problems).toEqual(saved.problems);
  expect(await listOf(folder)).toEqual(listed);
});

test("a folder of 10,000 files is listed page by page and as a whole before its first download", async () => {
  const total = 10_000;
  const cloud = storage(Object.fromEntries(Array.from({ length: total }, (_, index) => [`${String(index).padStart(5, "0")}.txt`, "x"])));
  const pages: number[] = [];
  let listedBefore = 0;
  let running = 0;
  let mostAtOnce = 0;
  cloud.hooks.entries = (_path, after) => {
    pages.push(Number(after ?? 0));
    return undefined;
  };
  // Without content: the sizes and the disk are the subject of other tests.
  cloud.hooks.lease = async () => {
    listedBefore ||= pages.length;
    mostAtOnce = Math.max(mostAtOnce, ++running);
    await Bun.sleep(0);
    running--;
    return refusal(409, "The file is damaged.");
  };
  const folder = await newFolder();
  const saved = await cloud.save(folder);
  expect(pages).toHaveLength((2 * total) / 50);
  // No download lies between two pages, because the file server keeps a listing for a minute at most.
  expect(listedBefore).toBe(total / 50);
  expect(mostAtOnce).toBe(4);
  // Not one of them is lost, neither in the answer nor in the list.
  expect(saved.problems).toHaveLength(total);
  expect((await listOf(folder)).filter((line) => line.type === "missing")).toHaveLength(total);
}, 20_000);

test("a server with too many requests is waited for, and a lease that ran out is asked for again", async () => {
  const cloud = storage({ "a.txt": "a", "b/c.txt": "c" });
  const busy = { entries: 6, lease: 6, content: 6 };
  const refuse = (kind: keyof typeof busy) =>
    busy[kind]-- > 0 ? new Response("{}", { status: 429, headers: { "retry-after": "7" } }) : undefined;
  cloud.hooks.entries = () => refuse("entries");
  cloud.hooks.lease = () => refuse("lease");
  let expired = 2;
  cloud.hooks.content = () => refuse("content") ?? (expired-- > 0 ? new Response("expired", { status: 403 }) : undefined);
  const folder = await newFolder();
  const saved = await cloud.save(folder);
  expect(saved).toMatchObject({ files: 2, folders: 1, problems: [] });
  expect(waits).toEqual(Array.from({ length: 18 }, () => 7_000));
  expect(cloud.requests.leases.length).toBe(2 + 6 + 6 + 2);
});

test("the time that a server asks to wait never counts against the limit of a request", async () => {
  const cloud = storage({ "a.txt": "a", "b.txt": "b" });
  const limits = shortLimits();
  realPauses = true;
  const busy = { entries: 4, lease: 4 };
  // Four times 0.3 seconds are twice the limit.
  const refuse = (kind: keyof typeof busy) =>
    busy[kind]-- > 0 ? new Response("{}", { status: 429, headers: { "retry-after": "0.3" } }) : undefined;
  cloud.hooks.entries = () => refuse("entries");
  cloud.hooks.lease = (path) => (path === "a.txt" ? refuse("lease") : undefined);
  expect(await cloud.save(await newFolder())).toMatchObject({ files: 2, problems: [] });
  expect(waits.filter((ms) => ms === 300)).toHaveLength(8);
  expect(limits).toHaveBeenCalledWith(60_000);
});

test("a Cloud that takes requests and does not answer stops the save with one message", async () => {
  const cloud = storage(Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`${index}.txt`, "x"])));
  shortLimits();
  cloud.hooks.lease = (_path, signal) =>
    new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const folder = await newFolder();
  await expect(cloud.save(folder)).rejects.toThrow(
    "No response from Cloud within 60 seconds. It is incomplete. Run the same command again",
  );
  expect(await readdir(folder)).not.toContain("list.jsonl");
});

test("a listing that the file server breaks off begins again; if that never ends, the folder is named and the list says so", async () => {
  const many = Object.fromEntries(Array.from({ length: 26 }, (_, index) => [`Ordner/${String(index).padStart(2, "0")}.txt`, "x"]));
  const cloud = storage({ ...many, ...Object.fromEntries(Object.keys(many).map((path) => [path.slice(7), "y"])) }, 10);
  let broken = 6;
  const changed = () => refusal(409, "The folder or filters changed. Reload the first page.");
  cloud.hooks.entries = (_path, after) => (after === "20" && broken-- > 0 ? changed() : undefined);
  expect(await cloud.save(await newFolder())).toMatchObject({ files: 52, folders: 1, kept: 0, problems: [] });

  // One folder never comes to its end. What was read of it is saved, and nothing is called new that was there all the time.
  const reason = "the file server broke off the listing again and again, as it does when anybody changes files there";
  const partly = `${reason} (entries of this folder can be missing)`;
  cloud.hooks.entries = (path, after) => (path === "Ordner" && after === "10" ? changed() : undefined);
  const inside = await newFolder();
  const part = await cloud.save(inside);
  expect(part).toMatchObject({ files: 36, problems: [{ path: "Ordner", reason: partly }] });
  cloud.hooks.entries = (path, after) => (path === "" && after === "10" ? changed() : undefined);
  const top = await newFolder();
  expect(await cloud.save(top)).toMatchObject({ files: 10, problems: [{ path: "/", reason: partly }] });
  expect((await listOf(top))[0]).toMatchObject({ files: 10, missing: 1, extra: 0 });
  // The next run finds a quiet server and completes both.
  cloud.hooks.entries = undefined;
  expect(await cloud.save(inside)).toMatchObject({ files: 52, folders: 1, kept: 36, problems: [] });
  expect(await cloud.save(top)).toMatchObject({ files: 52, folders: 1, kept: 10, problems: [] });
});

test("a second look that is refused stands in the list, for a folder and for the saved folder itself", async () => {
  const cloud = storage({ "a.txt": "a", "Ordner/b.txt": "b" });
  for (const [refused, name] of [
    ["Ordner", "Ordner"],
    ["", "/"],
  ]) {
    let looks = 0;
    cloud.hooks.entries = (path) => (path === refused && ++looks === 2 ? refusal(409, "The folder is damaged.") : undefined);
    const saved = await cloud.save(await newFolder());
    expect(saved.files).toBe(2);
    expect(reasons(saved)).toEqual({
      [name!]: "The folder is damaged. (the folder was saved, but not compared with the storage again)",
    });
  }
});

test("files and folders keep their dates, and a second run loads nothing again because of them", async () => {
  const cloud = storage({ "alt.txt": "alt", "Ordner/tief/b.txt": "b" });
  const folder = await newFolder();
  expect(await cloud.save(folder)).toMatchObject({ files: 2, folders: 2, problems: [] });
  const date = "2026-05-15T12:00:00Z";
  const dates = () =>
    Promise.all(
      ["alt.txt", "Ordner", "Ordner/tief", "Ordner/tief/b.txt"].map(async (path) => (await stat(join(folder, "files", path))).mtime),
    );
  expect((await dates()).map((mtime) => mtime.getTime())).toEqual(Array(4).fill(Date.parse(date)));
  for (const line of (await listOf(folder)).slice(1)) expect(line.modified).toBe(date);
  cloud.stored.set("Ordner/neu.txt", { content: "neu", revision: "1" });
  cloud.requests.leases.length = 0;
  expect(await cloud.save(folder)).toMatchObject({ files: 3, kept: 2, problems: [] });
  expect(cloud.requests.leases).toEqual(["Ordner/neu.txt"]);
  expect((await dates()).map((mtime) => mtime.getTime())).toEqual(Array(4).fill(Date.parse(date)));
});

test("a store that does not answer, or a role that ended, stops the save instead of naming every file as missing", async () => {
  const files = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`${index + 10}.txt`, "x"]));
  const cloud = storage(files);
  cloud.hooks.content = (path) => (path > "13" ? new Response(null, { status: 503 }) : undefined);
  const folder = await newFolder();
  await expect(cloud.save(folder)).rejects.toThrow(
    "The file server or the object storage does not answer. It is incomplete. Run the same command again to continue.",
  );
  expect(await readdir(folder)).not.toContain("list.jsonl");
  cloud.hooks.content = undefined;
  let allowed = 5;
  const role = () => (allowed-- > 0 ? undefined : refusal(403, "Only administrators may do this."));
  cloud.hooks.lease = role;
  cloud.hooks.entries = role;
  await expect(cloud.save(folder)).rejects.toThrow("Only administrators may do this. It is incomplete.");
  cloud.hooks.lease = undefined;
  cloud.hooks.entries = undefined;
  expect(await cloud.save(folder)).toMatchObject({ files: 20, problems: [] });
  // One file that nobody may read is still only one file.
  cloud.stored.set("99.txt", { content: "x", revision: "1" });
  cloud.hooks.lease = (path) => (path === "99.txt" ? refusal(403, "The file server refuses the file.") : undefined);
  expect(reasons(await cloud.save(folder))).toEqual({ "99.txt": "The file server refuses the file." });
});

test("what changes or comes while the storage is saved is named, and the next run completes the save", async () => {
  const cloud = storage({ "a.txt": "alt", "b.txt": "bleibt", "sub/c.txt": "c" });
  // The same size, so only the storage's own mark tells the difference.
  cloud.hooks.content = (path) => {
    if (path !== "sub/c.txt") return undefined;
    cloud.stored.set("a.txt", { content: "neu", revision: "2" });
    cloud.stored.set("neu.txt", { content: "neu", revision: "1" });
    cloud.stored.set("neu/d.txt", { content: "d", revision: "1" });
    return undefined;
  };
  const folder = await newFolder();
  const first = await cloud.save(folder);
  expect(reasons(first)).toEqual({
    "a.txt": "it changed while it was saved",
    "neu.txt": "it was added while the storage was saved",
    neu: "it was added while the storage was saved (the folder with everything in it)",
  });
  expect((await listOf(folder)).filter((line) => line.type === "missing").map((line) => line.path)).toEqual(["a.txt", "neu", "neu.txt"]);
  expect((await readdir(join(folder, "files"))).sort()).toEqual(["b.txt", "sub"]);
  cloud.hooks.content = undefined;
  expect(await cloud.save(folder)).toMatchObject({ files: 5, kept: 2, problems: [] });
  expect(await readFile(join(folder, "files", "a.txt"), "utf8")).toBe("neu");
});

test("a second save after the storage changed keeps every local file and names the difference", async () => {
  const cloud = storage({ "a.txt": "alt", "b.txt": "b", "weg.txt": "weg", "Ordner/c.txt": "c" });
  cloud.emptyFolders.add("leer");
  const folder = await newFolder();
  expect(await cloud.save(folder)).toMatchObject({ files: 4, folders: 2, problems: [] });
  cloud.stored.set("a.txt", { content: "neu und länger", revision: "2" });
  cloud.stored.set("d.txt", { content: "d", revision: "1" });
  cloud.stored.delete("weg.txt");
  // Written again with the same content: the storage has a new mark, and nothing differs.
  cloud.stored.set("b.txt", { content: "b", revision: "2" });
  // The folder cannot be read this time, so nothing is known about what an earlier run saved there.
  cloud.hooks.entries = (path) => (path === "Ordner" ? refusal(409, "The folder is damaged.") : undefined);
  await writeFile(join(folder, "files", "eigene.txt"), "von hier");
  const second = await cloud.save(folder);
  expect(reasons(second)).toEqual({
    "a.txt": "the folder already holds a different file with this name, which was not replaced",
    "eigene.txt": "it lies in the folder, but not in the storage",
    Ordner: "The folder is damaged. (the folder with everything in it)",
    "weg.txt": "it is no longer in the storage, but still in the folder",
  });
  expect(await readFile(join(folder, "files", "a.txt"), "utf8")).toBe("alt");
  expect(await readFile(join(folder, "files", "weg.txt"), "utf8")).toBe("weg");
  const listed = await listOf(folder);
  expect(listed.filter((line) => line.type === "file").map((line) => line.path)).toEqual(["Ordner/c.txt", "b.txt", "d.txt"]);
  expect(listed.filter((line) => line.type === "missing").map((line) => line.path)).toEqual(["Ordner", "a.txt"]);
});

test("no name and no link leads out of the folder, and nothing there is written over", async () => {
  const cloud = storage({ "Verweis/ziel.txt": "ziel", "da.txt": "aus der Ablage", "link.txt": "l", "ok.txt": "ok" });
  const [folder, outside] = [await newFolder(), await newFolder()];
  await mkdir(join(folder, "files"));
  await writeFile(join(outside, "fremd.txt"), "fremd");
  await symlink(outside, join(folder, "files", "Verweis"));
  await symlink(join(outside, "fremd.txt"), join(folder, "files", "link.txt"));
  await writeFile(join(folder, "files", "da.txt"), "von hier");
  const saved = await cloud.save(folder);
  expect(Object.keys(reasons(saved)).sort()).toEqual(["Verweis", "da.txt", "link.txt"]);
  expect(await readdir(outside)).toEqual(["fremd.txt"]);
  expect(await readFile(join(outside, "fremd.txt"), "utf8")).toBe("fremd");
  expect(await readFile(join(folder, "files", "da.txt"), "utf8")).toBe("von hier");

  // A link that takes the place of a folder while a file for it is on its way.
  const late = storage({ "sub/a.txt": "a" });
  const second = await newFolder();
  late.hooks.content = async () => {
    await rm(join(second, "files", "sub"), { recursive: true });
    await symlink(outside, join(second, "files", "sub"));
    return undefined;
  };
  expect(reasons(await late.save(second))).toMatchObject({ "sub/a.txt": expect.stringContaining("was not replaced") });
  expect(await readdir(outside)).toEqual(["fremd.txt"]);

  // Names that would leave the folder, or that no disk takes.
  const names = storage({ "ok.txt": "ok", ["ä".repeat(200)]: "zu lang für 255 Bytes" });
  names.hooks.entries = (path) =>
    path === ""
      ? Response.json({
          items: ["..", "ok.txt", "ä".repeat(200)].map((name) => ({
            name,
            path: name,
            directory: name === "..",
            size: Buffer.byteLength(names.stored.get(name)?.content ?? ""),
            modified: "2026-05-15T12:00:00Z",
            revision: "1",
          })),
          next: null,
        })
      : undefined;
  const refused = await newFolder();
  const third = await names.save(refused);
  expect(third.files).toBe(1);
  // The list with these names is one that the next run takes.
  expect((await names.save(refused)).problems).toEqual(third.problems);
  expect(Object.values(reasons(third))).toEqual([
    "this computer cannot store the name (the folder with everything in it)",
    "this computer cannot store the name",
  ]);
  // A path that does not belong to the folder that was asked for is an answer that nobody trusts.
  names.hooks.entries = () =>
    Response.json({ items: [{ name: "x", path: "../x", directory: false, size: 1, modified: "2026-05-15T12:00:00Z" }], next: null });
  await expect(names.save(await newFolder())).rejects.toThrow("Cloud sent an unexpected answer.");
});

test("a file of somebody else is refused as list and never removed", async () => {
  const cloud = storage({ "a.txt": "a" });
  const folder = await newFolder();
  await writeFile(join(folder, "list.jsonl"), "Einkaufsliste\n");
  await expect(cloud.save(folder)).rejects.toThrow();
  expect(await readFile(join(folder, "list.jsonl"), "utf8")).toBe("Einkaufsliste\n");
  const own = await newFolder();
  await cloud.save(own);
  await expect(cloud.save(own, "b")).rejects.toThrow("This folder holds the save of cloud/users/alex:/. Use a new folder");
});

test("a wrong address leaves nothing in the folder that keeps the right one out", async () => {
  const cloud = storage({ "a.txt": "a" });
  const folder = await newFolder();
  // The storage does not exist, the path is a file, or nobody answers: each time nothing was saved.
  for (const refused of [refusal(404, "Not found."), refusal(400, "Not a directory."), refusal(401, "Sign in again.")]) {
    cloud.hooks.entries = () => refused;
    await expect(cloud.save(folder, "falsch")).rejects.toThrow();
    expect(await readdir(folder)).toEqual(["files"]);
  }
  cloud.hooks.entries = undefined;
  expect(await cloud.save(folder)).toMatchObject({ files: 1, problems: [] });
  // As soon as a file lies there, the folder belongs to this storage, also without a list.
  const begun = await newFolder();
  const two = storage({ "a.txt": "a", "b.txt": "b" });
  two.hooks.lease = (path) => (path === "b.txt" ? Promise.resolve(refusal(401, "Sign in again.")) : undefined);
  await expect(two.save(begun)).rejects.toThrow("Sign in again.");
  await expect(two.save(begun, "b")).rejects.toThrow("This folder holds the save of cloud/users/alex:/. Use a new folder");
  two.hooks.lease = undefined;
  expect(await two.save(begun)).toMatchObject({ files: 2, problems: [] });
});

test("a link where the command keeps its own files is refused, and nothing outside changes", async () => {
  const cloud = storage({ "a.txt": "a" });
  const work = ".cloud-files-save";
  const own = ["state.sqlite", "state.sqlite-wal", "state.sqlite-shm", "state.sqlite-journal", "list.jsonl", "partial"];
  for (const place of [...own.map((name) => `${work}/${name}`), "list.jsonl", "files", work]) {
    // One link leads to nothing yet, and one to a file or folder that is there.
    for (const target of ["neu", "alt.txt", "ordner"]) {
      const [folder, outside] = [await newFolder(), await newFolder()];
      await writeFile(join(outside, "alt.txt"), "fremd");
      await mkdir(join(outside, "ordner"));
      if (place.startsWith(`${work}/`)) await mkdir(join(folder, work));
      await symlink(join(outside, target), join(folder, place));
      await expect(cloud.save(folder)).rejects.toThrow("Use a new folder.");
      expect((await readdir(outside)).sort()).toEqual(["alt.txt", "ordner"]);
      expect(await readdir(join(outside, "ordner"))).toEqual([]);
      expect(await readFile(join(outside, "alt.txt"), "utf8")).toBe("fremd");
    }
  }
  // A second name of a file outside is written through as well.
  const [folder, outside] = [await newFolder(), await newFolder()];
  await writeFile(join(outside, "leer"), "");
  await mkdir(join(folder, work));
  await link(join(outside, "leer"), join(folder, work, "state.sqlite"));
  await expect(cloud.save(folder)).rejects.toThrow("Use a new folder.");
  expect(await readFile(join(outside, "leer"), "utf8")).toBe("");
  expect(cloud.requests.leases).toEqual([]);
});

test("the trash of the storage stays out and the answer says so; a folder of a person with this name is saved", async () => {
  const cloud = storage({ "trash/alt.txt": "gelöscht", "Projekt/trash/entwurf.txt": "bleibt", "a.txt": "a" });
  const folder = await newFolder();
  expect(await cloud.save(folder)).toMatchObject({ files: 2, trashLeftOut: true, problems: [] });
  expect(await readdir(join(folder, "files"))).not.toContain("trash");
  expect(await readFile(join(folder, "files", "Projekt", "trash", "entwurf.txt"), "utf8")).toBe("bleibt");
  expect(cloud.requests.entries).not.toContain("trash");
  await expect(cloud.save(await newFolder(), "trash")).rejects.toThrow("The trash of a storage is not saved.");
  // A file is no trash.
  const odd = storage({ trash: "eine Datei" });
  expect(await odd.save(await newFolder())).toMatchObject({ files: 1, trashLeftOut: false, problems: [] });
  expect([...cloud.requests.other, ...odd.requests.other]).toEqual([]);
});

test("a file number that went to another file after an interruption is no second name", async () => {
  const cloud = storage({ "a.txt": "a", "b.txt": "b", "c.txt": "c" });
  const folder = await newFolder();
  cloud.hooks.lease = (path) => (path === "c.txt" ? Promise.resolve(refusal(401, "Sign in again.")) : undefined);
  await expect(cloud.save(folder)).rejects.toThrow("Sign in again.");
  cloud.hooks.lease = undefined;
  // The disk gives the number of a removed file to the next new one.
  const { Database } = await import("bun:sqlite");
  const state = new Database(join(folder, ".cloud-files-save", "state.sqlite"), { create: true });
  const inode = state.query<{ inode: string }, []>("SELECT inode FROM entries WHERE path = 'b.txt'").get();
  state.query("UPDATE entries SET inode = ? WHERE path = 'a.txt'").run(inode?.inode ?? null);
  state.close();
  expect(await cloud.save(folder)).toMatchObject({ files: 3, problems: [] });
});

/** Everything in which the folder differs from the storage as it is now, found without the command. */
async function differences(cloud: ReturnType<typeof storage>, folder: string) {
  const there = new Map<string, string>();
  const parents = (path: string) =>
    path
      .split("/")
      .slice(0, -1)
      .map((_, depth, all) => all.slice(0, depth + 1).join("/"));
  for (const [path, { content, modified = "2026-05-15T12:00:00Z" }] of cloud.stored) {
    for (const parent of parents(path)) there.set(parent, "folder");
    there.set(path, `${content} ${Date.parse(modified)}`);
  }
  for (const path of cloud.twins.keys()) there.set(path, "several");
  const here = new Map<string, string>();
  for (const entry of await readdir(join(folder, "files"), { recursive: true, withFileTypes: true })) {
    const full = join(entry.parentPath, entry.name);
    const path = full.slice(join(folder, "files").length + 1);
    here.set(path, entry.isDirectory() ? "folder" : `${await readFile(full, "utf8")} ${(await stat(full)).mtime.getTime()}`);
  }
  return [...new Set([...there.keys(), ...here.keys()])].filter((path) => there.get(path) !== here.get(path)).sort();
}

const newer = { revision: "2", modified: "2026-05-16T12:00:00Z" };
/** Every way in which one entry of a storage can become another one. `M/x.txt` is the entry, `M` its folder. */
const CHANGES: Record<string, (cloud: ReturnType<typeof storage>) => void> = {
  "a new file": ({ stored }) => stored.set("M/neu.txt", { content: "neu", ...newer }),
  "a new folder": ({ stored }) => stored.set("M/neu/n.txt", { content: "neu", ...newer }),
  "a file deleted": ({ stored }) => stored.delete("M/x.txt"),
  "a folder deleted": ({ stored }) => ["M/x.txt", "M/y.txt", "M/tief/t.txt"].forEach((path) => stored.delete(path)),
  "a second file under the name": ({ twins }) => twins.set("M/x.txt", 1),
  "a second folder under the name": ({ twins }) => twins.set("M/tief", 2),
  "a file becomes a folder": ({ stored }) => {
    stored.delete("M/x.txt");
    stored.set("M/x.txt/in.txt", { content: "in", ...newer });
  },
  "a folder becomes a file": ({ stored }) => {
    stored.delete("M/tief/t.txt");
    stored.set("M/tief", { content: "tief", ...newer });
  },
  "another size": ({ stored }) => stored.set("M/x.txt", { content: "viel länger", ...newer }),
  "another content of the same size": ({ stored }) => stored.set("M/x.txt", { content: "X", ...newer }),
  "another content of the same size and date": ({ stored }) => stored.set("M/x.txt", { content: "X", revision: "2" }),
  "only another date": ({ stored }) => stored.set("M/x.txt", { content: "x", revision: "1", modified: newer.modified }),
  "deleted and made anew": ({ stored }) => stored.set("M/x.txt", { content: "x", ...newer }),
  "a file renamed": ({ stored }) => {
    stored.delete("M/x.txt");
    stored.set("M/w.txt", { content: "x", revision: "1" });
  },
  "a file moved to a folder before": ({ stored }) => {
    stored.delete("M/x.txt");
    stored.set("A/x.txt", { content: "x", revision: "1" });
  },
  "a file moved to a folder after": ({ stored }) => {
    stored.delete("M/x.txt");
    stored.set("Z/x.txt", { content: "x", revision: "1" });
  },
};
const TOO_LATE = "during the last look, after its folder";
/** When it happens. The folders are read in the order "", A, M, M/tief, Z, first for the downloads and then once more. */
const MOMENTS: Record<string, (cloud: ReturnType<typeof storage>, change: () => void) => void> = {
  "before the listing": (_cloud, change) => change(),
  "between listing and download": ({ hooks }, change) => {
    hooks.lease = (path) => void (path === "M/x.txt" && change());
  },
  "during the download": ({ hooks, stored }, change) => {
    hooks.content = (path) => {
      if (path !== "M/x.txt") return undefined;
      const before = stored.get(path)!.content;
      change();
      return new Response(before);
    };
  },
  "after the download": ({ hooks }, change) => {
    let looks = 0;
    hooks.entries = (path) => void (path === "" && ++looks === 2 && change());
  },
  "during the last look, before its folder": ({ hooks }, change) => {
    let looks = 0;
    hooks.entries = (path) => void (path === "M" && ++looks === 2 && change());
  },
  [TOO_LATE]: ({ hooks }, change) => {
    let looks = 0;
    hooks.entries = (path) => void (path === "Z" && ++looks === 2 && change());
  },
};
const once = (run: () => void) => {
  let done = false;
  return () => {
    if (!done) run();
    done = true;
  };
};

/** Runs a save with one change at one moment and the next run after it. Returns the paths that each left without a word. */
async function changedAt(moment: string, name: string) {
  const cloud = storage({ "A/a.txt": "a", "M/x.txt": "x", "M/y.txt": "y", "M/tief/t.txt": "t", "Z/z.txt": "z" });
  MOMENTS[moment]!(
    cloud,
    once(() => CHANGES[name]!(cloud)),
  );
  const folder = await newFolder();
  const saveAndCompare = async () => {
    const named = (await cloud.save(folder)).problems.map(({ path }) => path);
    const different = await differences(cloud, folder);
    return { named, hidden: different.filter((path) => !named.some((problem) => `${path}/`.startsWith(`${problem}/`))) };
  };
  const first = await saveAndCompare();
  cloud.hooks.entries = cloud.hooks.lease = cloud.hooks.content = undefined;
  return { ...first, several: [...cloud.twins.keys()], next: (await saveAndCompare()).hidden };
}

test.each(Object.keys(CHANGES))(
  "the end of a save names every difference, at whatever moment it arose: %s",
  async (name) => {
    await Promise.all(
      Object.keys(MOMENTS).map(async (moment) => {
        const { named, hidden, several, next } = await changedAt(moment, name);
        // The next run finds a storage at rest, and nothing that differs stays without a name.
        expect({ moment, next }).toEqual({ moment, next: [] });
        if (moment === "before the listing") expect({ named, hidden }).toEqual({ named: several, hidden: [] });
        // Nobody can see what happens in a folder after the last look at it. A move is named where that look was still to come.
        else if (moment === TOO_LATE) expect(named).toEqual(name === "a file moved to a folder after" ? ["Z/x.txt"] : []);
        else {
          expect({ moment, named: named.length > 0 }).toEqual({ moment, named: true });
          const passed = name === "a file moved to a folder before" && moment.startsWith("during the last look");
          expect({ moment, hidden }).toEqual({ moment, hidden: passed ? ["A/x.txt"] : [] });
        }
      }),
    );
  },
  30_000,
);

test("entries that arrive under one name are counted and never taken for one", async () => {
  const cloud = storage({ "a.txt": "a", "Gr\uFFFDn.txt": "zwei", "M\uFFFD/b.txt": "b" });
  cloud.twins.set("Gr\uFFFDn.txt", 2);
  cloud.twins.set("M\uFFFD", 1);
  const folder = await newFolder();
  const several = (entries: number) =>
    `${entries} entries of the storage arrive under this name, probably because names are not UTF-8; only an administrator of the file server can tell them apart`;
  const saved = await cloud.save(folder);
  expect(saved).toMatchObject({ files: 1, folders: 0 });
  expect(saved.problems).toEqual([
    { path: "Gr\uFFFDn.txt", reason: several(3), entries: 3 },
    { path: "M\uFFFD", reason: several(2), entries: 2 },
  ]);
  expect((await listOf(folder))[0]).toMatchObject({ files: 1, missing: 5, extra: 0 });
  expect(cloud.requests.leases).toEqual(["a.txt"]);
  // The next run reads its own list, and a single entry is saved again as soon as the others have a readable name.
  cloud.twins.clear();
  expect(await cloud.save(folder)).toMatchObject({ files: 3, folders: 1, problems: [] });
});

test("a single name that is not UTF-8 is named with its cause", async () => {
  const cloud = storage({ "a.txt": "a", "Gr\uFFFDn.txt": "x", "M\uFFFD/b.txt": "b" });
  cloud.hooks.lease = (path) => (path === "a.txt" ? undefined : refusal(404, "The file or folder was not found."));
  cloud.hooks.entries = (path) => (path === "" ? undefined : refusal(404, "The file or folder was not found."));
  const reason = "the file server does not find it under this name, probably because the name is not UTF-8";
  expect(reasons(await cloud.save(await newFolder()))).toEqual({
    "Gr\uFFFDn.txt": reason,
    "M\uFFFD": `${reason} (the folder with everything in it)`,
  });
});

test("an entry that comes twice because somebody writes is no second entry", async () => {
  const cloud = storage(Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`${String(index).padStart(2, "0")}.txt`, "x"])), 10);
  const item = (name: string): AdminEntry => ({
    name,
    path: name,
    directory: false,
    size: 1,
    modified: "2026-05-15T12:00:00Z",
    revision: "1",
  });
  // The second page brings an entry of the first one again, and the third is refused.
  let broken = 3;
  cloud.hooks.entries = (_path, after) => {
    if (broken <= 0) return undefined;
    if (after === "10") return Response.json({ items: [item("09.txt"), item("10.txt")], next: "20" });
    if (after !== "20") return undefined;
    broken--;
    return refusal(409, "The folder or filters changed. Reload the first page.");
  };
  expect(await cloud.save(await newFolder())).toMatchObject({ files: 25, problems: [] });
  // Even if the listing never ends, only the folder is named.
  broken = Number.POSITIVE_INFINITY;
  const saved = await cloud.save(await newFolder());
  expect(saved.files).toBe(11);
  expect(saved.problems.map(({ path }) => path)).toEqual(["/"]);
});

test("a local name that is not UTF-8 is named and hides nothing", async () => {
  const cloud = storage({ "a.txt": "a", "Gr\uFFFDn.txt": "x" });
  const folder = await newFolder();
  expect(await cloud.save(folder)).toMatchObject({ files: 2, problems: [] });
  const place = (name: number[]) => Buffer.concat([Buffer.from(`${folder}/files/`), Buffer.from(name)]);
  await writeFile(place([0x47, 0x72, 0xfc, 0x6e, 0x2e, 0x74, 0x78, 0x74]), "von hier");
  await mkdir(place([0x4d, 0xe4]));
  expect(reasons(await cloud.save(folder))).toEqual({
    "Gr\udcfcn.txt": "it lies in the folder, but not in the storage",
    "M\udce4": "it lies in the folder, but not in the storage",
  });
  // Names that only look like it, or like what the file server sends for it, are entries of their own, in every run.
  for (const name of ["Gr\\xfcn.txt", "Gr\\udcfcn.txt", "Zeile\n1"]) await writeFile(join(folder, "files", name), "von hier");
  await writeFile(place([0x47, 0x72, 0xf6, 0x6e, 0x2e, 0x74, 0x78, 0x74]), "von hier");
  for (let run = 0; run < 2; run++) {
    const saved = await cloud.save(folder);
    expect(saved.problems.map(({ path }) => path).sort()).toEqual(
      ["Gr\udcfcn.txt", "Gr\udcf6n.txt", "Gr\\xfcn.txt", "Gr\\udcfcn.txt", "M\udce4", "Zeile\n1"].sort(),
    );
    expect((await listOf(folder))[0]).toMatchObject({ files: 2, missing: 0, extra: 6 });
  }
  // Without the file itself, the name in the list never stands for the one that the storage holds.
  await rm(place([0x47, 0x72, 0xfc, 0x6e, 0x2e, 0x74, 0x78, 0x74]));
  expect(await cloud.save(folder)).toMatchObject({ files: 2, kept: 2 });
});
