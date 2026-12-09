import { z } from "zod";
import type { CapabilityManifest } from "./capabilities";
import { type CapabilityContract, type CapabilityContractIssue, capabilityContractIssues } from "./capability-compatibility";
import { CloudResourceRefSchema } from "./resource-reference";

/**
 * Provider-neutral file-provider contract.
 *
 * An application offers files to other applications by declaring
 * `fileProvider: { list, read, save? }` in `defineCapabilities`. Each entry
 * names one of its own Queries or Actions; the schemas below are the minimum
 * both sides share. Identifiers and cursors are opaque provider strings, and
 * the provider authorizes every call with the caller's own access.
 */

// Bounds follow the shared provider page: 100 entries, 3 tags of 40 characters.
const ProviderIdSchema = z.string().min(1).max(2048);
const CursorSchema = z.string().min(1).max(16384);
const TimestampSchema = z.string().datetime({ offset: true });

/** One display chip. Tags describe an entry; they are not a filter or a permission. */
export const FileProviderTagSchema = z
  .object({
    label: z.string().min(1).max(40),
    tone: z.enum(["neutral", "info", "success", "warning", "danger"]).optional(),
  })
  .strict();

export const FileProviderListInputSchema = z
  .object({
    parent: ProviderIdSchema.optional().describe("Folder ID returned by this provider; omit for the provider root."),
    query: z.string().max(200).optional().describe("Optional name filter inside the folder."),
    cursor: CursorSchema.optional().describe("Opaque cursor returned by the previous page; keep parent, query, and limit unchanged."),
    limit: z.number().int().min(1).max(100).default(50).describe("Maximum number of entries to return."),
  })
  .strict();

/** Caller hints are bounded independently of provider pagination. */
export const FILE_PROVIDER_CONTEXT_MAX_REFS = 20;
export const FileProviderContextSchema = z
  .object({
    refs: z
      .array(CloudResourceRefSchema)
      .max(FILE_PROVIDER_CONTEXT_MAX_REFS)
      .describe(
        "Hints about what the caller works on, for example the contacts a mail goes to; never a permission. Empty means nothing resolved.",
      ),
  })
  .strict()
  .describe("Caller resource hints, never a permission or proof of access.");
export const FileProviderContextListInputSchema = FileProviderListInputSchema.extend({
  context: FileProviderContextSchema.optional().describe(
    "Optional caller context; keep it unchanged with cursor like parent, query and limit.",
  ),
}).strict();
export type FileProviderContext = z.output<typeof FileProviderContextSchema>;

/** Where a name filter looks: inside the folder only, or in the folder and every folder below it. */
export const FileProviderSearchScopeSchema = z.enum(["folder", "tree"]);
export const FileProviderTreeListInputSchema = FileProviderListInputSchema.extend({
  scope: FileProviderSearchScopeSchema.optional().describe(
    'With query: "tree" also finds entries in every folder below parent, each with its location; "folder", the default, filters only inside parent. Keep it unchanged with cursor.',
  ),
}).strict();
export type FileProviderSearchScope = z.output<typeof FileProviderSearchScopeSchema>;

const entryFacts = {
  id: ProviderIdSchema,
  name: z.string().min(1).max(255),
  updatedAt: TimestampSchema.optional(),
  icon: z.string().min(1).max(120).optional(),
  tags: z.array(FileProviderTagSchema).max(3).optional(),
  /** Where a tree-search hit lies below the searched folder, as people read it, for example `Team / Reports`. */
  location: z.string().min(1).max(1024).optional(),
};

export const FileProviderEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), ...entryFacts }).loose(),
  z
    .object({
      kind: z.literal("file"),
      ...entryFacts,
      size: z.number().int().min(0),
      mediaType: z.string().min(1).max(255).optional(),
    })
    .loose(),
]);

/** One folder page. Folders may be virtual; pages may be short or empty and still continue while `next` is set. */
export const FileProviderListDataSchema = z
  .object({
    writable: z.boolean(),
    items: z.array(FileProviderEntrySchema).max(100),
    next: CursorSchema.nullable(),
    /**
     * A tree search left out folders it could not search, such as unreadable ones; its entries are still correct, and
     * it may have filtered only inside `parent` instead. Consumers keep the note once any page of a search sets it.
     */
    incomplete: z.boolean().optional(),
  })
  .loose();

export const FileProviderReadInputSchema = z
  .object({ id: ProviderIdSchema.describe("File ID returned by this provider's list.") })
  .strict();
export const FileProviderReadDataSchema = z.object({}).loose();

/** A single file name: no path separators, control characters, `.` or `..`. */
const FileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?!\.{1,2}$)[^/\\\u0000-\u001f\u007f]+$/);

export const FileProviderSaveInputSchema = z
  .object({
    parent: ProviderIdSchema.describe("Writable folder ID returned by this provider's list."),
    name: FileNameSchema.describe("Name of the new file."),
    mediaType: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[\x20-\x7e]+$/)
      .describe("Media type of the content."),
    size: z.number().int().min(0).describe("Exact byte count of the content."),
  })
  .strict();

/** `file` is present once the write stream completed; the call that opens the stream has no file yet. */
export const FileProviderSaveDataSchema = z
  .object({
    file: z
      .object({ id: ProviderIdSchema, name: z.string().min(1).max(255), size: z.number().int().min(0) })
      .loose()
      .optional(),
  })
  .loose();

/**
 * The error code `save` answers, with status `409`, when the name already
 * exists in the folder. Consumers ask for another name only on this code;
 * every other failure keeps its own code, even with status `409`.
 */
export const FILE_PROVIDER_NAME_CONFLICT = "FILE_NAME_CONFLICT";

/**
 * The three file-provider functions. `read` streams the file's bytes, `save`
 * is an idempotent Action with a write stream that only creates files: an
 * existing name fails with `FILE_PROVIDER_NAME_CONFLICT`.
 */
export const fileProvider = {
  list: { kind: "query", input: FileProviderListInputSchema, data: FileProviderListDataSchema },
  read: { kind: "query", input: FileProviderReadInputSchema, data: FileProviderReadDataSchema, stream: "read" },
  save: {
    kind: "action",
    idempotency: "required",
    input: FileProviderSaveInputSchema,
    data: FileProviderSaveDataSchema,
    stream: "write",
  },
} as const satisfies Record<string, CapabilityContract>;

/** Optional context-aware list contract; the base provider contract stays unchanged. */
export const fileProviderContextList = { ...fileProvider.list, input: FileProviderContextListInputSchema } satisfies CapabilityContract;

/** Optional list contract for searching below a folder; the base provider contract stays unchanged. */
export const fileProviderTreeList = { ...fileProvider.list, input: FileProviderTreeListInputSchema } satisfies CapabilityContract;

/** Only explicitly named, compatible context inputs opt in; open input objects do not. */
export const fileProviderAcceptsContext = (manifest: CapabilityManifest): boolean =>
  listInputOptsIn(manifest, "context", fileProviderContextList);

/** Only an explicitly named, compatible `scope` opts in to searching below a folder; open input objects do not. */
export const fileProviderSearchesTree = (manifest: CapabilityManifest): boolean => listInputOptsIn(manifest, "scope", fileProviderTreeList);

const listInputOptsIn = (manifest: CapabilityManifest, property: string, contract: CapabilityContract): boolean => {
  if (!manifest.fileProvider) return false;
  const operation = manifest.queries.find((query) => query.localId === manifest.fileProvider?.list);
  if (!operation) return false;
  const root = operation.inputSchema;
  let schema: unknown = root;
  const visited = new Set<unknown>();
  const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
  while (object(schema) && typeof schema.$ref === "string") {
    if (visited.has(schema)) return false;
    visited.add(schema);
    if (!schema.$ref.startsWith("#/$defs/")) return false;
    const defs = root.$defs;
    schema = object(defs) ? defs[schema.$ref.slice(8)] : undefined;
  }
  return (
    object(schema) &&
    object(schema.properties) &&
    Object.hasOwn(schema.properties, property) &&
    capabilityContractIssues(contract, { kind: "query", operation }).length === 0
  );
};

export type FileProviderFunction = keyof typeof fileProvider;
export const FILE_PROVIDER_FUNCTIONS = ["list", "read", "save"] as const satisfies readonly FileProviderFunction[];

export type FileProviderTag = z.output<typeof FileProviderTagSchema>;
export type FileProviderEntry = z.output<typeof FileProviderEntrySchema>;
export type FileProviderListData = z.output<typeof FileProviderListDataSchema>;
export type FileProviderSaveData = z.output<typeof FileProviderSaveDataSchema>;

export type FileProviderIssue = CapabilityContractIssue & { function: FileProviderFunction; localId: string };

/**
 * Explains why a manifest's `fileProvider` declaration cannot serve the
 * contract. Apps run it at start and fail; Core runs it when it reads a live
 * manifest and ignores an invalid declaration. An empty list means valid or
 * not declared.
 */
export const fileProviderIssues = (manifest: CapabilityManifest): FileProviderIssue[] => {
  const declaration = manifest.fileProvider;
  if (!declaration) return [];
  return FILE_PROVIDER_FUNCTIONS.flatMap((name) => {
    const localId = declaration[name];
    if (localId === undefined) return [];
    const contract = fileProvider[name];
    const query = manifest.queries.find((operation) => operation.localId === localId);
    const action = manifest.actions.find((operation) => operation.localId === localId);
    const issues = query
      ? capabilityContractIssues(contract, { kind: "query", operation: query })
      : action
        ? capabilityContractIssues(contract, { kind: "action", operation: action })
        : [{ code: "kind" as const, path: "$", message: `No Query or Action named ${localId}` }];
    return issues.map((issue) => ({ ...issue, function: name, localId }));
  });
};
