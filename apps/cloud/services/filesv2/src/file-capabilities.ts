import { createHash } from "node:crypto";
import {
  type CapabilityActionDefinition,
  type CapabilityExecutionContext,
  CapabilityFileMetadataSchema,
  type CapabilityResult,
  CapabilitySemanticLinkSchema,
  type CapabilityStream,
  capabilityPage,
  FILE_PROVIDER_NAME_CONFLICT,
  type FileProviderEntry,
  FileProviderListDataSchema,
  FileProviderSaveInputSchema,
  FileProviderTreeListInputSchema,
} from "@k2b/cloud/contracts";
import { serviceAccounts } from "@k2b/cloud/services";
import { FilegateError } from "@k2b/filegate";
import { err, fail, fileIcons, isServiceError, ok, text } from "@k2b/stdlib";
import { z } from "zod";
import { filegateErrorCode } from "./api/filegate-error";
import { errorMessage } from "./api/messages";
import { filesCapabilityMessages } from "./capability-messages";
import { BrowseQuerySchema, CONTENT_STREAM_LIMIT, checkSearch, type FileEntry, SEARCH_WORD_LIMIT, SearchQuerySchema } from "./contracts";
import { entryRef } from "./data/references";
import { uploads } from "./data/uploads";
import { markdownRevision } from "./document-assets";
import { capabilityCall } from "./files-call";
import { baseLabel } from "./frontend/base-label";
import { browserMessages } from "./frontend/browser-messages";
import { filesUrl } from "./frontend/urls";
import { FilesError, filesService } from "./service";
import { filesSubject } from "./service/machine-access";
import { strictName, userPath } from "./service/paths";

// Match the existing code-run file budget and stay within Cloud HTTP body budgets.
const Base = z.string().min(1).max(512).describe("Exact base ID returned by bases.list.");
const Path = z.string().max(4096).describe("Path relative to this storage base; empty means its root.");
const Location = z.object({ path: Path }).strict();
const Browse = BrowseQuerySchema.extend({
  path: BrowseQuerySchema.shape.path.describe("Folder path relative to the storage base."),
  after: BrowseQuerySchema.shape.after.describe("Cursor from the previous page; omit for the first page."),
  sort: BrowseQuerySchema.shape.sort.describe("Sort entries by this field."),
  order: BrowseQuerySchema.shape.order.describe("Ascending or descending order."),
  type: BrowseQuerySchema.shape.type.describe("Include all entries, files or directories."),
  groupFolders: BrowseQuerySchema.shape.groupFolders.describe("Group directories before files."),
}).strict();
const searchShape = SearchQuerySchema.shape;
const SearchInput = Browse.extend({
  q: searchShape.q.describe("Up to eight words; may be empty when a filter is set."),
  match: searchShape.match.describe("fuzzy also finds typos and abbreviations; exact only exact name parts."),
  in: searchShape.in.describe("path also matches folder names below the folder; name only the entry's own name."),
  sort: searchShape.sort.describe("relevance (the default with q) ignores order and groupFolders; name is the default without q."),
  ext: searchShape.ext.describe("Comma-separated extensions without dots, such as pdf,docx; excludes folders."),
  minSize: searchShape.minSize.describe("Inclusive minimum size in bytes; excludes folders."),
  maxSize: searchShape.maxSize.describe("Inclusive maximum size in bytes; excludes folders."),
  modifiedAfter: searchShape.modifiedAfter.describe("RFC 3339 time; modified at or after it."),
  modifiedBefore: searchShape.modifiedBefore.describe("RFC 3339 time; modified before it."),
})
  .strict()
  .superRefine(checkSearch);
const Target = Location.extend({ path: Path.min(1) }).strict();
const Entry = z.object({
  name: z.string(),
  path: z.string(),
  directory: z.boolean(),
  size: z.number(),
  modified: z.string(),
  revision: z.string().optional(),
});
const Ref = z.object({ type: z.literal("filesv2.entry"), id: z.string() });
const Item = Entry.extend({ ref: Ref, links: z.array(CapabilitySemanticLinkSchema).max(10) });
const Result = z.object({ baseId: Base, entry: Item.optional(), uploadId: z.string().optional() });
/** Files Actions are bound to a storage root, never a caller-selected folder level. */
const rootBase = async (c: CapabilityExecutionContext, ref: CapabilityExecutionContext["target"]): Promise<string> => {
  if (!ref || ref.type !== "filesv2.entry") throw new FilesError("not_found", 404);
  const root = await filesService.rootLocation(capabilityCall(c), ref.id);
  return root.baseId;
};
const rootInput = async <T extends object>(input: T, c: CapabilityExecutionContext) => {
  for (const [field, value] of Object.entries(input)) {
    if (typeof value !== "string") continue;
    if (field === "path" || field === "folder") userPath(value);
    if (field === "name") strictName(value);
  }
  return { ...input, baseId: await rootBase(c, c.target) };
};
/** Storage failures keep their stable Files code and carry the message Files shows, in the caller's locale. */
async function domain<T>(c: { locale: string }, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof FilesError) throw { code: e.code, message: errorMessage(e.code, c.locale), status: e.status };
    if (e instanceof FilegateError) {
      const code = filegateErrorCode(e);
      const status = code === "forbidden" ? 403 : code === "not_found" ? 404 : code === "unavailable" ? 503 : 409;
      throw { code, message: errorMessage(code, c.locale), status };
    }
    throw e;
  }
}
/** Files reports a taken name as these 409 codes; provider.save answers all of them with the contract's one code. */
const NAME_TAKEN = new Set(["path_conflict", "not_file", "write_conflict"]);
async function saveDomain<T>(c: { locale: string }, run: () => Promise<T>): Promise<T> {
  try {
    return await domain(c, run);
  } catch (e) {
    if (isServiceError(e) && e.status === 409 && NAME_TAKEN.has(e.code))
      throw { code: FILE_PROVIDER_NAME_CONFLICT, message: filesCapabilityMessages(c.locale).nameTaken, status: 409 };
    throw e;
  }
}
type ListedEntry = z.infer<typeof Entry> & { resourceId?: string };
const item = async (baseId: string, { resourceId, ...entry }: ListedEntry) => {
  const id = await entryRef(baseId, { path: entry.path, resourceId });
  return {
    ...entry,
    revision: markdownRevision(entry),
    ref: { type: "filesv2.entry" as const, id },
    links: openLink(`/app/filesv2/ref/${encodeURIComponent(id)}`, id),
  };
};
/** Capability links hold at most 2,048 characters; a deep path opens through the entry's deep link instead. */
const openLink = (href: string, id: string) => [
  { rel: "open" as const, href: href.length <= 2048 ? href : `/app/filesv2/ref/${encodeURIComponent(id)}` },
];
const result = async (baseId: string, entry: ListedEntry): Promise<CapabilityResult<z.infer<typeof Result>>> => {
  const listed = await item(baseId, entry);
  return {
    data: { baseId, entry: listed },
    refs: [{ ...listed.ref, title: entry.name }],
    links: openLink(filesUrl(baseId, entry.directory ? entry.path : entry.path.split("/").slice(0, -1).join("/")), listed.ref.id),
  };
};
/** Bun's media type table, by extension only; Files never sniffs content. */
const mediaTypeOf = (name: string) => Bun.file(name).type;

const providerEntry = async (baseId: string, entry: FileEntry): Promise<FileProviderEntry> => {
  const facts = {
    id: await entryRef(baseId, entry),
    name: entry.name,
    updatedAt: entry.modified,
    icon: `ti ${fileIcons.getFileIcon({ name: entry.name, type: entry.directory ? "directory" : "file" })}`,
  };
  return entry.directory ? { kind: "folder", ...facts } : { kind: "file", ...facts, size: entry.size, mediaType: mediaTypeOf(entry.name) };
};

type ProviderListInput = z.output<typeof FileProviderTreeListInputSchema>;

/** The caller's usable storage bases under the names Files shows, own storage first, in the provider root's order. */
const rootBases = async (c: CapabilityExecutionContext) => {
  const locale = c.locale ?? "en";
  const messages = browserMessages.resolve([locale]).t;
  const available = await filesService.bases(capabilityCall(c));
  // An outage must not look like lost storage: fail the whole root, even beside usable bases, so consumers offer a retry.
  if (available.issues.some((issue) => issue.code === "unavailable") || available.items.some((base) => base.reason === "unavailable"))
    throw new FilesError("unavailable", 503);
  return available.items
    .filter((base) => base.status === "existing")
    .map((base) => ({ base, name: baseLabel(base, messages, locale) }))
    .sort((a, b) => (a.base.kind === b.base.kind ? a.name.localeCompare(b.name, locale) : a.base.kind === "users" ? -1 : 1));
};

/** The provider root: the caller's usable storage bases as folders, under the names Files shows. Never writable. */
const providerRoot = async (c: CapabilityExecutionContext, input: ProviderListInput) => {
  const offset = input.cursor === undefined ? 0 : /^\d{1,6}$/.test(input.cursor) ? Number(input.cursor) : -1;
  if (offset < 0) throw new FilesError("cursor_invalid", 409);
  const q = input.query?.trim().toLocaleLowerCase();
  const bases = (await rootBases(c)).filter(({ name }) => !q || name.toLocaleLowerCase().includes(q));
  const page = bases.slice(offset, offset + input.limit);
  return {
    writable: false,
    items: await Promise.all(
      page.map(async ({ base, name }) => ({
        kind: "folder" as const,
        id: await entryRef(base.id, { path: "" }),
        name,
        icon: base.kind === "users" ? "ti ti-home" : "ti ti-users",
      })),
    ),
    next: offset + page.length < bases.length ? String(offset + page.length) : null,
  };
};

const LOCATION_LIMIT = 1024;
/** Filegate takes at most eight words; the first eight still find what the rest would narrow. */
const searchWords = (query: string) => query.trim().split(/\s+/).filter(Boolean).slice(0, SEARCH_WORD_LIMIT).join(" ");

/** A search hit as a provider entry, with the folders between the searched folder and the hit as its location. */
const providerHit = async (baseId: string, hit: FileEntry, searched: string, prefix: string[]): Promise<FileProviderEntry> => {
  const below = searched ? hit.path.slice(searched.length + 1) : hit.path;
  const location = [...prefix, ...below.split("/").slice(0, -1)].join(" / ");
  const entry = await providerEntry(baseId, hit);
  if (!location) return entry;
  return { ...entry, location: location.length <= LOCATION_LIMIT ? location : `…${location.slice(-(LOCATION_LIMIT - 1))}` };
};

/**
 * Filegate refuses a whole tree search under the person's Unix identity as soon as any folder below is unreadable, even
 * one that would not match. Shared and group storage often has such folders; that is no lost access.
 */
const treeRefused = (error: unknown) => error instanceof FilegateError && error.status === 403;

/**
 * A name search in a folder and every folder below it, each hit with its location. Cursors say which way the search
 * went: `s:` continues the tree search; `f:` continues the fallback when the tree was refused, which filters names
 * inside the folder only and marks every page `incomplete`. Without a parent it searches every storage base of the
 * caller, one search page per call (`t<base>:<cursor>`); a base whose tree is refused is left out and marks its page.
 */
const providerTreeSearch = async (c: CapabilityExecutionContext, input: ProviderListInput & { query: string }) => {
  const q = searchWords(input.query);
  const parent = input.parent;
  if (parent !== undefined) {
    const way = input.cursor === undefined ? "s" : input.cursor.slice(0, 2);
    const after = input.cursor?.slice(2) || undefined;
    if (way !== "s" && way !== "s:" && way !== "f:") throw new FilesError("cursor_invalid", 409);
    if (way !== "f:") {
      try {
        const page = await filesService.folderSearch(capabilityCall(c), {
          id: parent,
          q,
          after,
          pageSize: input.limit,
          signal: c.signal,
        });
        return {
          writable: page.writable,
          items: await Promise.all(page.items.map((hit) => providerHit(page.base.id, hit, page.path, []))),
          next: page.next ? `s:${page.next}` : null,
        };
      } catch (error) {
        // A refusal after the first page means the tree changed: the consumer restarts the search.
        if (!treeRefused(error)) throw error;
        if (after) throw new FilesError("cursor_invalid", 409, { cause: error });
      }
    }
    const page = await filesService.folder(capabilityCall(c), {
      id: parent,
      q: input.query,
      after: way === "f:" ? after : undefined,
      pageSize: Math.ceil(input.limit / 2),
    });
    return {
      writable: page.writable,
      items: await Promise.all(page.items.map((entry) => providerEntry(page.base.id, entry))),
      next: page.next ? `f:${page.next}` : null,
      incomplete: true,
    };
  }
  const cursor = /^t(\d{1,6})(?::(.+))?$/s.exec(input.cursor ?? "t0");
  const index = cursor ? Number(cursor[1]) : -1;
  const bases = await rootBases(c);
  if (index < 0 || index >= Math.max(1, bases.length)) throw new FilesError("cursor_invalid", 409);
  const current = bases[index];
  if (!current) return { writable: false, items: [], next: null };
  const following = index + 1 < bases.length ? `t${index + 1}` : null;
  try {
    const page = await filesService.search(capabilityCall(c), {
      baseId: current.base.id,
      q,
      after: cursor?.[2],
      pageSize: input.limit,
      signal: c.signal,
    });
    return {
      writable: false,
      items: await Promise.all(page.items.map((hit) => providerHit(current.base.id, hit, "", [current.name]))),
      next: page.next ? `t${index}:${page.next}` : following,
    };
  } catch (error) {
    if (!treeRefused(error)) throw error;
    // The base's hits on earlier pages stay; the rest of it is left out, and the search continues with the next base.
    return { writable: false, items: [], next: following, incomplete: true };
  }
};

const SavedFile = z
  .object({
    file: z
      .object({ id: z.string().min(1).max(512), name: z.string().min(1).max(255), size: z.number().int().min(0) })
      .strict()
      .optional(),
  })
  .strict();
const savedFile = async (baseId: string, entry: FileEntry): Promise<CapabilityResult<z.infer<typeof SavedFile>>> => {
  const id = await entryRef(baseId, entry);
  return {
    data: { file: { id, name: entry.name, size: entry.size } },
    refs: [{ type: "filesv2.entry", id, title: entry.name }],
    links: openLink(filesUrl(baseId, entry.path.split("/").slice(0, -1).join("/")), id),
  };
};

const uploadRef = z.object({ baseId: Base, id: z.uuid() }).strict();
const joinName = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
/** The write stream of an upload session; `receipt` shapes the completed result and `errors` the failures of its Action. */
const uploadStream = <T>(receipt: (baseId: string, entry: FileEntry) => Promise<CapabilityResult<T>>, errors = domain) => ({
  direction: "write" as const,
  maxBytes: CONTENT_STREAM_LIMIT,
  write: async (s: CapabilityStream, body: ReadableStream<Uint8Array>, c: CapabilityExecutionContext) =>
    errors(c, async () => {
      const ref = uploadRef.parse(JSON.parse(s.id));
      const saved = await filesService.capabilityUpload(capabilityCall(c), ref, body, c.signal);
      return receipt(ref.baseId, saved.entry);
    }),
  status: async (s: CapabilityStream, c: CapabilityExecutionContext) =>
    errors(c, async () => {
      const ref = uploadRef.parse(JSON.parse(s.id));
      const status = await filesService.capabilityUploadStatus(capabilityCall(c), ref);
      return status.state === "completed" ? { state: "completed" as const, result: await receipt(ref.baseId, status.entry) } : status;
    }),
  abort: async (s: CapabilityStream, c: CapabilityExecutionContext) =>
    domain(c, () => filesService.abortUpload(capabilityCall(c), uploadRef.parse(JSON.parse(s.id)))),
});
const sourceRef = z.object({ id: z.string().max(512), revision: z.string().max(512) }).strict();
const uuidKey = (key: string) => {
  const hex = createHash("sha256").update(key).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
/**
 * One request makes one upload, no matter which sign-in of a person sends it: the browser or a program with all their
 * rights. Such a program had keys of its own before, so an upload it began then is still found under that key.
 */
const uploadKey = async (c: CapabilityExecutionContext, action: string, ...request: unknown[]) => {
  const key = (sender: string) => uuidKey(JSON.stringify([action, sender, ...request, c.idempotencyKey!]));
  const programKey = (id: string) => key(`service_account:${id}`);
  const sender = filesSubject(capabilityCall(c).actor);
  if (sender.type !== "user") return programKey(sender.serviceAccountId);
  const own = await serviceAccounts.ownActors({ kind: "user", id: sender.userId });
  const former = [
    ...(sender.delegatedByServiceAccountId ? [programKey(sender.delegatedByServiceAccountId)] : []),
    key(sender.userId),
    ...own.flatMap((actor) => (actor.kind === "service_account" ? [programKey(actor.id)] : [])),
  ];
  return (await uploads.firstKnown(former, sender.userId)) ?? key(sender.userId);
};
const Upload = Location.extend({
  path: Path.min(1),
  size: z.number().int().min(0).max(CONTENT_STREAM_LIMIT).describe("Exact byte count of the new content."),
  mediaType: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\x20-\x7e]+$/)
    .default("application/octet-stream")
    .describe("Media type of the binary payload."),
  onConflict: z.enum(["error", "overwrite"]).default("error").describe("Create only, or explicitly replace an existing file."),
  expectedRevision: z.string().max(512).optional().describe("Current revision from entry metadata; required when replacing."),
})
  .strict()
  .refine((value) => value.onConflict !== "overwrite" || Boolean(value.expectedRevision), "Replacing requires expectedRevision");

export const fileQueries = {
  "bases.list": {
    title: "List storage bases",
    description:
      "List accessible homes and group storage. Use each returned root ref as the target for browsing and changes; unavailable bases include their state.",
    input: z.object({ after: Base.optional() }).strict(),
    data: z.object({
      items: z.array(
        z.object({
          id: Base,
          ref: Ref,
          name: z.string(),
          area: z.enum(["cloud", "freeipa"]),
          kind: z.enum(["users", "groups"]),
          status: z.string(),
        }),
      ),
      next: z.string().nullable(),
    }),
    openWorld: false,
    run: async (input: { after?: string }, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const available = (await filesService.bases(capabilityCall(c))).items
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .filter((i) => !input.after || i.id > input.after);
        const items = available.slice(0, 100);
        const next = available.length > items.length ? items.at(-1)!.id : null;
        return ok({
          page: capabilityPage(next),
          data: {
            items: await Promise.all(
              items.map(async (base) => ({ ...base, ref: { type: "filesv2.entry" as const, id: await entryRef(base.id, { path: "" }) } })),
            ),
            next,
          },
        });
      }),
  },
  "entry.list": {
    title: "List folder entries",
    description:
      "Read one page of immediate children at a path relative to the storage-root entry target from bases.list. Continue with next until null, including empty filtered pages.",
    target: "entry",
    input: Browse,
    data: z.object({ baseId: Base, path: Path, items: z.array(Item), next: z.string().nullable() }),
    openWorld: false,
    run: async (input: z.infer<typeof Browse>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const located = await rootInput(input, c);
        const page = await filesService.list(capabilityCall(c), located);
        return ok({
          page: capabilityPage(page.next),
          data: {
            baseId: located.baseId,
            path: page.path,
            items: await Promise.all(page.items.map((e) => item(located.baseId, e))),
            next: page.next,
          },
        });
      }),
  },
  "entry.search-in-base": {
    title: "Search within storage",
    description:
      "Find files and folders below a path in the storage-root entry target from bases.list by name, with typos and folder names by default and the best matches first; filter by extension, size and modification time. Continue with next until null; on cursor_invalid restart without after. search_limited means narrow the folder, query or filters. Does not search file contents.",
    target: "entry",
    input: SearchInput,
    data: z.object({
      baseId: Base,
      path: Path,
      items: z.array(Item),
      next: z.string().nullable(),
      total: z.number().int().nullable().describe("All hits of this search, or null when unknown."),
      truncated: z.boolean().describe("Relevance kept only the best hits; the pages end before total. Narrow the search for the rest."),
    }),
    openWorld: false,
    run: async (input: z.infer<typeof SearchInput>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const located = await rootInput(input, c);
        const page = await filesService.search(capabilityCall(c), { ...located, scope: "tree", signal: c.signal });
        return ok({
          page: capabilityPage(page.next),
          data: {
            baseId: located.baseId,
            path: page.path,
            items: await Promise.all(page.items.map(({ highlight: _highlight, ...e }) => item(located.baseId, e))),
            next: page.next,
            total: page.total,
            truncated: page.truncated,
          },
        });
      }),
  },
  "trash.list": {
    title: "List trash",
    description:
      "List one page of recoverable entries in the storage-root entry target from bases.list; next is the cursor for the following page.",
    target: "entry",
    input: z.object({ after: z.string().max(16384).optional().describe("Cursor returned by the previous page.") }).strict(),
    data: z.object({
      base: z.object({ id: Base, name: z.string() }),
      entries: z.array(
        z.object({
          id: z.string(),
          original: z.string().nullable(),
          name: z.string(),
          directory: z.boolean(),
          deletedAt: z.string().nullable(),
          state: z.string().optional(),
          error: z.string().optional(),
        }),
      ),
      next: z.string().nullable(),
    }),
    openWorld: false,
    run: async (input: { after?: string }, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const data = await filesService.trash(capabilityCall(c), { ...input, baseId: await rootBase(c, c.target) });
        return ok({ data, page: capabilityPage(data.next) });
      }),
  },
  "content.read": {
    title: "Read file content",
    description: "Open one file as an authenticated binary stream. Use its filesv2.entry ID from search or listing. No text truncation.",
    input: z.object({ id: z.string().min(1).max(512).describe("Entry ID from listing or search.") }).strict(),
    data: Result,
    openWorld: false,
    stream: {
      direction: "read" as const,
      maxBytes: CONTENT_STREAM_LIMIT,
      read: async (s: CapabilityStream, c: CapabilityExecutionContext) =>
        domain(c, async () => {
          const source = sourceRef.parse(JSON.parse(s.id));
          return filesService.capabilityDownload(capabilityCall(c), source, c.signal);
        }),
    },
    run: async (input: { id: string }, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const file = await filesService.entryById(capabilityCall(c), input.id);
        if (file.entry.directory) return fail(err.badInput(filesCapabilityMessages(c.locale).chooseFile));
        if (file.entry.size > CONTENT_STREAM_LIMIT) return fail(err.badInput(filesCapabilityMessages(c.locale).tooLarge));
        return ok({
          ...(await result(file.base.id, file.entry)),
          stream: {
            id: JSON.stringify({ id: input.id, revision: markdownRevision(file.entry) }),
            direction: "read" as const,
            name: file.entry.name,
            mediaType: mediaTypeOf(file.entry.name),
            size: file.entry.size,
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
        });
      }),
  },
  "content.download": {
    title: "Get file download link",
    description:
      "Request a direct single-file download lease only when the user downloads a filesv2.entry from listing or search. Rechecks current access. Returns a bearer URL valid for 60 seconds; never store it in a list or shared data. Use content.read for processing bytes in code.",
    input: z
      .object({ id: z.string().min(1).max(512).describe("Exact ID from a filesv2.entry ref returned by listing or search.") })
      .strict(),
    data: z.object({
      url: z.string().describe("Private bearer URL from the download service. Use unchanged without Cloud credentials."),
      method: z.literal("GET"),
      expires: z.string().describe("Lease expiry timestamp returned by storage. Request a fresh lease after expiry."),
    }),
    openWorld: false,
    run: async (input: { id: string }, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const file = await filesService.entryById(capabilityCall(c), input.id);
        const id = await entryRef(file.base.id, file.entry);
        return ok({
          data: await filesService.downloadById(capabilityCall(c), input.id),
          refs: [{ type: "filesv2.entry", id, title: file.entry.name }],
          links: openLink(`/app/filesv2/ref/${encodeURIComponent(id)}`, id),
        });
      }),
  },
  "provider.list": {
    title: "Browse files for a file chooser",
    description:
      "Read one page of a folder for choosing or saving files: without parent, the accessible storage bases; inside, readable folders first, then files. With query and scope tree, find names in the folder and every folder below it, each hit with its location. Continue with next until null, including empty filtered pages. Open files with content.read.",
    input: FileProviderTreeListInputSchema,
    data: FileProviderListDataSchema,
    openWorld: false,
    run: async (input: ProviderListInput, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const query = input.query?.trim();
        if (input.scope === "tree" && query) {
          const data = await providerTreeSearch(c, { ...input, query });
          return ok({ data, page: capabilityPage(data.next) });
        }
        if (input.parent === undefined) {
          const data = await providerRoot(c, input);
          return ok({ data, page: capabilityPage(data.next) });
        }
        // A Filegate read may join folders and files on one page; half the limit keeps that page within it.
        const page = await filesService.folder(capabilityCall(c), {
          id: input.parent,
          q: input.query,
          after: input.cursor,
          pageSize: Math.ceil(input.limit / 2),
        });
        return ok({
          page: capabilityPage(page.next),
          data: {
            writable: page.writable,
            items: await Promise.all(page.items.map((entry) => providerEntry(page.base.id, entry))),
            next: page.next,
          },
        });
      }),
  },
};

const successfulEntry = <T>(c: { locale: string }, value: { results: ({ ok: true; entry: T } | { ok: false; error: string })[] }) => {
  const first = value.results[0];
  if (!first?.ok) throw { code: "CONFLICT", message: errorMessage(first?.error ?? "operation_unresolved", c.locale), status: 409 };
  return first.entry;
};
type Review = { message: string; details: { label: string; value: string }[]; approvalScope?: string };
/**
 * A chat may remember approving changes inside one storage base, whose audience the card names. Where the result would
 * land under an active public download share, it would be published, and sharing asks every time.
 */
const baseApprovalScope = async (c: CapabilityExecutionContext, baseId: string, path: string) =>
  (await filesService.publiclyShared(capabilityCall(c), baseId, path)) ? {} : { approvalScope: `base:${baseId}` };
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const nameOf = (path: string) => path.split("/").at(-1) ?? path;
/** A review message holds at most 1,000 characters; names come from model input of up to 4,096. */
const REVIEW_NAME_CHARS = 200;
/**
 * Review copy in the caller's locale: storage bases by the name Files shows, paths as people read them. Base names
 * come from the actor's identities, so a review never inspects or provisions storage.
 */
const reviewText = async (c: CapabilityExecutionContext) => {
  const t = filesCapabilityMessages(c.locale);
  const browser = browserMessages.resolve([c.locale]).t;
  const bases = await filesService.baseNames(capabilityCall(c));
  const base = (id: string) => {
    const found = bases.find((candidate) => candidate.id === id);
    return found ? baseLabel(found, browser, c.locale) : id;
  };
  return {
    t,
    name: (path: string) => text.truncate(path.split("/").at(-1) || path, REVIEW_NAME_CHARS, "middle"),
    path: (path: string) => path || t.topLevel,
    size: (bytes: number) => text.pprintBytes(bytes, { locale: c.locale }),
    base,
  };
};
function action<S extends z.ZodObject>(
  title: string,
  input: S,
  review: (
    input: z.output<S> & { baseId: string },
    copy: Awaited<ReturnType<typeof reviewText>>,
    c: CapabilityExecutionContext,
  ) => Review | Promise<Review>,
  run: (input: z.output<S> & { baseId: string }, c: CapabilityExecutionContext) => Promise<CapabilityResult<z.infer<typeof Result>>>,
  approval?: "rememberable",
): CapabilityActionDefinition<S, typeof Result> {
  return {
    title,
    description:
      title + " in the storage-root entry target from bases.list, using current permissions. Existing targets are not overwritten.",
    target: "entry",
    input,
    data: Result,
    openWorld: false,
    destructive: false,
    idempotency: "required",
    ...(approval ? { approval } : {}),
    review: async (value, c) => domain(c, async () => ok(await review(await rootInput(value, c), await reviewText(c), c))),
    run: async (value, c) => domain(c, async () => ok(await run(await rootInput(value, c), c))),
  };
}
const FileSave = z
  .strictObject({
    path: Path.min(1),
    file: CapabilityFileMetadataSchema.describe("FileRef to save; the source provides its exact media type and byte count."),
    onConflict: Upload.shape.onConflict,
    expectedRevision: Upload.shape.expectedRevision,
  })
  .refine((value) => value.onConflict !== "overwrite" || Boolean(value.expectedRevision), "Replacing requires expectedRevision");

export const fileActions = {
  "file.save.v1": {
    title: "Save a file into Files",
    description:
      "Save a FileRef at a path in the storage-root entry target from bases.list. A taken name fails by default, like an upload; replacing needs an explicit overwrite and the current revision. Never changes the source.",
    target: "entry",
    input: FileSave,
    data: Result,
    openWorld: false,
    destructive: false,
    idempotency: "required" as const,
    approval: "rememberable" as const,
    review: async (input: z.output<typeof FileSave>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const located = await rootInput(input, c);
        await filesService.uploadTarget(capabilityCall(c), located);
        const r = await reviewText(c);
        const name = r.name(input.path);
        return ok({
          message: input.onConflict === "overwrite" ? r.t.replaceFile({ name }) : r.t.saveFile({ name }),
          details: [
            { label: r.t.storage, value: r.base(located.baseId) },
            { label: r.t.path, value: r.path(input.path) },
            { label: r.t.size, value: r.size(input.file.size) },
          ],
          ...(input.onConflict === "overwrite" ? {} : await baseApprovalScope(c, located.baseId, input.path)),
        });
      }),
    run: async (input: z.output<typeof FileSave>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        if (input.file.size > CONTENT_STREAM_LIMIT) return fail(err.badInput(filesCapabilityMessages(c.locale).tooLarge));
        if (input.onConflict === "overwrite" && !input.expectedRevision)
          return fail(err.badInput(filesCapabilityMessages(c.locale).replaceNeedsRevision));
        const located = await rootInput(input, c);
        const session = await filesService.upload(capabilityCall(c), {
          baseId: located.baseId,
          path: input.path,
          size: input.file.size,
          onConflict: input.onConflict,
          expectedRevision: input.expectedRevision,
          idempotencyKey: await uploadKey(c, "filesv2.file.save.v1", c.target),
        });
        return ok({
          data: { baseId: located.baseId, uploadId: session.id },
          stream: {
            id: JSON.stringify({ baseId: located.baseId, id: session.id }),
            direction: "write" as const,
            name: nameOf(input.path),
            mediaType: input.file.mediaType,
            size: input.file.size,
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
        });
      }),
    stream: uploadStream(result),
  },
  "content.create": {
    title: "Write file content",
    description:
      "Prepare one binary upload at an exact path relative to the storage-root entry target from bases.list. Default: create only. Replacing requires an expectedRevision obtained from current metadata.",
    target: "entry",
    input: Upload,
    data: Result,
    openWorld: false,
    destructive: false,
    idempotency: "required" as const,
    approval: "rememberable" as const,
    review: async (input: z.infer<typeof Upload>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const located = await rootInput(input, c);
        await filesService.uploadTarget(capabilityCall(c), located);
        const r = await reviewText(c);
        const name = r.name(input.path);
        return ok({
          message: input.onConflict === "overwrite" ? r.t.replaceFile({ name }) : r.t.createFile({ name }),
          details: [
            { label: r.t.storage, value: r.base(located.baseId) },
            { label: r.t.path, value: r.path(input.path) },
            { label: r.t.size, value: r.size(input.size) },
          ],
          // Replacing content asks every time; creating a new file can be remembered for its base.
          ...(input.onConflict === "overwrite" ? {} : await baseApprovalScope(c, located.baseId, input.path)),
        });
      }),
    run: async (input: z.infer<typeof Upload>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const located = await rootInput(input, c);
        if (input.onConflict === "overwrite" && !input.expectedRevision)
          return fail(err.badInput(filesCapabilityMessages(c.locale).replaceNeedsRevision));
        const session = await filesService.upload(capabilityCall(c), {
          ...located,
          idempotencyKey: await uploadKey(c, "filesv2.content.create", c.target),
        });
        return ok({
          data: { baseId: located.baseId, uploadId: session.id },
          stream: {
            id: JSON.stringify({ baseId: located.baseId, id: session.id }),
            direction: "write" as const,
            name: input.path.split("/").at(-1)!,
            mediaType: input.mediaType,
            size: input.size,
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
        });
      }),
    stream: uploadStream(result),
  },
  "provider.save": {
    // The shared file-provider contract is targetless; explicit root-bound uploads use content.create.
    code: false as const,
    title: "Save a new file",
    description:
      "Create one new file in a writable folder from provider.list, then send its bytes through the write stream. Never replaces: an existing name fails with code FILE_NAME_CONFLICT; choose another name.",
    input: FileProviderSaveInputSchema,
    data: SavedFile,
    openWorld: false,
    destructive: false,
    idempotency: "required" as const,
    approval: "rememberable" as const,
    review: async (input: z.output<typeof FileProviderSaveInputSchema>, c: CapabilityExecutionContext) =>
      domain(c, async () => {
        const folder = await filesService.folderLocation(capabilityCall(c), input.parent);
        const r = await reviewText(c);
        return ok({
          message: r.t.saveFile({ name: input.name }),
          details: [
            { label: r.t.storage, value: r.base(folder.baseId) },
            { label: r.t.path, value: r.path(joinName(folder.path, input.name)) },
            { label: r.t.size, value: r.size(input.size) },
          ],
          ...(await baseApprovalScope(c, folder.baseId, joinName(folder.path, input.name))),
        });
      }),
    run: async (input: z.output<typeof FileProviderSaveInputSchema>, c: CapabilityExecutionContext) =>
      saveDomain(c, async () => {
        if (input.size > CONTENT_STREAM_LIMIT) return fail(err.badInput(filesCapabilityMessages(c.locale).tooLarge));
        const folder = await filesService.folderLocation(capabilityCall(c), input.parent);
        const session = await filesService.upload(capabilityCall(c), {
          baseId: folder.baseId,
          path: joinName(folder.path, input.name),
          size: input.size,
          onConflict: "error",
          idempotencyKey: await uploadKey(c, "filesv2.provider.save"),
        });
        return ok({
          data: {},
          stream: {
            id: JSON.stringify({ baseId: folder.baseId, id: session.id }),
            direction: "write" as const,
            name: input.name,
            mediaType: input.mediaType,
            size: input.size,
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
        });
      }),
    stream: uploadStream(savedFile, saveDomain),
  },
  "entry.trash": action(
    "Move entry to trash",
    Target,
    (input, r) => ({
      message: r.t.trashEntry({ name: r.name(input.path) }),
      details: [
        { label: r.t.storage, value: r.base(input.baseId) },
        { label: r.t.path, value: r.path(input.path) },
      ],
    }),
    async (input, c) => {
      successfulEntry(c, await filesService.remove(capabilityCall(c), { baseId: input.baseId, paths: [input.path] }));
      return { data: { baseId: input.baseId }, summary: filesCapabilityMessages(c.locale).movedToTrash };
    },
  ),
  "trash.restore": action(
    "Restore entry from trash",
    z.object({ id: z.string().max(5500).describe("ID returned by trash.list."), path: Path.optional() }).strict(),
    async (input, r, c) => {
      const entry = await filesService.trashEntry(capabilityCall(c), input);
      const destination = input.path ?? entry.original;
      // Without a known origin the restore itself would fail; say so before anyone approves it.
      if (destination === null) throw new FilesError("restore_destination_required", 400);
      return {
        message: r.t.restoreEntry({ name: r.name(entry.name) }),
        details: [
          { label: r.t.storage, value: r.base(input.baseId) },
          { label: r.t.restoreTo, value: r.path(destination) },
        ],
        ...(await baseApprovalScope(c, input.baseId, destination)),
      };
    },
    async (input, c) => {
      const saved = await filesService.restoreTrash(capabilityCall(c), input);
      return result(input.baseId, saved.entry);
    },
    "rememberable",
  ),
  "folder.create": action(
    "Create folder",
    Target,
    async (input, r, c) => ({
      message: r.t.createFolder({ name: r.name(input.path) }),
      details: [
        { label: r.t.storage, value: r.base(input.baseId) },
        { label: r.t.path, value: r.path(input.path) },
      ],
      ...(await baseApprovalScope(c, input.baseId, input.path)),
    }),
    async (input, c) => {
      const saved = await filesService.mkdir(capabilityCall(c), input);
      return result(input.baseId, saved.entry);
    },
    "rememberable",
  ),
  "entry.rename": action(
    "Rename entry",
    Target.extend({ name: z.string().min(1).max(255).describe("New name without directory separators.") }).strict(),
    async (input, r, c) => ({
      message: r.t.renameEntry({ name: r.name(input.path), newName: r.name(input.name) }),
      details: [
        { label: r.t.storage, value: r.base(input.baseId) },
        { label: r.t.path, value: r.path(input.path) },
        { label: r.t.newName, value: input.name },
      ],
      ...(await baseApprovalScope(c, input.baseId, joinName(parentOf(input.path), input.name))),
    }),
    async (input, c) => {
      const saved = await filesService.rename(capabilityCall(c), input);
      return result(input.baseId, saved.entry);
    },
    "rememberable",
  ),
  "entry.move": action(
    "Move entry",
    Target.extend({ folder: Path }).strict(),
    async (input, r, c) => ({
      message: r.t.moveEntry({ name: r.name(input.path) }),
      details: [
        { label: r.t.storage, value: r.base(input.baseId) },
        { label: r.t.path, value: r.path(input.path) },
        { label: r.t.targetFolder, value: r.path(input.folder) },
      ],
      ...(await baseApprovalScope(c, input.baseId, joinName(input.folder, nameOf(input.path)))),
    }),
    async (input, c) =>
      result(
        input.baseId,
        successfulEntry(c, await filesService.move(capabilityCall(c), { baseId: input.baseId, paths: [input.path], folder: input.folder })),
      ),
    "rememberable",
  ),
  "entry.copy": {
    ...action(
      "Copy entry",
      Target.extend({ folder: Path }).strict(),
      async (input, r, c) => {
        const targetBaseId = await rootBase(c, c.refs?.targetRootId);
        return {
          message: r.t.copyEntry({ name: r.name(input.path) }),
          details: [
            { label: r.t.storage, value: r.base(input.baseId) },
            { label: r.t.path, value: r.path(input.path) },
            { label: r.t.targetStorage, value: r.base(targetBaseId) },
            { label: r.t.targetFolder, value: r.path(input.folder) },
          ],
          // A copy into another base shows the file to that base's audience, so it asks every time.
          ...(targetBaseId === input.baseId ? await baseApprovalScope(c, input.baseId, joinName(input.folder, nameOf(input.path))) : {}),
        };
      },
      async (input, c) => {
        const targetBaseId = await rootBase(c, c.refs?.targetRootId);
        return result(
          targetBaseId,
          successfulEntry(
            c,
            await filesService.copy(capabilityCall(c), {
              baseId: input.baseId,
              paths: [input.path],
              targetBaseId,
              folder: input.folder,
            }),
          ),
        );
      },
      "rememberable",
    ),
    refs: { targetRootId: "entry" },
  },
};
