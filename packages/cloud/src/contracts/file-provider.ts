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

/** The files the person used last, from every folder; sent without `parent` and `query`. */
export const FileProviderRecentListInputSchema = FileProviderListInputSchema.extend({
  recent: z
    .literal(true)
    .optional()
    .describe("List the files the person used last instead of a folder, newest first. Keep it unchanged with cursor."),
}).strict();

const entryFacts = {
  id: ProviderIdSchema,
  name: z.string().min(1).max(255),
  updatedAt: TimestampSchema.optional(),
  icon: z.string().min(1).max(120).optional(),
  tags: z.array(FileProviderTagSchema).max(3).optional(),
  /** Where a tree-search hit lies below the searched folder, as people read it, for example `Team / Reports`. */
  location: z.string().min(1).max(1024).optional(),
};

const folderEntry = z.object({ kind: z.literal("folder"), ...entryFacts }).loose();
const fileEntry = z
  .object({
    kind: z.literal("file"),
    ...entryFacts,
    size: z.number().int().min(0),
    mediaType: z.string().min(1).max(255).optional(),
  })
  .loose();
export const FileProviderEntrySchema = z.discriminatedUnion("kind", [folderEntry, fileEntry]);

/**
 * What an entry may also carry for a view with pictures. They stay out of `FileProviderEntrySchema`, because providers
 * published before them must stay valid: requiring a shape there would refuse every open entry that does not name them.
 */
export const FileProviderEntryPreviewSchema = z.object({
  /** A small picture: a path below the provider's own `/api/<id>/`, `/app/<id>/` or `/public/<id>/`. */
  thumbnailHref: z.string().min(1).max(2048).optional(),
  /** One short line of plain text in the person's language, such as a sender. */
  detail: z.string().min(1).max(255).optional(),
});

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

/** The page of a provider whose entries name a picture or a short line. */
export const FileProviderPreviewListDataSchema = FileProviderListDataSchema.extend({
  items: z
    .array(
      z.discriminatedUnion("kind", [
        folderEntry.extend(FileProviderEntryPreviewSchema.shape),
        fileEntry.extend(FileProviderEntryPreviewSchema.shape),
      ]),
    )
    .max(100),
});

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

/** Optional list contract for the files a person used last; the base provider contract stays unchanged. */
export const fileProviderRecentList = { ...fileProvider.list, input: FileProviderRecentListInputSchema } satisfies CapabilityContract;

/** Only explicitly named, compatible context inputs opt in; open input objects do not. */
export const fileProviderAcceptsContext = (manifest: CapabilityManifest): boolean =>
  listInputOptsIn(manifest, "context", fileProviderContextList);

/** Only an explicitly named, compatible `scope` opts in to searching below a folder; open input objects do not. */
export const fileProviderSearchesTree = (manifest: CapabilityManifest): boolean => listInputOptsIn(manifest, "scope", fileProviderTreeList);

/** Only an explicitly named, compatible `recent` opts in to listing the files used last; open input objects do not. */
export const fileProviderListsRecent = (manifest: CapabilityManifest): boolean =>
  listInputOptsIn(manifest, "recent", fileProviderRecentList);

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

/** A published schema behind its local `$ref`s; `undefined` for a reference that leads nowhere or back to itself. */
const resolved = (root: Json, value: unknown): Json | undefined => {
  let schema = value;
  const visited = new Set<unknown>();
  while (isObject(schema) && typeof schema.$ref === "string") {
    if (visited.has(schema) || !schema.$ref.startsWith("#/$defs/")) return undefined;
    visited.add(schema);
    schema = isObject(root.$defs) ? root.$defs[schema.$ref.slice(8)] : undefined;
  }
  return isObject(schema) ? schema : undefined;
};

const listOperation = (manifest: CapabilityManifest) =>
  manifest.queries.find((query) => manifest.fileProvider !== undefined && query.localId === manifest.fileProvider.list);

const namesProperty = (root: Json, property: string): boolean => {
  const properties = resolved(root, root)?.properties;
  return isObject(properties) && Object.hasOwn(properties, property);
};

const listInputOptsIn = (manifest: CapabilityManifest, property: string, contract: CapabilityContract): boolean => {
  const operation = listOperation(manifest);
  return (
    operation !== undefined &&
    namesProperty(operation.inputSchema, property) &&
    capabilityContractIssues(contract, { kind: "query", operation }).length === 0
  );
};

export type FileProviderFunction = keyof typeof fileProvider;
export const FILE_PROVIDER_FUNCTIONS = ["list", "read", "save"] as const satisfies readonly FileProviderFunction[];

export type FileProviderTag = z.output<typeof FileProviderTagSchema>;
export type FileProviderEntry = z.output<typeof FileProviderEntrySchema>;
export type FileProviderEntryPreview = z.output<typeof FileProviderEntryPreviewSchema>;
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

/** Every object shape a published schema allows, through its unions and intersections. */
const objectShapes = (root: Json, value: unknown, depth = 0): Json[] => {
  const schema = resolved(root, value);
  if (!schema || depth > 8) return [];
  const parts = [schema.anyOf, schema.oneOf, schema.allOf].flatMap((group) => (Array.isArray(group) ? group : []));
  return [...(isObject(schema.properties) ? [schema.properties] : []), ...parts.flatMap((part) => objectShapes(root, part, depth + 1))];
};

/** The declarations of every entry shape in the pages of `list`. */
const entryShapes = ({ dataSchema: root }: CapabilityManifest["queries"][number]): Json[] =>
  objectShapes(root, root).flatMap((page) => {
    const list = resolved(root, page.items);
    return list ? objectShapes(root, list.items) : [];
  });

const entryPartIssues = (
  operation: CapabilityManifest["queries"][number],
  entry: Json,
  part: FileProviderEntryPart,
): CapabilityContractIssue[] => {
  const properties = { [part]: entry[part] };
  const dataSchema = { $defs: operation.dataSchema.$defs ?? {}, type: "object", properties, additionalProperties: false };
  const contract = { ...fileProvider.list, data: z.object({ [part]: FileProviderEntryPreviewSchema.shape[part] }) };
  return capabilityContractIssues(contract, { kind: "query", operation: { ...operation, dataSchema } }).map((issue) => ({
    ...issue,
    path: issue.path.replace("$", "$.items[]"),
  }));
};

export type FileProviderEntryPart = keyof FileProviderEntryPreview;
const ENTRY_PARTS = FileProviderEntryPreviewSchema.keyof().options;

/**
 * The optional parts of an entry that the provider declares with the shape of the contract. Entries are open, so an
 * application may use the same name for something else. A consumer leaves such a field out when its shape differs. It
 * cannot tell a field with the same shape from the part of the contract, and uses it.
 */
export const fileProviderEntryParts = (manifest: CapabilityManifest): FileProviderEntryPart[] => {
  const operation = listOperation(manifest);
  if (!operation) return [];
  const entries = entryShapes(operation);
  return ENTRY_PARTS.filter((part) => {
    const declared = entries.filter((entry) => Object.hasOwn(entry, part));
    return declared.length > 0 && declared.every((entry) => entryPartIssues(operation, entry, part).length === 0);
  });
};

/**
 * Explains why the optional parts that a provider names, `recent` in the list input and `thumbnailHref` and `detail` in
 * its entries, do not match the contract. Such a provider stays valid: these names were free before the contract had
 * them. Apps log the issues as a warning at start, and consumers leave out the part. A field with the same shape but
 * another meaning is no issue.
 */
export const fileProviderOptionIssues = (manifest: CapabilityManifest): FileProviderIssue[] => {
  const operation = listOperation(manifest);
  if (!operation) return [];
  const issues = namesProperty(operation.inputSchema, "recent")
    ? capabilityContractIssues(fileProviderRecentList, { kind: "query", operation })
    : [];
  for (const entry of entryShapes(operation))
    for (const part of ENTRY_PARTS) if (Object.hasOwn(entry, part)) issues.push(...entryPartIssues(operation, entry, part));
  // Folders and files usually share one declaration; it is reported once.
  const reported = new Map(issues.map((issue) => [`${issue.path} ${issue.message}`, issue]));
  return [...reported.values()].map((issue) => ({ ...issue, function: "list", localId: operation.localId }));
};
