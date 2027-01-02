import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import { capabilityCallFromTool, capabilityToolInputSchema, normalizeCapabilityCall } from "@k2b/cloud/capabilities/server";
import { assertResourceOpenLink, assertResourceView, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CapabilityActionReviewSchema,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  type CapabilityResult,
  capabilityResultSchema,
  DiscussionContainersDataSchema,
  discussionsIssues,
  FILE_PROVIDER_NAME_CONFLICT,
  FileProviderListDataSchema,
  FileProviderSaveDataSchema,
  FileProviderTreeListInputSchema,
  fileProviderIssues,
  UniversalSearchDataSchema,
} from "@k2b/cloud/contracts";
import type { RequestActor } from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { FilegateError } from "@k2b/filegate";
import { stubConnections } from "../../../../../scripts/fixtures/platform";
import { testAuthority } from "../test/files-call";
import { errorMessage } from "./api/messages";
import type { DirectoryResult, FileEntry } from "./contracts";
import { capabilityCall } from "./files-call";
import { entryRefId } from "./resource-ref";

const base = {
  id: "base",
  area: "cloud",
  kind: "users",
  name: "Home",
  status: "existing",
  reason: null,
  indexEnabled: false,
  versioningEnabled: false,
} as const;
let baseCount = 1;
let next: string | null = null;
let failure = false;
let serviceFailure: Error | null = null;
/** Bases and folder IDs whose tree search Filegate refuses because a folder below is unreadable. */
const refusedTrees = new Set<string>();
let items: FileEntry[] = [];
let calls = 0;
let basesCalls = 0;
let trashOriginal: string | null = "Berichte/report.csv";
const trashBases = new Map<string, string>();
const trashLocations: Array<{ baseId: string; id: string; path?: string }> = [];
const uploadKeys: string[] = [];
const uploadInputs: unknown[] = [];
const folderCalls: unknown[] = [];
let folderWritable = true;
let baseItems: Array<Record<string, unknown>> | null = null;
let baseIssues: Array<{ area: string; code: string }> = [];
let readName: string | null = null;
let uploaded: FileEntry | null = null;
let changedEntry: FileEntry | null = null;
let removeError: string | null = null;
const removed = new Set<string>();
/** Paths an active public download share covers, by base. */
let publicPaths: Array<{ baseId: string; path: string }> = [];
const ids = new Map<string, { baseId: string; path: string }>();
const persistedEntryRefId = async (baseId: string, path: string) => {
  const id = entryRefId(baseId, path) ?? `p:${"a".repeat(64)}`;
  ids.set(id, { baseId, path });
  return id;
};
/** The installation's time zone, which previews read dates in. */
let installationZone: string | undefined = "Europe/Berlin";
mock.module("@k2b/cloud/services", () => ({
  ...cloudServices,
  coreSettings: {
    ...cloudServices.coreSettings,
    get: async (key: string) => (key === "app.timezone" ? installationZone : undefined),
  },
  serviceAccounts: { ...cloudServices.serviceAccounts, ownActors: async (actor: { kind: string; id: string }) => [actor] },
}));
// Nothing is stored here. `account-rights.integration.test.ts` shows that an upload known under another key is found again.
mock.module("./data/uploads", () => ({ uploads: { firstKnown: async () => null } }));
mock.module("./data/references", () => ({
  persistedEntryRefId,
  entryRef: async (baseId: string, entry: { path: string; resourceId?: string }) => {
    if (!entry.resourceId) return persistedEntryRefId(baseId, entry.path);
    ids.set(entry.resourceId, { baseId, path: entry.path });
    return entry.resourceId;
  },
  resolveEntryRefId: async (id: string) => ids.get(id) ?? null,
}));
const searches: Record<string, unknown>[] = [];
const page = async (): Promise<DirectoryResult> => {
  calls++;
  if (serviceFailure) throw serviceFailure;
  if (failure) throw new Error("storage unavailable");
  return { base, path: "", items, next };
};
class MockFilesError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
  }
}
const downloads: Array<{ actor: unknown; input: { baseId: string; path: string } }> = [];
let downloadFailure: Error | null = null;
const lease = { url: "https://storage.example.test/direct/opaque-token", method: "GET" as const, expires: "2026-09-21T12:01:00Z" };
const currentEntry = (path: string) => [changedEntry, uploaded, ...items].find((file) => file?.path === path) ?? entry(path);
const changed = async () => {
  if (serviceFailure) throw serviceFailure;
  if (!changedEntry) throw new Error("expected changed entry fixture");
  return { base, entry: changedEntry };
};
let templateReadAllowed = true;
let storageReadAllowed = true;
mock.module("./service/templates", () => ({
  templateService: {
    read: async () => {
      if (!templateReadAllowed) throw new MockFilesError("forbidden", 403);
      return { id: "10000000-0000-4000-8000-000000000001", name: "Letter" };
    },
  },
}));
mock.module("./service", () => ({
  FilesError: MockFilesError,
  filesService: {
    machineStorageById: async (call: unknown, id: string) => {
      expect(call).toEqual(capabilityCall(context));
      if (!storageReadAllowed) throw new MockFilesError("forbidden", 403);
      return { id, owner: { name: "Machine" } };
    },
    bases: async () => {
      basesCalls++;
      return {
        items: baseItems ?? Array.from({ length: baseCount }, (_, index) => ({ ...base, id: `base${index}` })),
        issues: baseIssues,
      };
    },
    baseNames: async () => baseItems ?? [base],
    publiclyShared: async (_actor: unknown, baseId: string, path: string) =>
      publicPaths.some((shared) => shared.baseId === baseId && (path === shared.path || path.startsWith(`${shared.path}/`))),
    trashEntry: async (_actor: unknown, input: { baseId: string; id: string }) => {
      trashLocations.push(input);
      if (trashBases.has(input.id) && trashBases.get(input.id) !== input.baseId) throw new MockFilesError("not_found", 404);
      if (serviceFailure) throw serviceFailure;
      return { id: input.id, original: trashOriginal, name: "report.csv", directory: false, deletedAt: null, state: "trashed" };
    },
    capabilityUpload: async (_actor: unknown, input: { baseId: string }, body: ReadableStream<Uint8Array>) => {
      await body.cancel();
      if (serviceFailure) throw serviceFailure;
      return { base: { ...base, id: input.baseId }, entry: uploaded };
    },
    abortUpload: async () => {
      if (serviceFailure) throw serviceFailure;
    },
    capabilityUploadStatus: async () => {
      if (serviceFailure) throw serviceFailure;
      return { state: "completed", entry: uploaded };
    },
    uploadTarget: async () => {
      if (serviceFailure) throw serviceFailure;
      if (failure) throw new Error("storage unavailable");
      return base;
    },
    upload: async (_actor: unknown, input: { idempotencyKey: string }) => {
      if (serviceFailure) throw serviceFailure;
      uploadKeys.push(input.idempotencyKey);
      uploadInputs.push(input);
      return { id: input.idempotencyKey };
    },
    folder: async (_actor: unknown, input: { id: string }) => {
      folderCalls.push(input);
      if (serviceFailure) throw serviceFailure;
      const ref = ids.get(input.id);
      if (!ref) throw new MockFilesError("not_found", 404);
      return { base: { ...base, id: ref.baseId }, writable: folderWritable, items, next };
    },
    rootLocation: async (_actor: unknown, id: string) => {
      const ref = ids.get(id);
      if (!ref) throw new MockFilesError("not_found", 404);
      if (ref.path !== "") throw new MockFilesError("root_target_required", 400);
      return { baseId: ref.baseId };
    },
    folderSearch: async (_actor: unknown, input: { id: string; q: string; after?: string; pageSize: number }) => {
      searches.push({ ...input, folder: true });
      if (serviceFailure) throw serviceFailure;
      if (refusedTrees.has(input.id)) throw new FilegateError(403, "forbidden", "private upstream message");
      const ref = ids.get(input.id);
      if (!ref) throw new MockFilesError("not_found", 404);
      return { base: { ...base, id: ref.baseId }, path: ref.path, writable: folderWritable, items, next, query: input.q, scope: "tree" };
    },
    folderLocation: async (_actor: unknown, id: string) => {
      const ref = ids.get(id);
      if (!ref) throw new MockFilesError("not_found", 404);
      return ref;
    },
    // The service resolves every file ID form; unknown IDs are not found before storage is asked.
    downloadById: async (actor: unknown, id: string) => {
      const input = ids.get(id);
      if (!input) throw new MockFilesError("not_found", 404);
      downloads.push({ actor, input });
      if (downloadFailure) throw downloadFailure;
      return lease;
    },
    resourceEntry: async (_call: unknown, id: string, folder = false) => {
      if (serviceFailure) throw serviceFailure;
      const ref = ids.get(id);
      if (!ref || removed.has(ref.path)) throw new MockFilesError("not_found", 404);
      const file = ref.path
        ? { ...currentEntry(ref.path), ...(readName ? { name: readName } : {}) }
        : { ...entry(""), name: base.name, directory: true };
      if (folder && !file.directory) throw new MockFilesError("not_directory", 400);
      const parent = ref.path.split("/").slice(0, -1).join("/");
      return {
        base: { ...base, id: ref.baseId },
        entry: file,
        view: {
          title: file.name,
          permission: "write",
          ...(folder
            ? {}
            : {
                container: {
                  ref: { type: "filesv2.folder", id: await persistedEntryRefId(ref.baseId, parent) },
                  title: parent.split("/").at(-1) || base.name,
                },
              }),
        },
      };
    },
    discussionFolderPage: async (_call: unknown, input: { baseId: string; after?: string }) => {
      if (serviceFailure) throw serviceFailure;
      folderCalls.push(input);
      return {
        items: [
          ...(input.after ? [] : [{ ref: { type: "filesv2.folder", id: await persistedEntryRefId(input.baseId, "") }, title: base.name }]),
          ...(await Promise.all(
            items
              .filter((item) => item.directory)
              .map(async (item) => ({
                ref: { type: "filesv2.folder", id: await persistedEntryRefId(input.baseId, item.path) },
                title: item.name,
              })),
          )),
        ],
        next,
      };
    },
    entryById: async (_actor: unknown, id: string) => {
      if (serviceFailure) throw serviceFailure;
      const ref = ids.get(id);
      if (!ref) throw new MockFilesError("not_found", 404);
      if (removed.has(ref.path)) throw new MockFilesError("not_found", 404);
      return {
        base: { ...base, id: ref.baseId },
        entry: {
          ...currentEntry(ref.path),
          ...(ref.path === "" ? { name: base.name, directory: true } : {}),
          ...(readName ? { name: readName } : {}),
        },
      };
    },
    entry: async (_actor: unknown, input: { baseId: string; path: string }) => {
      if (serviceFailure) throw serviceFailure;
      return { base: { ...base, id: input.baseId }, entry: currentEntry(input.path) };
    },
    mkdir: changed,
    rename: changed,
    restoreTrash: async (_actor: unknown, input: { baseId: string; id: string }) => {
      trashLocations.push(input);
      if (trashBases.has(input.id) && trashBases.get(input.id) !== input.baseId) throw new MockFilesError("not_found", 404);
      return changed();
    },
    move: async () => ({ results: [{ ok: true, entry: (await changed()).entry }] }),
    copy: async () => ({ results: [{ ok: true, entry: (await changed()).entry }] }),
    list: page,
    search: async (_call: unknown, input: Record<string, unknown>) => {
      searches.push(input);
      if (refusedTrees.has(String(input.baseId))) throw new FilegateError(403, "forbidden", "private upstream message");
      const result = await page();
      return {
        ...result,
        query: input.q,
        scope: "tree",
        total: result.items.length,
        truncated: false,
        items: result.items.map((e) => ({ ...e, highlight: [[0, 1]] })),
      };
    },
    remove: async (_actor: unknown, input: { paths: string[] }) => ({
      results: input.paths.map((path) => {
        if (removeError) return { ok: false, error: removeError };
        removed.add(path);
        return { ok: true, entry: { id: "trash-row", original: path, name: currentEntry(path).name } };
      }),
    }),
  },
}));
const { filesCapabilities } = await import("./capabilities");
const user = {
  id: "user",
  uid: "alice",
  roles: ["user" as const],
  provider: "local" as const,
  profile: "user" as const,
  givenname: "Alice",
  sn: "Example",
  displayName: "Alice",
  mail: "alice@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const context: CapabilityExecutionContext = {
  authority: testAuthority({ kind: "user", user }),
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  user,
  locale: "en",
  requestId: "test",
  origin: "app",
  signal: new AbortController().signal,
};
afterEach(() => {
  refusedTrees.clear();
  baseCount = 1;
  next = null;
  failure = false;
  serviceFailure = null;
  items = [];
  calls = 0;
  basesCalls = 0;
  trashOriginal = "Berichte/report.csv";
  ids.clear();
  downloads.length = 0;
  downloadFailure = null;
  uploadInputs.length = 0;
  folderCalls.length = 0;
  searches.length = 0;
  folderWritable = true;
  baseItems = null;
  baseIssues = [];
  readName = null;
  uploaded = null;
  changedEntry = null;
  removeError = null;
  removed.clear();
});
const entry = (path: string): FileEntry => ({ name: "report", path, directory: false, size: 4, modified: "2026-09-19" });
/** Build the explicit root coordinates used by capability calls; fixture IDs remain opaque. */
const rootContext = (baseId: string, caller: CapabilityExecutionContext, targetBaseId?: string): CapabilityExecutionContext => {
  const root = (base: string) => {
    const id = entryRefId(base, "");
    if (!id) throw new Error("Expected root ref");
    ids.set(id, { baseId: base, path: "" });
    return { type: "filesv2.entry", id };
  };
  return { ...caller, target: root(baseId), ...(targetBaseId ? { refs: { targetRootId: root(targetBaseId) } } : {}) };
};

const assertEntryRef = async (result: CapabilityResult<unknown>, baseId: string, file: FileEntry) => {
  const ref = result.refs?.[0];
  if (!ref) throw new Error("expected entry ref");
  expect(result.refs).toEqual([{ type: "filesv2.entry", id: ref.id, title: file.name }]);
  if (file.resourceId) expect(ref.id).toBe(file.resourceId);
  expect(ids.get(ref.id)).toEqual({ baseId, path: file.path });
  const reader = filesCapabilities.queries["entry.read"];
  const read = await reader.run(reader.input.parse({ id: ref.id }), context);
  if (!read.ok) throw new Error("expected reader success");
  expect(read.data.data).toMatchObject({ base: { id: baseId }, path: file.path, name: file.name });
  expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
};

test("capability explicitly describes truncated base and source-page coverage", async () => {
  baseCount = 12;
  next = "more";
  const result = await filesCapabilities.queries["entry.search"].run({ query: "", tags: [], limit: 10 }, context);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("expected success");
  expect(result.data.summary).toContain("Partial results");
  expect(result.data.summary).toContain("2 further");
  expect(calls).toBe(10);
});

test("the reference's search across areas passes the query input as written and returns file IDs", async () => {
  const reference = await Bun.file(new URL("./cli-references/index.md", import.meta.url)).text();
  const [, queryId, input] = reference.match(/cld capabilities query filesv2 (\S+) --input '([^']+)' --json/) ?? [];
  expect(queryId).toBe("entry.search");
  const query = filesCapabilities.queries["entry.search"];
  items = [entry("Documents/report.pdf")];
  const result = await query.run(query.input.parse(JSON.parse(input!)), context);
  if (!result.ok) throw new Error("expected success");
  const ref = result.data.data[0]!.ref;
  expect(ref.type).toBe("filesv2.entry");
  expect(ids.get(ref.id)).toEqual({ baseId: base.id, path: "Documents/report.pdf" });
});

test("the global search names a storage as Files does, never by the account's identifier", async () => {
  items = [entry("Documents/report.pdf"), entry("report.pdf")];
  const places = async (locale: string, bases: Record<string, unknown>[]) => {
    baseItems = bases;
    try {
      const result = await filesCapabilities.queries["entry.search"].run({ query: "report", tags: [], limit: 10 }, { ...context, locale });
      if (!result.ok) throw new Error("expected success");
      return result.data.data.map((row) => [row.location, row.preview, row.metadata?.[0]?.value]);
    } finally {
      baseItems = null;
    }
  };
  // the service answers a search with the mocked personal base, whatever its ID
  expect(await places("de", [{ ...base, name: "xk7qp" }])).toEqual([
    ["Persönlich / Documents", "Persönlich / Documents", "Persönlich"],
    ["Persönlich", "Persönlich", "Persönlich"],
  ]);
  expect((await places("en", [base]))[1]).toEqual(["Personal", "Personal", "Personal"]);
});

test("failed capability reads are never presented as empty search results", async () => {
  failure = true;
  await expect(filesCapabilities.queries["entry.search"].run({ query: "file", tags: [], limit: 10 }, context)).rejects.toThrow(
    "storage unavailable",
  );
});

test("long file paths retain resolvable refs and valid compact links", async () => {
  const path = "Ordner ä/".repeat(150) + "report.pdf";
  items = [entry(path)];
  const result = await filesCapabilities.queries["entry.search"].run({ query: "file", tags: [], limit: 10 }, context);
  if (!result.ok) throw new Error("expected success");
  const row = result.data.data[0]!;
  expect(row.ref.id.length).toBeLessThanOrEqual(512);
  expect(ids.get(row.ref.id)).toEqual({ baseId: base.id, path });
  expect(row.links[0]?.href).toBe(`/app/filesv2/ref/${encodeURIComponent(row.ref.id)}`);
  expect(capabilityResultSchema(UniversalSearchDataSchema).safeParse(result.data).success).toBe(true);
});

test("multibyte result envelopes stay within the platform byte limit with explicit partial summary", async () => {
  items = Array.from({ length: 100 }, (_, i) => entry("🍎/".repeat(900) + i));
  const result = await filesCapabilities.queries["entry.search"].run({ query: "file", tags: [], limit: 100 }, context);
  if (!result.ok) throw new Error("expected success");
  expect(result.data.data.length).toBeLessThan(100);
  expect(result.data.summary).toContain("Partial results");
  expect(new TextEncoder().encode(JSON.stringify(result.data)).byteLength).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
  expect(capabilityResultSchema(UniversalSearchDataSchema).safeParse(result.data).success).toBe(true);
});

test("Filesv2 registers all binary and organization capabilities with documented input contracts", async () => {
  const { compileCapabilityManifest } = await import("@k2b/cloud/capabilities/testing");
  const manifest = compileCapabilityManifest("filesv2", filesCapabilities);
  expect(manifest.queries.find((item) => item.localId === "content.read")?.stream).toEqual({
    direction: "read",
    maxBytes: 50 * 1024 * 1024,
  });
  expect(manifest.actions.find((item) => item.localId === "content.create")?.stream).toEqual({
    direction: "write",
    maxBytes: 50 * 1024 * 1024,
  });
  expect(manifest.actions.map((item) => item.localId)).toEqual(
    expect.arrayContaining(["entry.rename", "entry.move", "entry.copy", "entry.trash", "trash.restore", "folder.create"]),
  );
});

test("upload idempotency is stable per user and isolated between users", async () => {
  uploadKeys.length = 0;
  const action = filesCapabilities.actions["content.create"];
  const input = { path: "test.csv", size: 4, mediaType: "text/csv", onConflict: "error" as const };
  const caller = { ...context, idempotencyKey: "same-key" };
  await action.run(input, rootContext("base", caller));
  await action.run(input, rootContext("base", caller));
  const other = { kind: "user" as const, user: { ...user, id: "another-user" } };
  await action.run(input, rootContext("base", { ...caller, authority: testAuthority(other), actor: other }));
  expect(uploadKeys[0]).toBe(uploadKeys[1]);
  expect(uploadKeys[2]).not.toBe(uploadKeys[0]);
});

for (const form of ["path", "stable", "persisted"] as const) {
  const sourceBase = "cloud:users:11111111-1111-4111-8111-111111111111";
  const targetBase = "freeipa:groups:22222222-2222-4222-8222-222222222222";
  const folder = form === "persisted" ? "Ordner ä/".repeat(100).slice(0, -1) : "Docs";
  const path = `${folder}/Neuer Name.csv`;
  const caller = { ...context, idempotencyKey: "change-key" };
  const changes = [
    {
      id: "folder.create",
      baseId: sourceBase,
      directory: true,
      run: () => filesCapabilities.actions["folder.create"].run({ path }, rootContext(sourceBase, caller)),
    },
    {
      id: "trash.restore",
      baseId: sourceBase,
      directory: false,
      run: () => filesCapabilities.actions["trash.restore"].run({ id: "trash-row", path }, rootContext(sourceBase, caller)),
    },
    {
      id: "entry.rename",
      baseId: sourceBase,
      directory: false,
      run: () =>
        filesCapabilities.actions["entry.rename"].run(
          { path: `${folder}/old.csv`, name: "Neuer Name.csv" },
          rootContext(sourceBase, caller),
        ),
    },
    {
      id: "entry.move",
      baseId: sourceBase,
      directory: true,
      run: () => filesCapabilities.actions["entry.move"].run({ path: "Neuer Name.csv", folder }, rootContext(sourceBase, caller)),
    },
    {
      id: "entry.copy",
      baseId: targetBase,
      directory: false,
      run: () =>
        filesCapabilities.actions["entry.copy"].run({ path: "Neuer Name.csv", folder }, rootContext(sourceBase, caller, targetBase)),
    },
  ];
  for (const change of changes) {
    test(`${change.id} returns only the resulting entry with a ${form} ref`, async () => {
      changedEntry = {
        ...entry(path),
        name: "Neuer Name.csv",
        directory: change.directory,
        ...(form === "stable" ? { resourceId: `n:${change.baseId}:019b72cf-5200-7000-8000-000000000001` } : {}),
      };
      const result = await change.run();
      if (!result.ok) throw new Error("expected changed entry");
      await assertEntryRef(result.data, change.baseId, changedEntry);
      const ref = result.data.refs?.[0];
      if (!ref) throw new Error("expected changed entry ref");
      expect(result.data.data.entry?.ref).toEqual({ type: "filesv2.entry", id: ref.id });
      expect(result.data.data.entry?.name).toBe("Neuer Name.csv");
      expect(result.data.data.entry).not.toHaveProperty("resourceId");
      expect(capabilityResultSchema(filesCapabilities.actions["folder.create"].data).safeParse(result.data).success).toBe(true);
    });
  }

  test(`entry.trash omits the unreadable ${form} entry ref`, async () => {
    changedEntry = {
      ...entry(path),
      name: "Neuer Name.csv",
      ...(form === "stable" ? { resourceId: `n:${sourceBase}:019b72cf-5200-7000-8000-000000000001` } : {}),
    };
    const result = await filesCapabilities.actions["entry.trash"].run({ path }, rootContext(sourceBase, caller));
    if (!result.ok) throw new Error("expected trashed entry");
    expect(result.data.data).toEqual({ baseId: sourceBase });
    expect(result.data).not.toHaveProperty("refs");
    expect(capabilityResultSchema(filesCapabilities.actions["entry.trash"].data).safeParse(result.data).success).toBe(true);
  });

  for (const queryId of ["content.read", "content.download"] as const) {
    test(`${queryId} returns the file name and its ${form} ref`, async () => {
      changedEntry = {
        ...entry(path),
        name: "Neuer Name.csv",
        ...(form === "stable" ? { resourceId: `n:${sourceBase}:019b72cf-5200-7000-8000-000000000001` } : {}),
      };
      const id = form === "stable" ? changedEntry.resourceId! : await persistedEntryRefId(sourceBase, path);
      ids.set(id, { baseId: sourceBase, path });
      const result = await filesCapabilities.queries[queryId].run({ id }, context);
      if (!result.ok) throw new Error("expected file");
      await assertEntryRef(result.data, sourceBase, changedEntry);
      expect(capabilityResultSchema(filesCapabilities.queries[queryId].data).safeParse(result.data).success).toBe(true);
      if (queryId === "content.download") expect(result.data.data).toEqual(lease);
    });
  }

  for (const actionId of ["content.create", "provider.save"] as const) {
    test(`${actionId} completed write and status name the saved file with its ${form} ref`, async () => {
      uploaded = {
        ...entry(path),
        name: "Neuer Name.csv",
        ...(form === "stable" ? { resourceId: `n:${sourceBase}:019b72cf-5200-7000-8000-000000000001` } : {}),
      };
      ids.set("folder-id", { baseId: sourceBase, path: folder });
      const offer =
        actionId === "content.create"
          ? await filesCapabilities.actions["content.create"].run(
              { path, size: 4, mediaType: "text/csv", onConflict: "error" },
              rootContext(sourceBase, caller),
            )
          : await filesCapabilities.actions["provider.save"].run(
              { parent: "folder-id", name: uploaded.name, size: 4, mediaType: "text/csv" },
              caller,
            );
      if (!offer.ok || !offer.data.stream) throw new Error("expected write stream");
      expect(offer.data).not.toHaveProperty("refs");
      const action = filesCapabilities.actions[actionId];
      const stream = action.stream!;
      const receipt = await stream.write(offer.data.stream, new Blob(["data"]).stream(), caller);
      await assertEntryRef(receipt, sourceBase, uploaded);
      expect(capabilityResultSchema(action.data).safeParse(receipt).success).toBe(true);
      const status = await stream.status(offer.data.stream, caller);
      if (status.state !== "completed") throw new Error("expected completed upload");
      expect(status.result).toEqual(receipt);
      await assertEntryRef(status.result, sourceBase, uploaded);
    });
  }
}

test("entry.trash does not return a success ref when the storage mutation fails", async () => {
  removeError = "forbidden";
  await expect(filesCapabilities.actions["entry.trash"].run({ path: "report.csv" }, rootContext("base", context))).rejects.toMatchObject({
    status: 409,
  });
  expect(removed.size).toBe(0);
});

test("canonical entry reader exposes an authorized stable open link", async () => {
  ids.set("entry-id", { baseId: "base", path: "report.pdf" });
  const result = await filesCapabilities.queries["entry.read"].run({ id: "entry-id" }, context);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("Expected entry");
  expect(result.data.refs).toEqual([{ type: "filesv2.entry", id: "entry-id", title: "report", context: "File in Personal" }]);
  expect(result.data.links).toEqual([
    { rel: "open", href: "/app/filesv2/ref/entry-id" },
    { rel: "download", href: "/api/filesv2/entries/entry-id/download" },
  ]);
  // The download link names Files' checked route, never a lease that works without the reader's session.
  expect(downloads).toEqual([]);
});

test("a folder's reader offers no download link", async () => {
  ids.set("folder-id", { baseId: "base", path: "Docs" });
  items = [{ ...entry("Docs"), directory: true }];
  const result = await filesCapabilities.queries["entry.read"].run({ id: "folder-id" }, context);
  if (!result.ok) throw new Error("Expected folder");
  expect(result.data.links).toEqual([{ rel: "open", href: "/app/filesv2/ref/folder-id" }]);
});

test("entry.search-in-base reaches every search option of the API and rejects a search without q or filter", async () => {
  const search = filesCapabilities.queries["entry.search-in-base"];
  const input = {
    q: "",
    ext: "PDF, docx",
    minSize: 1,
    maxSize: 10,
    modifiedAfter: "2026-10-01T00:00:00Z",
    modifiedBefore: "2026-11-01T00:00:00+02:00",
    match: "exact",
    in: "name",
    sort: "modified",
  };
  searches.length = 0;
  const found = await search.run(search.input.parse(input), rootContext(base.id, context));
  expect(found.ok).toBe(true);
  expect(searches[0]).toMatchObject({ ...input, baseId: base.id, ext: "pdf,docx", scope: "tree" });
  expect(search.input.safeParse({ q: "" }).success).toBe(false);
  expect(search.input.safeParse({ ext: "pdf", sort: "relevance" }).success).toBe(false);
  expect(search.input.safeParse({ q: "report", sort: "relevance" }).success).toBe(true);
});

test("universal search ranks each base's best hits first and keeps Filegate's word limit", async () => {
  items = [entry("report.pdf")];
  searches.length = 0;
  const found = await filesCapabilities.queries["entry.search"].run({ query: "a b c d e f g h i j", tags: [], limit: 10 }, context);
  expect(found.ok).toBe(true);
  expect(searches.map((item) => item.q)).toEqual(searches.map(() => "a b c d e f g h"));
});

test("stable refs pass through listing, universal search and the reader unchanged", async () => {
  const stable = `n:cloud:users:${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}:019b72cf-5200-7000-8000-000000000001`;
  items = [{ ...entry("Docs/report.pdf"), resourceId: stable }];
  const list = filesCapabilities.queries["entry.list"];
  const listed = await list.run(list.input.parse({}), rootContext(base.id, context));
  if (!listed.ok) throw new Error("expected list success");
  expect(listed.data.page).toEqual({ hasMore: false });
  expect(listed.data.data.items[0]!.ref).toEqual({ type: "filesv2.entry", id: stable });
  expect(listed.data.data.items[0]).not.toHaveProperty("resourceId");
  const found = await filesCapabilities.queries["entry.search"].run({ query: "report", tags: [], limit: 10 }, context);
  if (!found.ok) throw new Error("expected search success");
  expect(found.data.data[0]!.ref).toEqual({ type: "filesv2.entry", id: stable });
  const read = await filesCapabilities.queries["entry.read"].run({ id: stable }, context);
  if (!read.ok) throw new Error("expected reader success");
  expect(read.data.refs).toEqual([{ type: "filesv2.entry", id: stable, title: "report", context: "File in Docs" }]);
  expect(read.data.links).toEqual([
    { rel: "open", href: `/app/filesv2/ref/${encodeURIComponent(stable)}` },
    { rel: "download", href: `/api/filesv2/entries/${encodeURIComponent(stable)}/download` },
  ]);
});

for (const query of ["entry.list", "entry.search-in-base"] as const) {
  test(`${query} supplies stable refs without minting leases, including long paths and continuation`, async () => {
    items = [entry("report.pdf"), entry("Ordner ä/".repeat(100) + "report.pdf")];
    next = "next-page";
    const capability = filesCapabilities.queries[query];
    const run = () => {
      if (query === "entry.list") {
        const list = filesCapabilities.queries[query];
        return list.run(list.input.parse({}), rootContext(base.id, context));
      }
      const search = filesCapabilities.queries[query];
      return search.run(search.input.parse({ q: "report" }), rootContext(base.id, context));
    };
    const first = await run();
    const again = await run();
    if (!first.ok || !again.ok) throw new Error("expected success");
    expect(first.data).toEqual(again.data);
    expect(first.data.data.next).toBe(next);
    expect(first.data.page).toEqual({ hasMore: true, nextCursor: next });
    expect(downloads).toEqual([]);
    expect(capabilityResultSchema(capability.data).safeParse(first.data).success).toBe(true);
    if (query === "entry.search-in-base") {
      expect(first.data.data).toMatchObject({ total: 2 });
      expect(first.data.data.items[0]).not.toHaveProperty("highlight");
    }
    for (const row of first.data.data.items) {
      expect(row.ref.type).toBe("filesv2.entry");
      expect(row.ref.id.length).toBeLessThanOrEqual(512);
      expect(row).not.toHaveProperty("url");
      const download = await filesCapabilities.queries["content.download"].run({ id: row.ref.id }, context);
      if (!download.ok) throw new Error("expected download");
      expect(download.data.data).toEqual(lease);
      await assertEntryRef(download.data, base.id, currentEntry(row.path));
      expect(downloads.at(-1)).toEqual({ actor: capabilityCall(context), input: { baseId: base.id, path: row.path } });
    }
  });
}

test("download contract is discoverable, ref-only and returns storage expiry unchanged", async () => {
  const { compileCapabilityManifest } = await import("@k2b/cloud/capabilities/testing");
  const query = filesCapabilities.queries["content.download"];
  const manifest = compileCapabilityManifest("filesv2", filesCapabilities);
  expect(manifest.queries.find((q) => q.localId === "content.download")?.stream).toBeUndefined();
  expect(manifest.queries.some((q) => q.localId === "content.download")).toBe(true);
  expect(query.input.safeParse({ baseId: "base", path: "file" }).success).toBe(false);
  expect(query.input.safeParse({ id: "" }).success).toBe(false);
  expect(query.input.safeParse({ id: "a".repeat(513) }).success).toBe(false);
  expect(query.data.parse(lease)).toEqual(lease);
});

test("unknown references never reach storage and non-user actors cannot request a lease", async () => {
  const query = filesCapabilities.queries["content.download"];
  await expect(query.run({ id: "missing" }, context)).rejects.toMatchObject({ code: "not_found", status: 404 });
  const studio: RequestActor = {
    kind: "service_account",
    serviceAccount: {
      id: "service",
      name: "Studio",
      owner: { kind: "resource", ref: { type: "assistant.app", id: "app" } },
      access: "own",
      managedBy: null,
      status: "active",
      appId: "assistant",
      resourceType: "app",
      resourceId: "app",
      createdBy: null,
      createdAt: "2026-09-21T12:00:00Z",
    },
    delegatedUser: null,
    scopes: ["read"],
  };
  await expect(
    query.run(
      { id: "missing" },
      {
        ...context,
        authority: testAuthority(studio),
        actor: studio,
      },
    ),
  ).rejects.toMatchObject({ status: 403 });
  expect(downloads).toEqual([]);
});

for (const [code, status] of [
  ["forbidden", 403],
  ["not_found", 404],
  ["not_file", 400],
  ["unavailable", 503],
] as const) {
  test(`download preserves ${code} and checks access again after listing`, async () => {
    items = [entry("report.pdf")];
    const query = filesCapabilities.queries["entry.list"];
    const listed = await query.run(query.input.parse({}), rootContext(base.id, context));
    if (!listed.ok) throw new Error("expected list success");
    downloadFailure = new MockFilesError(code, status);
    await expect(
      filesCapabilities.queries["content.download"].run({ id: listed.data.data.items[0]!.ref.id }, context),
    ).rejects.toMatchObject({ code, status });
    expect(downloads).toHaveLength(1);
  });
}

for (const [status, upstreamCode, code, expectedStatus] of [
  [403, "permission_denied", "forbidden", 403],
  [404, "missing", "not_found", 404],
  [409, "execution_mismatch", "identity_changed", 409],
  [502, "upstream_failure", "unavailable", 503],
] as const) {
  test(`download sanitizes Filegate ${upstreamCode} without exposing upstream details`, async () => {
    ids.set("ref", { baseId: base.id, path: "report.pdf" });
    downloadFailure = new FilegateError(status, upstreamCode, "private upstream message");
    await expect(filesCapabilities.queries["content.download"].run({ id: "ref" }, context)).rejects.toEqual({
      code,
      message: errorMessage(code, "en"),
      status: expectedStatus,
    });
  });
}

for (const [status, upstreamCode, code, expectedStatus] of [
  [403, "permission_denied", "forbidden", 403],
  [404, "missing", "not_found", 404],
  [409, "execution_mismatch", "identity_changed", 409],
  [502, "upstream_failure", "unavailable", 503],
] as const) {
  test(`shared file capability boundary sanitizes ${upstreamCode} for reads and actions`, async () => {
    ids.set("ref", { baseId: base.id, path: "report.pdf" });
    serviceFailure = new FilegateError(status, upstreamCode, "private upstream message");
    const expected = { code, message: errorMessage(code, "en"), status: expectedStatus };
    const list = filesCapabilities.queries["entry.list"];
    const search = filesCapabilities.queries["entry.search-in-base"];
    await expect(list.run(list.input.parse({}), rootContext(base.id, context))).rejects.toEqual(expected);
    await expect(search.run(search.input.parse({ q: "report" }), rootContext(base.id, context))).rejects.toEqual(expected);
    await expect(filesCapabilities.queries["content.read"].run({ id: "ref" }, context)).rejects.toEqual(expected);
    const create = filesCapabilities.actions["content.create"];
    await expect(
      create.run(create.input.parse({ path: "report.pdf", size: 4 }), rootContext(base.id, { ...context, idempotencyKey: "create" })),
    ).rejects.toEqual(expected);
  });
}

for (const [failure, expected] of [
  [new FilegateError(403, "permission_denied", "private"), { code: "FORBIDDEN", message: errorMessage("forbidden", "en"), status: 403 }],
  [new FilegateError(404, "missing", "private"), { code: "NOT_FOUND", message: errorMessage("not_found", "en"), status: 404 }],
  [
    new FilegateError(409, "execution_mismatch", "private"),
    { code: "identity_changed", message: errorMessage("identity_changed", "en"), status: 409 },
  ],
  [new FilegateError(502, "upstream_failure", "private"), { code: "unavailable", message: errorMessage("unavailable", "en"), status: 503 }],
  [new MockFilesError("unavailable", 503), { code: "unavailable", message: errorMessage("unavailable", "en"), status: 503 }],
] as const) {
  test(`entry reader answers ${failure.name} ${failure.code} without upstream details`, async () => {
    ids.set("ref", { baseId: base.id, path: "report.pdf" });
    serviceFailure = failure;
    const read = filesCapabilities.queries["entry.read"].run({ id: "ref" }, context);
    // Access answers stay reader results; other failures are thrown as sanitized service errors.
    if (expected.status === 403 || expected.status === 404) expect(await read).toMatchObject({ ok: false, error: expected });
    else await expect(read).rejects.toEqual(expected);
  });
}

describe("Files as a file provider", () => {
  const listProvider = (input: Record<string, unknown>, caller = context) =>
    filesCapabilities.queries["provider.list"].run(FileProviderTreeListInputSchema.parse(input), caller);
  const modified = "2026-09-19T08:30:00.123456789Z";

  test("Files declares itself as a file provider that matches the shared contract", async () => {
    const { compileCapabilityManifest } = await import("@k2b/cloud/capabilities/testing");
    const manifest = compileCapabilityManifest("filesv2", filesCapabilities);
    expect(manifest.fileProvider).toEqual({ list: "provider.list", read: "content.read", save: "provider.save" });
    expect(fileProviderIssues(manifest)).toEqual([]);
  });

  test("the root lists usable bases as virtual folders under their Files names, filtered and paged", async () => {
    const home = { ...base, id: "cloud:users:me", name: "alice" };
    const group = (id: string, name: string) => ({ ...base, id, name, kind: "groups" as const });
    baseItems = [
      group("cloud:groups:b", "zeta"),
      home,
      group("cloud:groups:a", "alpha"),
      { ...group("cloud:groups:c", "gone"), status: "missing" },
    ];
    const first = await listProvider({ limit: 2 });
    if (!first.ok) throw new Error("expected root page");
    expect(first.data.data).toEqual({
      writable: false,
      items: [
        { kind: "folder", id: entryRefId("cloud:users:me", "")!, name: "Personal", icon: "ti ti-home" },
        { kind: "folder", id: entryRefId("cloud:groups:a", "")!, name: "alpha", icon: "ti ti-users" },
      ],
      next: "2",
    });
    expect(capabilityResultSchema(FileProviderListDataSchema).safeParse(first.data).success).toBe(true);
    const second = await listProvider({ limit: 2, cursor: "2" });
    if (!second.ok) throw new Error("expected second page");
    expect(second.data.data.items.map((item) => item.name)).toEqual(["zeta"]);
    expect(second.data.data.next).toBeNull();
    expect(first.data.page).toEqual({ hasMore: true, nextCursor: "2" });
    expect(second.data.page).toEqual({ hasMore: false });

    const german = await listProvider({ query: "persönlich" }, { ...context, locale: "de" });
    if (!german.ok) throw new Error("expected filtered root");
    expect(german.data.data.items.map((item) => item.name)).toEqual(["Persönlich"]);
    await expect(listProvider({ cursor: "base0" })).rejects.toMatchObject({ code: "cursor_invalid", status: 409 });
  });

  test("a folder page maps entries, keeps writability, and reads half the limit from storage", async () => {
    ids.set("folder-id", { baseId: "base", path: "Docs" });
    folderWritable = false;
    next = "cursor-2";
    items = [
      { name: "Plans", path: "Docs/Plans", directory: true, size: 0, modified },
      { name: "photo.PNG", path: "Docs/photo.PNG", directory: false, size: 12, modified },
      { name: "notes", path: "Docs/notes", directory: false, size: 3, modified },
    ];
    const result = await listProvider({ parent: "folder-id", query: "o", cursor: "cursor-1", limit: 25 });
    if (!result.ok) throw new Error("expected folder page");
    expect(folderCalls).toEqual([{ id: "folder-id", q: "o", after: "cursor-1", pageSize: 13 }]);
    expect(result.data.data).toEqual({
      writable: false,
      items: [
        {
          kind: "folder",
          id: entryRefId("base", "Docs/Plans")!,
          name: "Plans",
          updatedAt: modified,
          icon: expect.stringMatching(/^ti ti-/),
        },
        {
          kind: "file",
          id: entryRefId("base", "Docs/photo.PNG")!,
          name: "photo.PNG",
          size: 12,
          mediaType: "image/png",
          updatedAt: modified,
          icon: expect.stringMatching(/^ti ti-/),
        },
        {
          kind: "file",
          id: entryRefId("base", "Docs/notes")!,
          name: "notes",
          size: 3,
          mediaType: "application/octet-stream",
          updatedAt: modified,
          icon: expect.stringMatching(/^ti ti-/),
        },
      ],
      next: "cursor-2",
    });
    expect(capabilityResultSchema(FileProviderListDataSchema).safeParse(result.data).success).toBe(true);
    await expect(listProvider({ parent: "unknown" })).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  test("a tree search below a folder finds names in every folder below it, each with its location", async () => {
    ids.set("folder-id", { baseId: "base", path: "Intern" });
    folderWritable = true;
    next = "hits-2";
    items = [
      { name: "Hinweis.pdf", path: "Intern/Info-Blätter/Schilder/Hinweis.pdf", directory: false, size: 4, modified },
      { name: "Hinweise", path: "Intern/Hinweise", directory: true, size: 0, modified },
    ];
    const result = await listProvider({ parent: "folder-id", query: "  hinweis a b c d e f g h i ", scope: "tree", limit: 20 });
    if (!result.ok) throw new Error("expected search page");
    // Filegate takes at most eight words; the page holds at most the requested limit.
    expect(searches).toEqual([
      { id: "folder-id", q: "hinweis a b c d e f g", after: undefined, pageSize: 20, signal: context.signal, folder: true },
    ]);
    expect(result.data.data.writable).toBe(true);
    expect(result.data.data.next).toBe("s:hits-2");
    expect(result.data.data).not.toHaveProperty("incomplete");
    await listProvider({ parent: "folder-id", query: "hinweis", scope: "tree", cursor: "s:hits-2" });
    expect(searches.at(-1)).toMatchObject({ id: "folder-id", after: "hits-2" });
    searches.pop();
    expect(result.data.data.items.map((item) => [item.name, "location" in item ? item.location : undefined])).toEqual([
      ["Hinweis.pdf", "Info-Blätter / Schilder"],
      ["Hinweise", undefined],
    ]);
    expect(capabilityResultSchema(FileProviderListDataSchema).safeParse(result.data).success).toBe(true);
    // Without a query, or with the default scope, the folder page answers as before.
    await listProvider({ parent: "folder-id", scope: "tree" });
    await listProvider({ parent: "folder-id", query: "hinweis" });
    expect(searches).toHaveLength(1);
    expect(folderCalls).toHaveLength(2);
  });

  test("a tree search at the root walks the storage bases one page at a time and names the base in each location", async () => {
    const home = { ...base, id: "cloud:users:me", name: "alice" };
    const team = { ...base, id: "cloud:groups:a", name: "alpha", kind: "groups" as const };
    baseItems = [team, home];
    items = [{ name: "plan.pdf", path: "Projekte/plan.pdf", directory: false, size: 4, modified }];
    next = null;
    const first = await listProvider({ query: "plan", scope: "tree" });
    if (!first.ok) throw new Error("expected first base");
    expect(first.data.data.items.map((item) => ("location" in item ? item.location : undefined))).toEqual(["Personal / Projekte"]);
    expect(first.data.data.next).toBe("t1");
    next = "inner";
    const second = await listProvider({ query: "plan", scope: "tree", cursor: "t1" });
    if (!second.ok) throw new Error("expected second base");
    expect(second.data.data.items.map((item) => ("location" in item ? item.location : undefined))).toEqual(["alpha / Projekte"]);
    expect(second.data.data.next).toBe("t1:inner");
    expect(searches.map((input) => [input.baseId, input.after])).toEqual([
      ["cloud:users:me", undefined],
      ["cloud:groups:a", undefined],
    ]);
    await listProvider({ query: "plan", scope: "tree", cursor: "t1:inner" });
    expect(searches.at(-1)).toMatchObject({ baseId: "cloud:groups:a", after: "inner" });
    await expect(listProvider({ query: "plan", scope: "tree", cursor: "t7" })).rejects.toMatchObject({
      code: "cursor_invalid",
      status: 409,
    });
    await expect(listProvider({ query: "plan", scope: "tree", cursor: "2" })).rejects.toMatchObject({
      code: "cursor_invalid",
      status: 409,
    });
  });

  test("a tree Filegate refuses for an unreadable folder below falls back to the folder's own names, marked incomplete", async () => {
    ids.set("folder-id", { baseId: "base", path: "Intern" });
    refusedTrees.add("folder-id");
    folderWritable = true;
    next = "names-2";
    items = [{ name: "Plan.pdf", path: "Intern/Plan.pdf", directory: false, size: 4, modified }];
    const first = await listProvider({ parent: "folder-id", query: "plan", scope: "tree", limit: 20 });
    if (!first.ok) throw new Error("expected a fallback page");
    expect(first.data.data).toMatchObject({ writable: true, next: "f:names-2", incomplete: true });
    expect(first.data.data.items.map((item) => [item.name, "location" in item ? item.location : undefined])).toEqual([
      ["Plan.pdf", undefined],
    ]);
    expect(folderCalls).toEqual([{ id: "folder-id", q: "plan", after: undefined, pageSize: 10 }]);
    expect(capabilityResultSchema(FileProviderListDataSchema).safeParse(first.data).success).toBe(true);
    // The fallback continues as a fallback, without asking for the tree again.
    next = null;
    const second = await listProvider({ parent: "folder-id", query: "plan", scope: "tree", cursor: "f:names-2", limit: 20 });
    if (!second.ok) throw new Error("expected the next fallback page");
    expect(second.data.data).toMatchObject({ next: null, incomplete: true });
    expect(folderCalls.at(-1)).toMatchObject({ after: "names-2" });
    expect(searches.filter((input) => input.folder)).toHaveLength(1);
    // A tree that becomes unreadable after its first page restarts the search instead of mixing both ways.
    await expect(listProvider({ parent: "folder-id", query: "plan", scope: "tree", cursor: "s:hits-2" })).rejects.toMatchObject({
      code: "cursor_invalid",
      status: 409,
    });
    await expect(listProvider({ parent: "folder-id", query: "plan", scope: "tree", cursor: "x:1" })).rejects.toMatchObject({
      code: "cursor_invalid",
    });
  });

  test("a tree search at the root leaves out a base whose tree is refused and continues with the next", async () => {
    const home = { ...base, id: "cloud:users:me", name: "alice" };
    const team = { ...base, id: "cloud:groups:a", name: "alpha", kind: "groups" as const };
    baseItems = [team, home];
    refusedTrees.add("cloud:users:me");
    items = [{ name: "plan.pdf", path: "plan.pdf", directory: false, size: 4, modified }];
    const first = await listProvider({ query: "plan", scope: "tree" });
    if (!first.ok) throw new Error("expected the refused base");
    expect(first.data.data).toMatchObject({ writable: false, items: [], next: "t1", incomplete: true });
    const second = await listProvider({ query: "plan", scope: "tree", cursor: "t1" });
    if (!second.ok) throw new Error("expected the readable base");
    expect(second.data.data.items.map((item) => item.name)).toEqual(["plan.pdf"]);
    expect(second.data.data).not.toHaveProperty("incomplete");
  });

  test("a tree search at the root reaches every base, also past the ten that global search names", async () => {
    baseItems = Array.from({ length: 12 }, (_, index) => ({
      ...base,
      id: `cloud:groups:g${String(index).padStart(2, "0")}`,
      name: `group ${String(index).padStart(2, "0")}`,
      kind: "groups" as const,
    }));
    items = [{ name: "plan.pdf", path: "plan.pdf", directory: false, size: 4, modified }];
    next = null;
    const eleventh = await listProvider({ query: "plan", scope: "tree", cursor: "t10" });
    if (!eleventh.ok) throw new Error("expected the eleventh base");
    expect(searches.at(-1)).toMatchObject({ baseId: "cloud:groups:g10" });
    expect(eleventh.data.data.next).toBe("t11");
    const last = await listProvider({ query: "plan", scope: "tree", cursor: "t11" });
    if (!last.ok) throw new Error("expected the last base");
    expect(last.data.data.next).toBeNull();
    await expect(listProvider({ query: "plan", scope: "tree", cursor: "t12" })).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  test("content.read reports the media type of the file name", async () => {
    ids.set("pdf-id", { baseId: "base", path: "Q3 report.PDF" });
    readName = "Q3 report.PDF";
    const read = await filesCapabilities.queries["content.read"].run({ id: "pdf-id" }, context);
    if (!read.ok) throw new Error("expected read");
    expect(read.data.stream).toMatchObject({ name: "Q3 report.PDF", mediaType: "application/pdf" });
    readName = "README";
    const plain = await filesCapabilities.queries["content.read"].run({ id: "pdf-id" }, context);
    if (!plain.ok) throw new Error("expected read");
    expect(plain.data.stream?.mediaType).toBe("application/octet-stream");
  });

  test("save creates only, inside the chosen folder, with a key bound to user and call", async () => {
    ids.set("root-id", { baseId: "base", path: "" });
    ids.set("docs-id", { baseId: "base", path: "Docs" });
    const save = filesCapabilities.actions["provider.save"];
    const caller = { ...context, idempotencyKey: "save-key" };
    const input = { parent: "docs-id", name: "Report (2).pdf", mediaType: "application/pdf", size: 4 };
    const first = await save.run(input, caller);
    await save.run(input, caller);
    await save.run({ ...input, parent: "root-id" }, { ...caller, idempotencyKey: "other-key" });
    if (!first.ok) throw new Error("expected save");
    expect(first.data.data).toEqual({});
    expect(first.data).not.toHaveProperty("refs");
    expect(first.data.stream).toMatchObject({ direction: "write", name: "Report (2).pdf", mediaType: "application/pdf", size: 4 });
    expect(uploadInputs).toEqual([
      expect.objectContaining({ baseId: "base", path: "Docs/Report (2).pdf", size: 4, onConflict: "error" }),
      expect.objectContaining({ baseId: "base", path: "Docs/Report (2).pdf", size: 4, onConflict: "error" }),
      expect.objectContaining({ baseId: "base", path: "Report (2).pdf", onConflict: "error" }),
    ]);
    expect(uploadKeys[0]).toBe(uploadKeys[1]);
    expect(uploadKeys[2]).not.toBe(uploadKeys[0]);
    // The same caller key never collides with an upload through content.create.
    await filesCapabilities.actions["content.create"].run(
      { path: "Docs/Report (2).pdf", size: 4, mediaType: "application/pdf", onConflict: "error" },
      rootContext("base", caller),
    );
    expect(uploadKeys[3]).not.toBe(uploadKeys[0]);

    expect(await save.run({ ...input, size: 50 * 1024 * 1024 + 1 }, caller)).toMatchObject({ ok: false, error: { status: 400 } });
  });

  test("the root fails while storage is unreachable instead of listing fewer bases", async () => {
    const group = { ...base, id: "freeipa:groups:a", name: "alpha", area: "freeipa", kind: "groups" };
    baseItems = [{ ...base, id: "cloud:users:me", name: "alice" }];
    baseIssues = [{ area: "freeipa", code: "unavailable" }];
    await expect(listProvider({})).rejects.toMatchObject({ code: "unavailable", status: 503 });
    baseIssues = [];
    baseItems.push({ ...group, status: "unknown", reason: "unavailable" });
    await expect(listProvider({})).rejects.toMatchObject({ code: "unavailable", status: 503 });
    // A configuration state is not an outage: the bases the person cannot use stay out of the root.
    baseItems[1] = { ...group, status: "unknown", reason: "identity_incomplete" };
    baseIssues = [{ area: "freeipa", code: "freeipa_disabled" }];
    const root = await listProvider({});
    if (!root.ok) throw new Error("expected root page");
    expect(root.data.data.items.map((item) => item.name)).toEqual(["Personal"]);
  });

  test("save reports a taken name with the contract code and every other failure with its own", async () => {
    ids.set("docs-id", { baseId: "base", path: "Docs" });
    const save = filesCapabilities.actions["provider.save"];
    const stream = save.stream!;
    const caller = { ...context, idempotencyKey: "save-key" };
    const input = { parent: "docs-id", name: "report.pdf", mediaType: "application/pdf", size: 4 };
    const offer = { id: JSON.stringify({ baseId: "base", id: crypto.randomUUID() }) } as Parameters<typeof stream.status>[0];
    const write = () => stream.write(offer, new Blob(["data"]).stream(), caller);
    const conflict = { code: FILE_PROVIDER_NAME_CONFLICT, status: 409 };

    // A file or folder of that name before the transfer, a folder that appeared since, or a file published meanwhile.
    for (const code of ["path_conflict", "not_file", "write_conflict"]) {
      serviceFailure = new MockFilesError(code, 409);
      await expect(save.run(input, caller)).rejects.toMatchObject(conflict);
      await expect(write()).rejects.toMatchObject(conflict);
      await expect(stream.status(offer, caller)).rejects.toMatchObject(conflict);
    }
    for (const [code, status] of [
      ["insufficient_space", 409],
      ["upload_changed", 409],
      ["operation_conflict", 409],
      ["not_file", 400],
      ["unavailable", 503],
    ] as const) {
      serviceFailure = new MockFilesError(code, status);
      await expect(save.run(input, caller)).rejects.toMatchObject({ code, status });
      await expect(write()).rejects.toMatchObject({ code, status });
    }
    // Files' own upload keeps its codes.
    serviceFailure = new MockFilesError("path_conflict", 409);
    await expect(
      filesCapabilities.actions["content.create"].stream.write(offer, new Blob(["data"]).stream(), caller),
    ).rejects.toMatchObject({
      code: "path_conflict",
      status: 409,
    });
  });

  test("a receipt for a very deep folder stays valid with the entry's deep link", async () => {
    const folder = Array.from({ length: 12 }, (_, index) => `${index}${"報告書".repeat(7)}`).join("/");
    uploaded = { name: "report.pdf", path: `${folder}/report.pdf`, directory: false, size: 4, modified };
    const stream = filesCapabilities.actions["provider.save"].stream!;
    const offer = { id: JSON.stringify({ baseId: "base", id: crypto.randomUUID() }) } as Parameters<typeof stream.status>[0];
    const receipt = await stream.write(offer, new Blob(["data"]).stream(), context);
    const id = receipt.data?.file?.id ?? "";
    expect(receipt).toEqual({
      data: { file: { id, name: "report.pdf", size: 4 } },
      refs: [{ type: "filesv2.entry", id, title: "report.pdf" }],
      links: [{ rel: "open", href: `/app/filesv2/ref/${encodeURIComponent(id)}` }],
    });
    expect(capabilityResultSchema(FileProviderSaveDataSchema).safeParse(receipt).success).toBe(true);
    expect(capabilityResultSchema(filesCapabilities.actions["provider.save"].data).safeParse(receipt).success).toBe(true);

    // A shallow folder keeps its folder link, and content.read follows the same bound.
    uploaded = { ...uploaded, path: "Docs/report.pdf" };
    expect((await stream.write(offer, new Blob(["data"]).stream(), context)).links).toEqual([
      { rel: "open", href: "/app/filesv2?base=base&path=Docs" },
    ]);
    ids.set("deep-id", { baseId: "base", path: `${folder}/report.pdf` });
    const read = await filesCapabilities.queries["content.read"].run({ id: "deep-id" }, context);
    if (!read.ok) throw new Error("expected read");
    expect(read.data.links).toEqual([{ rel: "open", href: `/app/filesv2/ref/${encodeURIComponent(id)}` }]);
  });
});

test("approval reviews name the file, its storage, and the change in the reader's language", async () => {
  baseItems = [{ ...base, id: "home" }];
  const rename = filesCapabilities.actions["entry.rename"].review!;
  const german = await rename({ path: "Berichte/report.csv", name: "q3.csv" }, rootContext("home", { ...context, locale: "de-DE" }));
  expect(german).toEqual({
    ok: true,
    data: {
      message: "„report.csv“ in „q3.csv“ umbenennen.",
      details: [
        { label: "Ablage", value: "Persönlich" },
        { label: "Pfad", value: "Berichte/report.csv" },
        { label: "Neuer Name", value: "q3.csv" },
      ],
      approvalScope: "base:home",
    },
  });
  const created = await filesCapabilities.actions["content.create"].review!(
    { path: "test.csv", size: 2048, mediaType: "text/csv", onConflict: "error" },
    rootContext("home", context),
  );
  expect(created).toEqual({
    ok: true,
    data: {
      message: "Create the file “test.csv”.",
      details: [
        { label: "Storage", value: "Personal" },
        { label: "Path", value: "test.csv" },
        { label: "Size", value: "2 KiB" },
      ],
      approvalScope: "base:home",
    },
  });
  // Replacing content, a copy into another base, and trashing ask every time.
  const replaced = await filesCapabilities.actions["content.create"].review!(
    { path: "test.csv", size: 2048, mediaType: "text/csv", onConflict: "overwrite", expectedRevision: "r1" },
    rootContext("home", context),
  );
  expect(replaced.ok && "approvalScope" in replaced.data).toBe(false);
  baseItems = [
    { ...base, id: "home" },
    { ...base, id: "team" },
  ];
  const copy = filesCapabilities.actions["entry.copy"].review!;
  const across = await copy({ path: "test.csv", folder: "" }, rootContext("home", context, "team"));
  expect(across.ok && "approvalScope" in across.data).toBe(false);
  expect(await copy({ path: "test.csv", folder: "Archiv" }, rootContext("home", context, "home"))).toMatchObject({
    ok: true,
    data: { approvalScope: "base:home" },
  });
  expect(filesCapabilities.actions["entry.trash"]).not.toHaveProperty("approval");
  expect(
    Object.entries(filesCapabilities.actions)
      .filter(([, action]) => "approval" in action && action.approval === "rememberable")
      .map(([id]) => id)
      .sort(),
  ).toEqual([
    "content.create",
    "entry.copy",
    "entry.move",
    "entry.rename",
    "file.save.v1",
    "folder.create",
    "provider.save",
    "trash.restore",
  ]);
  const trashed = await filesCapabilities.actions["entry.trash"].run(
    { path: "test.csv" },
    rootContext("home", { ...context, locale: "de" }),
  );
  expect(trashed.ok && trashed.data.summary).toBe("In den Papierkorb verschoben");
});

test("reviews stay within the review bounds and never scan storage bases", async () => {
  baseItems = [{ ...base, id: "home" }];
  const rename = filesCapabilities.actions["entry.rename"].review!;
  const long = "a".repeat(4000);
  const reviewed = await rename({ path: long, name: "b".repeat(255) }, rootContext("home", context));
  if (!reviewed.ok) throw new Error("expected a review");
  const review = CapabilityActionReviewSchema.parse(reviewed.data);
  expect(review.message.length).toBeLessThanOrEqual(1000);
  expect(review.message).toContain("…");
  expect(review.details).toContainEqual({ label: "Path", value: long });
  expect(basesCalls).toBe(0);
});

test("a change that would land under a public download share asks every time", async () => {
  baseItems = [{ ...base, id: "home" }];
  publicPaths = [{ baseId: "home", path: "Public" }];
  ids.set("public-folder", { baseId: "home", path: "Public" });
  try {
    const reviews = [
      await filesCapabilities.actions["content.create"].review!(
        { path: "Public/summary.md", size: 20, mediaType: "text/markdown", onConflict: "error" },
        rootContext("home", context),
      ),
      await filesCapabilities.actions["provider.save"].review!(
        { parent: "public-folder", name: "summary.md", size: 20, mediaType: "text/markdown" },
        context,
      ),
      await filesCapabilities.actions["folder.create"].review!({ path: "Public/Drafts" }, rootContext("home", context)),
      await filesCapabilities.actions["entry.rename"].review!({ path: "Public/a.pdf", name: "b.pdf" }, rootContext("home", context)),
      await filesCapabilities.actions["entry.move"].review!({ path: "passport.pdf", folder: "Public" }, rootContext("home", context)),
      await filesCapabilities.actions["entry.copy"].review!(
        { path: "passport.pdf", folder: "Public" },
        rootContext("home", context, "home"),
      ),
      await filesCapabilities.actions["trash.restore"].review!({ id: "trash-1", path: "Public/report.csv" }, rootContext("home", context)),
    ];
    for (const review of reviews) {
      expect(review.ok).toBe(true);
      expect(review.ok && "approvalScope" in review.data).toBe(false);
    }
    // The same move into a private folder can still be remembered for the base.
    expect(
      await filesCapabilities.actions["entry.move"].review!({ path: "passport.pdf", folder: "Private" }, rootContext("home", context)),
    ).toMatchObject({ ok: true, data: { approvalScope: "base:home" } });
  } finally {
    publicPaths = [];
  }
});

test("a restore review names the entry and where it returns to", async () => {
  baseItems = [{ ...base, id: "home" }];
  const restore = filesCapabilities.actions["trash.restore"].review!;
  expect(await restore({ id: "row" }, rootContext("home", { ...context, locale: "de" }))).toEqual({
    ok: true,
    data: {
      message: "„report.csv“ aus dem Papierkorb wiederherstellen.",
      details: [
        { label: "Ablage", value: "Persönlich" },
        { label: "Wiederherstellen nach", value: "Berichte/report.csv" },
      ],
      approvalScope: "base:home",
    },
  });
  // An entry without a known origin cannot be restored without a target; the review says so instead of guessing.
  trashOriginal = null;
  await expect(restore({ id: "fs:x" }, rootContext("home", { ...context, locale: "de" }))).rejects.toEqual({
    code: "restore_destination_required",
    message: errorMessage("restore_destination_required", "de"),
    status: 400,
  });
});

test("storage failures keep their code and carry the Files message in the caller's language", async () => {
  ids.set("docs-id", { baseId: "base", path: "Docs" });
  const german = { ...context, locale: "de", idempotencyKey: "save-key" };
  serviceFailure = new MockFilesError("path_conflict", 409);
  await expect(
    filesCapabilities.actions["provider.save"].run({ parent: "docs-id", name: "a.pdf", mediaType: "application/pdf", size: 4 }, german),
  ).rejects.toEqual({
    code: FILE_PROVIDER_NAME_CONFLICT,
    message: "Eine Datei oder ein Ordner mit diesem Namen ist bereits vorhanden.",
    status: 409,
  });
  const list = filesCapabilities.queries["entry.list"];
  serviceFailure = new FilegateError(403, "permission_denied", "private upstream message");
  await expect(list.run(list.input.parse({}), rootContext(base.id, german))).rejects.toEqual({
    code: "forbidden",
    message: "Du hast keine Leseberechtigung für diesen Pfad.",
    status: 403,
  });
});

test("every declared Type has a reader open-link case or an explicit reason", async () => {
  const id = await persistedEntryRefId("base", "report.csv");
  const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
    storage: {
      reader: "storage.read",
      read: async () => filesCapabilities.queries["storage.read"].run({ id: "10000000-0000-4000-8000-000000000001" }, context),
    },
    template: {
      reader: "template.read",
      read: async () => filesCapabilities.queries["template.read"].run({ id: "10000000-0000-4000-8000-000000000001" }, context),
    },
    entry: { reader: "entry.read", read: async () => filesCapabilities.queries["entry.read"].run({ id }, context) },
    folder: {
      reader: "folder.read",
      read: async () => filesCapabilities.queries["folder.read"].run({ id: await persistedEntryRefId("base", "") }, context),
    },
  };
  expect(Object.keys(cases).sort()).toEqual(Object.keys(filesCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(filesCapabilities.types)) {
    const fixture = cases[typeId];
    if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
    expect(fixture.reader).toBe(type.reader);
    const result = await fixture.read();
    if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
    assertResourceOpenLink(result.data);
  }
});

for (const [locale, file, folder] of [
  ["en", "File", "Folder"],
  ["de", "Datei", "Ordner"],
] as const) {
  for (const directory of [false, true]) {
    test(`entry reader describes ${directory ? "folders" : "files"} in ${locale}`, async () => {
      for (const [path, place] of [
        ["Docs/Planning/report", "Planning"],
        // the account's identifier never names the person's own storage
        ["report", locale === "de" ? "Persönlich" : "Personal"],
        ["Docs/Plan\nning/report", "Plan ning"],
        [`${"x".repeat(200)}/report`, "x".repeat(200)],
      ] as const) {
        ids.set("entry-id", { baseId: "base", path });
        items = [{ ...entry(path), directory }];
        const result = await filesCapabilities.queries["entry.read"].run({ id: "entry-id" }, { ...context, locale });
        if (!result.ok) throw new Error("Expected entry");
        expect(result.data.refs![0]).toMatchObject({ context: `${directory ? folder : file} in ${place}`.slice(0, 200) });
        expect(result.data.refs![0]).not.toHaveProperty("status");
      }
    });
  }
}

test("Files exposes fixed root targets and a separate copy destination without changing provider input", () => {
  const manifest = compileCapabilityManifest("filesv2", filesCapabilities);
  for (const action of manifest.actions.filter((action) => action.localId !== "provider.save")) {
    expect(action.target).toBe("entry");
    expect(action.inputSchema.properties).not.toHaveProperty("baseId");
    expect(action.inputSchema.properties).not.toHaveProperty("targetBaseId");
    expect(capabilityToolInputSchema(action).properties).toHaveProperty("entry");
  }
  const copy = manifest.actions.find((action) => action.localId === "entry.copy")!;
  expect(copy.refs).toEqual({ targetRootId: "entry" });
  const call = capabilityCallFromTool("filesv2", copy, { entry: "root-a", targetRootId: "root-b", path: "a.txt", folder: "Docs" });
  expect(call).toEqual({
    capability: "filesv2.entry.copy",
    target: { type: "filesv2.entry", id: "root-a" },
    refs: { targetRootId: { type: "filesv2.entry", id: "root-b" } },
    input: { path: "a.txt", folder: "Docs" },
  });
  expect(() => normalizeCapabilityCall("filesv2", copy, { target: call.target, input: call.input })).toThrow();
  const provider = manifest.actions.find((action) => action.localId === "provider.save")!;
  expect(provider.target).toBeUndefined();
  expect(provider.code).toBe(false);
  expect(fileProviderIssues(manifest)).toEqual([]);
});

test("entries cannot redirect an action to another root through its input or use a folder as the root", async () => {
  const targetA = rootContext("base-a", context);
  ids.set("entry-from-b", { baseId: "base-b", path: "Private/file.txt" });
  const action = filesCapabilities.actions["entry.rename"];
  // Base-relative paths cannot select another base. An old or injected base ID fails at the input boundary.
  expect(action.input.safeParse({ baseId: "base-b", path: "Private/file.txt", name: "new.txt" }).success).toBe(false);
  expect(action.input.safeParse({ id: "entry-from-b", path: "Private/file.txt", name: "new.txt" }).success).toBe(false);
  for (const invoke of [action.review!, action.run]) {
    await expect(
      invoke({ path: "file.txt", name: "new.txt" }, { ...targetA, target: { type: "filesv2.entry", id: "entry-from-b" } }),
    ).rejects.toMatchObject({ code: "root_target_required", status: 400 });
    await expect(invoke({ path: "../base-b/file.txt", name: "new.txt" }, targetA)).rejects.toMatchObject({ code: "invalid_path" });
  }
  const copy = filesCapabilities.actions["entry.copy"];
  for (const invoke of [copy.review!, copy.run]) {
    await expect(
      invoke({ path: "file.txt", folder: "" }, { ...targetA, refs: { targetRootId: { type: "filesv2.entry", id: "entry-from-b" } } }),
    ).rejects.toMatchObject({ code: "root_target_required", status: 400 });
  }
});

test("root discovery supplies opaque entry refs rather than requiring base ID encoding", async () => {
  const roots = await filesCapabilities.queries["bases.list"].run({}, context);
  if (!roots.ok) throw new Error("Expected root discovery");
  const root = roots.data.data.items[0]!;
  expect(root.ref.type).toBe("filesv2.entry");
  expect(ids.get(root.ref.id)).toEqual({ baseId: root.id, path: "" });
  const read = await filesCapabilities.queries["entry.read"].run({ id: root.ref.id }, context);
  if (!read.ok) throw new Error("Expected canonical root reader");
  expect(read.data.data).toMatchObject({ path: "", directory: true });
  assertResourceOpenLink(read.data);
});

test("review and execution cannot restore an entry from another target root", async () => {
  const caller = rootContext("base-a", context);
  trashBases.set("entry-from-b", "base-b");
  trashLocations.length = 0;
  const restore = filesCapabilities.actions["trash.restore"];
  try {
    for (const invoke of [restore.review!, restore.run]) {
      await expect(invoke({ id: "entry-from-b", path: "recovered.txt" }, caller)).rejects.toMatchObject({ code: "not_found", status: 404 });
    }
    // The owning trash service keys each row by the authorized base, not by ID alone.
    expect(trashLocations).toEqual([
      { baseId: "base-a", id: "entry-from-b", path: "recovered.txt" },
      { baseId: "base-a", id: "entry-from-b", path: "recovered.txt" },
    ]);
  } finally {
    trashBases.clear();
  }
});

test("the template reader supplies Manage only after the template share service admits the caller", async () => {
  const reader = filesCapabilities.queries["template.read"];
  const id = "10000000-0000-4000-8000-000000000001";
  try {
    templateReadAllowed = true;
    const result = await reader.run({ id }, context);
    expect(result).toMatchObject({ ok: true, data: { data: { view: { title: "Letter", permission: "admin" } } } });
    templateReadAllowed = false;
    expect(await reader.run({ id }, context)).toMatchObject({ ok: false, error: { status: 403 } });
  } finally {
    templateReadAllowed = true;
  }
});

test("the storage reader supplies Manage only after the machine storage service admits the caller", async () => {
  const reader = filesCapabilities.queries["storage.read"];
  const id = "10000000-0000-4000-8000-000000000001";
  try {
    const result = await reader.run({ id }, context);
    expect(result).toMatchObject({ ok: true, data: { data: { view: { title: "Machine", permission: "admin" } } } });
    storageReadAllowed = false;
    expect(await reader.run({ id }, context)).toMatchObject({ ok: false, error: { status: 403 } });
  } finally {
    storageReadAllowed = true;
  }
});

test("file.save.v1 adapts FileRef metadata to the normal upload, key and durable receipt", async () => {
  uploadKeys.length = 0;
  const action = filesCapabilities.actions["file.save.v1"];
  ids.set("destination", { baseId: "base", path: "" });
  const input = action.input.parse({
    path: "Reports/report.csv",
    file: { name: "source.csv", size: 4, mediaType: "text/csv" },
  });
  const caller = rootContext("base", { ...context, idempotencyKey: "chat-file-save" });
  const first = await action.run(input, caller);
  const retry = await action.run(input, caller);
  expect(first.ok && retry.ok && first.data.stream?.id === retry.data.stream?.id).toBe(true);
  expect(uploadKeys).toHaveLength(2);
  expect(uploadKeys[0]).toBe(uploadKeys[1]);
  expect(uploadInputs[0]).toMatchObject({ baseId: "base", path: "Reports/report.csv", size: 4, onConflict: "error" });
  uploaded = { ...entry("Reports/report.csv"), name: "report.csv", size: 4 };
  if (!first.ok || !first.data.stream) throw new Error("expected prepared upload");
  const receipt = await action.stream.write(first.data.stream, new Blob(["data"]).stream(), caller);
  const status = await action.stream.status(first.data.stream, caller);
  expect(status).toEqual({ state: "completed", result: receipt });
  expect(receipt.data).toMatchObject({ entry: { name: "report.csv", size: 4 } });
});

test("file.save.v1 refuses oversized files and requires a revision to overwrite", async () => {
  const action = filesCapabilities.actions["file.save.v1"];
  ids.set("destination", { baseId: "base", path: "" });
  const fields = { path: "Reports/report.csv", file: { size: 50 * 1024 * 1024 + 1, mediaType: "text/csv" } };
  expect(await action.run(action.input.parse(fields), rootContext("base", context))).toMatchObject({ ok: false });
  expect(uploadInputs).toHaveLength(0);
  expect(action.input.safeParse({ ...fields, onConflict: "overwrite" }).success).toBe(false);
});

test("file.save.v1 preserves the upload collision and explicit versioned overwrite policy", async () => {
  const action = filesCapabilities.actions["file.save.v1"];
  ids.set("destination", { baseId: "base", path: "" });
  const input = action.input.parse({
    path: "Reports/report.csv",
    file: { size: 4, mediaType: "text/csv" },
    onConflict: "overwrite",
    expectedRevision: "revision-one",
  });
  const review = await action.review(input, rootContext("base", context));
  expect(review.ok && review.data).not.toHaveProperty("approvalScope");
  await action.run(input, rootContext("base", context));
  expect(uploadInputs[0]).toMatchObject({ onConflict: "overwrite", expectedRevision: "revision-one" });
  serviceFailure = new MockFilesError("path_conflict", 409);
  await expect(action.run({ ...input, onConflict: "error" }, rootContext("base", context))).rejects.toMatchObject({
    code: "path_conflict",
    status: 409,
  });
});

test("file.save.v1 rechecks write access at preparation, write, status and abort", async () => {
  const action = filesCapabilities.actions["file.save.v1"];
  ids.set("destination", { baseId: "base", path: "" });
  const input = action.input.parse({ path: "Reports/report.csv", file: { size: 4, mediaType: "text/csv" } });
  const offer = await action.run(input, rootContext("base", context));
  if (!offer.ok || !offer.data.stream) throw new Error("expected prepared upload");
  serviceFailure = new MockFilesError("forbidden", 403);
  await expect(action.review(input, rootContext("base", context))).rejects.toMatchObject({ status: 403 });
  await expect(action.run(input, rootContext("base", context))).rejects.toMatchObject({ status: 403 });
  await expect(action.stream.write(offer.data.stream, new Blob(["data"]).stream(), context)).rejects.toMatchObject({ status: 403 });
  await expect(action.stream.status(offer.data.stream, context)).rejects.toMatchObject({ status: 403 });
  await expect(action.stream.abort(offer.data.stream, context)).rejects.toMatchObject({ status: 403 });
});

for (const [locale, size, modified, folder, storage] of [
  ["en", "Size", "Modified", "Folder path", "Personal"],
  ["de", "Größe", "Geändert", "Ordnerpfad", "Persönlich"],
] as const) {
  test(`entry reader previews an image in ${locale} with its picture from Files' own checked route, before the details`, async () => {
    ids.set("image-id", { baseId: "base", path: "Photos/image.png" });
    items = [{ ...entry("Photos/image.png"), name: "image.png", modified: "2026-09-19T12:00:00Z", revision: "r/7 ü" }];
    const result = await filesCapabilities.queries["entry.read"].run({ id: "image-id" }, { ...context, locale });
    if (!result.ok) throw new Error("Expected readable entry");
    const view = bindView(result.data.view, result.data.data);
    validateBlocks(view.blocks, "preview", { appId: "filesv2", appPrefixes: ["/app/filesv2", "/api/filesv2"], envelope: result.data });
    expect(view.blocks).toEqual([
      { kind: "Image", src: "/api/filesv2/entries/image-id/image?rev=r%2F7+%C3%BC", alt: "image.png", ratio: 4 / 3 },
      {
        kind: "Detail",
        title: "Details",
        items: [
          { label: size, value: 4, format: { unit: "B" } },
          { label: modified, value: expect.any(String) },
          { label: folder, value: `${storage} / Photos` },
        ],
      },
    ]);
    const detail = view.blocks[1];
    if (detail?.kind !== "Detail") throw new Error("Expected details");
    expect(detail.items[1]?.value).toContain(locale === "de" ? "Sept." : "Sep");
    // 12:00 UTC is 14:00 in Berlin, the installation's zone.
    expect(detail.items[1]?.value).toContain("14:00");
    // The view carries a path to the checked route, never a lease that works without the reader's session.
    expect(downloads).toEqual([]);
  });
}

for (const [locale, page] of [
  ["en", "report.pdf, page 1"],
  ["de", "report.pdf, Seite 1"],
] as const) {
  test(`entry reader previews a PDF in ${locale} with its first page as an upright A4 picture from the same checked route`, async () => {
    ids.set("pdf-id", { baseId: "base", path: "Docs/report.pdf" });
    items = [{ ...entry("Docs/report.pdf"), name: "report.pdf", revision: "r2" }];
    const result = await filesCapabilities.queries["entry.read"].run({ id: "pdf-id" }, { ...context, locale });
    if (!result.ok) throw new Error("Expected readable entry");
    const view = bindView(result.data.view, result.data.data);
    validateBlocks(view.blocks, "preview", { appId: "filesv2", appPrefixes: ["/app/filesv2", "/api/filesv2"], envelope: result.data });
    expect(view.blocks.map((block) => block.kind)).toEqual(["Image", "Detail"]);
    expect(view.blocks[0]).toEqual({ kind: "Image", src: "/api/filesv2/entries/pdf-id/image?rev=r2", alt: page, ratio: 210 / 297 });
    expect(downloads).toEqual([]);
  });
}

test("entry reader shows the first page of office documents too", async () => {
  ids.set("docx-id", { baseId: "base", path: "Docs/offer.docx" });
  items = [{ ...entry("Docs/offer.docx"), name: "offer.docx" }];
  const result = await filesCapabilities.queries["entry.read"].run({ id: "docx-id" }, context);
  if (!result.ok) throw new Error("Expected readable entry");
  expect(bindView(result.data.view, result.data.data).blocks[0]).toMatchObject({ kind: "Image", alt: "offer.docx, page 1" });
});

test("entry reader shows no picture for text, vector graphics, or folders", async () => {
  for (const [path, name] of [
    ["Docs/notes.txt", "notes.txt"],
    ["Docs/vector.svg", "vector.svg"],
    ["", "Home"],
  ] as const) {
    ids.set(`plain-${name}`, { baseId: "base", path });
    items = path ? [{ ...entry(path), name }] : [];
    const result = await filesCapabilities.queries["entry.read"].run({ id: `plain-${name}` }, context);
    if (!result.ok) throw new Error("Expected readable entry");
    expect(bindView(result.data.view, result.data.data).blocks.map((block) => block.kind)).toEqual(["Detail"]);
  }
});

test("the entry reader shows the change time in the setting's default zone when the installation's is empty", async () => {
  ids.set("image-id", { baseId: "base", path: "Photos/image.png" });
  items = [{ ...entry("Photos/image.png"), name: "image.png", modified: "2026-09-19T12:00:00Z" }];
  installationZone = " ";
  try {
    const result = await filesCapabilities.queries["entry.read"].run({ id: "image-id" }, { ...context, locale: "de" });
    if (!result.ok) throw new Error("Expected readable entry");
    const detail = bindView(result.data.view, result.data.data).blocks.find((block) => block.kind === "Detail");
    if (detail?.kind !== "Detail") throw new Error("Expected details");
    // Europe/Berlin, the default of `app.timezone`, as Mail's previews fall back to.
    expect(detail.items[1]?.value).toContain("14:00");
  } finally {
    installationZone = "Europe/Berlin";
  }
});

test("every Query people see says in English and German what it did once it finished", async () => {
  const { filesCapabilityPresentation } = await import("./capability-presentation");
  const visible = Object.entries(filesCapabilities.queries).filter(([, query]) => !("appOnly" in query && query.appOnly));
  const queries = filesCapabilityPresentation.translations.de?.queries ?? {};
  const missing = visible.flatMap(([id]) => {
    const english = filesCapabilityPresentation.doneTitles?.[id];
    const german = (queries as Record<string, { doneTitle?: string }>)[id]?.doneTitle;
    return english && german ? [] : [id];
  });
  expect(missing).toEqual([]);
});

describe("Files discussions contract", () => {
  // continuations are sealed with a key of the platform's secret
  let secret: ReturnType<typeof stubConnections> | undefined;
  beforeAll(() => {
    secret = stubConnections();
  });
  afterAll(() => secret?.mockRestore());
  test("the catalog declares a compatible role without recursive types or activity", async () => {
    const { compileCapabilityManifest } = await import("@k2b/cloud/capabilities/testing");
    const manifest = compileCapabilityManifest("filesv2", filesCapabilities);
    expect(manifest.discussions).toEqual({ item: "entry", containers: "folder.containers" });
    expect(discussionsIssues(manifest)).toEqual([]);
    expect(manifest.resourceTypes).toEqual(
      expect.arrayContaining([
        { type: "entry", container: "folder", view: true, readable: true },
        { type: "folder", view: true },
      ]),
    );
  });

  test("file readers report their current folder and folders authorize their own view", async () => {
    const folder = { ...entry("Docs"), name: "Docs", directory: true, resourceId: "folder-id" };
    items = [folder, entry("Docs/report.csv")];
    ids.set("file-id", { baseId: "base", path: "Docs/report.csv" });
    const result = await filesCapabilities.queries["entry.read"].run({ id: "file-id" }, context);
    if (!result.ok) throw new Error("expected file");
    assertResourceView(result.data, { type: "filesv2.folder", id: await persistedEntryRefId("base", "Docs") });
    const root = await filesCapabilities.queries["folder.read"].run({ id: await persistedEntryRefId("base", "") }, context);
    if (!root.ok) throw new Error("expected root");
    assertResourceView(root.data);
    assertResourceOpenLink(root.data);
    expect((await filesCapabilities.queries["folder.read"].run({ id: "file-id" }, context)).ok).toBe(false);
  });

  test("container output limits may change within a fixed source page and across bases", async () => {
    baseItems = [
      { ...base, id: "a" },
      { ...base, id: "b" },
    ];
    items = Array.from({ length: 4 }, (_, i) => ({ ...entry(`folder${i}`), name: `Folder ${i}`, directory: true }));
    const query = filesCapabilities.queries["folder.containers"];
    const first = await query.run(query.input.parse({ limit: 2 }), context);
    if (!first.ok) throw new Error("expected page");
    expect(first.data.data.items).toHaveLength(2);
    expect(DiscussionContainersDataSchema.safeParse(first.data.data).success).toBe(true);
    const second = await query.run(query.input.parse({ limit: 3, cursor: first.data.data.next }), context);
    if (!second.ok) throw new Error("expected continuation");
    expect(second.data.data.items.map((item) => item.title)).toEqual(["Folder 1", "Folder 2", "Folder 3"]);
    const third = await query.run(query.input.parse({ limit: 10, cursor: second.data.data.next }), context);
    if (!third.ok) throw new Error("expected next base");
    expect(third.data.data.items).toHaveLength(5);
    expect(third.data.data.next).toBeNull();
    expect(new Set([...first.data.data.items, ...second.data.data.items, ...third.data.data.items].map((item) => item.ref.id)).size).toBe(
      10,
    );
  });

  test("empty filtered source pages continue and stale or malformed cursors fail", async () => {
    baseItems = [
      { ...base, id: "a" },
      { ...base, id: "b" },
    ];
    const query = filesCapabilities.queries["folder.containers"];
    const first = await query.run(query.input.parse({ query: "absent" }), context);
    if (!first.ok) throw new Error("expected filtered page");
    expect(first.data.data.items).toEqual([]);
    expect(first.data.data.next).not.toBeNull();
    for (const cursor of ["invalid", Buffer.from(JSON.stringify({ v: 1, base: "a", offset: -1 })).toString("base64url")]) {
      await expect(query.run(query.input.parse({ cursor }), context)).rejects.toMatchObject({ code: "cursor_invalid", status: 409 });
    }
    await expect(query.run(query.input.parse({ cursor: first.data.data.next, query: "changed" }), context)).rejects.toMatchObject({
      code: "cursor_invalid",
      status: 409,
    });
    baseItems = [];
    await expect(query.run(query.input.parse({ cursor: first.data.data.next, query: "absent" }), context)).rejects.toMatchObject({
      code: "cursor_invalid",
      status: 409,
    });
  });

  test("listing propagates access failures and storage outages with localized Files errors", async () => {
    serviceFailure = new FilegateError(503, "internal", "private upstream details");
    const query = filesCapabilities.queries["folder.containers"];
    await expect(query.run(query.input.parse({}), { ...context, locale: "de" })).rejects.toMatchObject({
      code: "unavailable",
      status: 503,
      message: errorMessage("unavailable", "de"),
    });
  });
});
