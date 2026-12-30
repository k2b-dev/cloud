import { AccessEntrySchema, ErrorResponseSchema, MessageResponseSchema } from "@k2b/cloud/contracts";
import { z } from "zod";

export { AccessEntrySchema, ErrorResponseSchema };

/** Characters, counted the way the database counts them. */
export const STORAGE_NAME_LIMIT = 120;
/** How long a deleted storage, and My files of a deleted account, can still be brought back. */
export const KEPT_DAYS = 30;

/** UTF-8 bytes, after the name is written in composed characters (Unicode NFC). */
export const ENTRY_NAME_BYTES = 255;
/** The entries directly in a storage are on level 1. */
export const MAX_LEVELS = 100;
/** What one request changes at most, the folder itself included. Renaming and moving within a storage change one row. */
export const MAX_COPIED_ENTRIES = 100_000;
export const MAX_MOVED_ENTRIES = 50_000;
/** The servers of Cloud take no larger request. The operator's setting for the largest object can be lower. */
export const MAX_REQUEST_BYTES = 128 * 1024 ** 2;

const StoragePermissionSchema = z.enum(["read", "write", "admin"]);
/** The icons a storage can have, by their Tabler names. The first one is what a storage has when nobody chose. */
export const STORAGE_ICONS = [
  "folders",
  "hammer",
  "tool",
  "building",
  "briefcase",
  "truck",
  "clipboard-list",
  "archive",
  "book",
  "school",
  "calendar",
  "receipt-2",
  "tag",
  "camera",
  "photo",
  "palette",
  "ruler-2",
  "shield",
  "plant-2",
  "coffee",
] as const;
export const StorageIconSchema = z.enum(STORAGE_ICONS);
export type StorageIcon = z.infer<typeof StorageIconSchema>;
const when = z.iso.datetime();

export const StorageSchema = z.object({
  id: z.uuid(),
  name: z.string().nullable().describe("The name people gave the storage; null for My files, which nobody names."),
  icon: StorageIconSchema.describe("The icon people chose for the storage."),
  personal: z.boolean().describe("Whether this is My files of the person who asks."),
  permission: StoragePermissionSchema.describe("The most the caller may do here: read, write, or admin, which is Manage."),
  createdAt: when,
  deletedAt: when.nullable(),
  removedAt: when.nullable().describe("From when on a deleted storage is removed for good; null while it is not deleted."),
});
export type Storage = z.infer<typeof StorageSchema>;

export const StorageListSchema = z.object({
  items: z.array(StorageSchema),
  nextCursor: z.uuid().nullable().describe("Pass it as cursor to read the next page; null on the last page."),
});
export type StorageList = z.infer<typeof StorageListSchema>;

/** An ID in a request, written as the database writes it, so that no comparison misses it. `canonicalId` does it for paths. */
const requestedId = z.uuid().toLowerCase();
const cursor = requestedId.optional().describe("The nextCursor of the page before.");
const limit = z.coerce.number().int().min(1).max(200).default(50).describe("How many storages one page holds.");

export const StorageListQuerySchema = z.object({
  state: z
    .enum(["active", "deleted"])
    .default("active")
    .describe("active: every storage the caller can read. deleted: the deleted storages the caller manages."),
  cursor,
  limit,
});
export type StorageListQuery = z.infer<typeof StorageListQuerySchema>;
export const PageQuerySchema = z.object({ cursor, limit });
export type PageQuery = z.infer<typeof PageQuerySchema>;

// Every string is accepted here: an ID that is none gets the same answer as a storage that does not exist.
const id = z.string().describe("ID of the storage.");
export const StorageParamSchema = z.object({ id });
export const StorageAccessParamSchema = z.object({ id, accessId: z.string().describe("ID of the entry in the access list.") });

export const StorageNameSchema = z.object({
  name: z.string().describe(`1 to ${STORAGE_NAME_LIMIT} characters after spaces around it are removed. Two storages may share a name.`),
});

export const ChangeStorageSchema = z
  .object({
    name: StorageNameSchema.shape.name.optional(),
    icon: StorageIconSchema.optional(),
    replaces: z
      .object({ name: z.string().optional(), icon: StorageIconSchema.optional() })
      .optional()
      .describe(
        "Changes the name or the icon only while it is still the one given here. A newer one stays; before in the answer shows it.",
      ),
  })
  .refine((change) => change.name !== undefined || change.icon !== undefined, "Give a name, an icon, or both.");
export type ChangeStorage = z.infer<typeof ChangeStorageSchema>;
const StorageLooksSchema = StorageSchema.pick({ name: true, icon: true });
export type StorageLooks = z.infer<typeof StorageLooksSchema>;
export const StorageChangedSchema = MessageResponseSchema.extend({
  before: StorageLooksSchema.describe("The name and the icon right before this request."),
});

/** The version of a file that holds its content. It never changes; new content is a new version. */
export const VersionSchema = z.object({
  id: z.uuid().describe("Pass it as version to replace exactly this content. It is also the ETag of a download."),
  size: z.number().int().min(0).describe("Bytes."),
  /**
   * SHA-256 over the SHA-256 values of the parts of 8 MiB each, calculated by Cloud: cut the content into parts of
   * 8,388,608 bytes (the last one may be shorter), write the 32 bytes of each part's SHA-256 one after the other, and
   * take the SHA-256 of that, also when there is only one part. An empty file has no parts, so its fingerprint is the
   * SHA-256 of nothing. Equal contents have equal fingerprints, no matter how they were sent.
   */
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .describe("SHA-256 over the 32-byte SHA-256 values of the parts of 8 MiB each, in hexadecimal digits. Calculated by Cloud."),
  createdAt: when,
});
export type Version = z.infer<typeof VersionSchema>;

export const EntrySchema = z.object({
  id: z.uuid().describe("Stays the same when the entry is renamed, moved, moved to another storage, or gets new content."),
  type: z.enum(["folder", "file"]),
  name: z.string().nullable().describe("Null for the top folder of a storage."),
  folderId: z.uuid().nullable().describe("The folder the entry is in; null for the top folder of a storage."),
  storageId: z.uuid().describe("The storage the entry is in. Its top folder has the same ID."),
  createdAt: when,
  version: VersionSchema.nullable().describe("The current version of a file; null for a folder."),
});
export type Entry = z.infer<typeof EntrySchema>;
export const EntryListSchema = z.object({
  items: z.array(EntrySchema),
  nextCursor: z.string().nullable().describe("Pass it as cursor to read the next page; null on the last page."),
});
export type EntryList = z.infer<typeof EntryListSchema>;

// PostgreSQL cannot store or compare a zero byte or half a character.
const text = z
  .string()
  .refine((value) => value.isWellFormed() && !value.includes("\0"), "The value contains characters that cannot be stored.");
const entryName = z
  .string()
  .describe(
    `1 to ${ENTRY_NAME_BYTES} bytes in UTF-8, unique in its folder, without a slash or control characters, and neither "." nor "..". Stored with composed characters (Unicode NFC).`,
  );
export const EntryParamSchema = z.object({
  id: z.string().describe("ID of the file or folder. The top folder has the ID of its storage."),
});
export const EntryListQuerySchema = z.object({
  name: entryName.optional().describe("Only the entry with exactly this name."),
  cursor: text.optional().describe("The nextCursor of the page before."),
  limit: z.coerce.number().int().min(1).max(200).default(50).describe("How many entries one page holds."),
});
export type EntryListQuery = z.infer<typeof EntryListQuerySchema>;
export const EntryNameSchema = z.object({ name: entryName });
export const BlankFileSchema = z.object({
  name: entryName.describe("The extension that belongs to the type is added when the name does not end with it."),
  type: z.enum(["document", "spreadsheet", "presentation", "note"]).describe("A .docx, .xlsx, .pptx, or .md file."),
});
export type BlankFile = z.infer<typeof BlankFileSchema>;
export const ReplaceQuerySchema = z.object({ version: requestedId.describe("The ID of the version the account has seen last.") });
export const ChangeEntrySchema = z
  .object({
    name: entryName.optional(),
    folderId: requestedId.optional().describe("The folder to move the entry to, also in another storage."),
  })
  .refine((change) => change.name !== undefined || change.folderId !== undefined, "Give a name, a folder, or both.");
export type ChangeEntry = z.infer<typeof ChangeEntrySchema>;
export const CopyEntrySchema = z.object({
  folderId: requestedId.describe("The folder the copy goes to, also in another storage."),
  name: entryName.optional().describe("The name of the copy; without it, the name of the original."),
});
export type CopyEntry = z.infer<typeof CopyEntrySchema>;
export const MovePreviewQuerySchema = z.object({ folderId: requestedId.describe("The folder the entry would move to.") });
export const MovePreviewSchema = z.object({
  storageId: z.uuid().describe("The storage of the folder."),
  otherStorage: z.boolean().describe("Whether the entry would change its storage, and with it who has access."),
  people: z.number().int().describe("How many people the storage is shared with directly, the caller included."),
  groups: z.number().int().describe("How many groups the storage is shared with. Their members are not counted."),
});
export type MovePreview = z.infer<typeof MovePreviewSchema>;
export const VersionConflictSchema = ErrorResponseSchema.extend({
  current: VersionSchema.optional().describe("The version the file has now."),
});

/** The most entries one read of a folder view brings. */
export const FOLDER_VIEW_LIMIT = 1000;
export const FolderViewQuerySchema = z.object({
  sort: z.enum(["name", "changed", "size"]).default("name").describe("Folders come before files in every order."),
  direction: z.enum(["asc", "desc"]).default("asc"),
  cursor: text.optional().describe("The nextCursor of the page before, read with the same sort and direction."),
  limit: z.coerce.number().int().min(1).max(FOLDER_VIEW_LIMIT).default(200).describe("How many entries one page holds."),
});
export type FolderViewQuery = z.infer<typeof FolderViewQuerySchema>;
export const FolderItemSchema = z.object({
  id: z.uuid(),
  type: z.enum(["folder", "file"]),
  name: z.string(),
  size: z.number().int().nullable().describe("Bytes of the current version; null for a folder."),
  changedAt: when.describe("When it was created, renamed, or got new content. Moving does not count."),
  changedBy: z.string().nullable().describe("The name of the account that did it, as it was then."),
});
export type FolderItem = z.infer<typeof FolderItemSchema>;
export const FolderViewSchema = z.object({
  storage: StorageSchema.pick({ id: true, name: true, icon: true, personal: true, permission: true }).extend({
    access: z
      .array(AccessEntrySchema)
      .nullable()
      .describe(
        "Everyone the storage is shared with. Only for those who manage it, on the first page; null for everyone else and for My files.",
      ),
  }),
  path: z
    .array(z.object({ id: z.uuid(), name: z.string().nullable() }))
    .min(1)
    .describe("From the top folder of the storage, whose name is null, to this folder."),
  fileId: z.uuid().nullable().describe("The file that was asked for; null when a folder was."),
  count: z.number().int().describe("How many files and folders are directly in this folder."),
  items: z.array(FolderItemSchema),
  nextCursor: z.string().nullable(),
});
export type FolderView = z.infer<typeof FolderViewSchema>;
export const FreeNameSchema = z.object({ name: z.string().describe("The name, with a number when the folder has one like it.") });

export const StorageUsageSchema = z.object({
  files: z.number().int(),
  size: z.number().int().describe("Bytes of the current version of every file."),
  earlierVersions: z
    .number()
    .int()
    .describe("Bytes of all earlier versions. Copies share their content in object storage, but each copy counts here and in size."),
});
export type StorageUsage = z.infer<typeof StorageUsageSchema>;
export const DeletionPreviewSchema = z.object({
  files: z.number().int().describe("How many files are in the storage now, in all its folders."),
});
export type DeletionPreview = z.infer<typeof DeletionPreviewSchema>;

/** Whom a storage can be shared with. Everyone signed in, or everyone with a link, is no choice here. */
export const StoragePrincipalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: requestedId }),
  z.object({ type: z.literal("group"), groupId: requestedId }),
  z.object({ type: z.literal("service_account"), serviceAccountId: requestedId }),
]);
export type StoragePrincipal = z.infer<typeof StoragePrincipalSchema>;

export const GrantStorageAccessSchema = z.object({ principal: StoragePrincipalSchema, permission: StoragePermissionSchema });
/** How many accounts and groups a storage can be shared with in the request that creates it. More can follow one by one. */
export const FIRST_ACCESS_LIMIT = 100;
export const CreateStorageSchema = StorageNameSchema.extend({
  icon: StorageIconSchema.default(STORAGE_ICONS[0]),
  access: z
    .array(GrantStorageAccessSchema)
    .max(FIRST_ACCESS_LIMIT)
    .default([])
    .describe("Whom the storage is shared with from the start, each account and group once. The caller manages it and is not named here."),
  key: requestedId
    .optional()
    .describe(
      "A random ID for this creation. A further request of the same account with the same key creates nothing. It gets the storage of the first one if it asks for the same; otherwise it is refused with CREATED_BEFORE and the ID of that storage. Send it again when no answer arrived.",
    ),
});
export type CreateStorage = z.infer<typeof CreateStorageSchema>;
export const CreationConflictSchema = ErrorResponseSchema.extend({
  storage: z.uuid().optional().describe("The storage that an earlier request with this key created."),
});
export const ChangeStorageAccessSchema = z.object({ permission: StoragePermissionSchema });
export const NameManagerSchema = z.object({ principal: StoragePrincipalSchema });
export const HandoverSchema = StorageNameSchema.extend({ userId: requestedId.describe("The person who manages the storage from now on.") });

export const StorageOverviewSchema = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  owner: z
    .object({
      id: z.uuid(),
      name: z.string(),
      uid: z.string(),
      exists: z.boolean().describe("False once the account is deleted; only then can the storage be handed over."),
    })
    .nullable()
    .describe("The person whose My files this is; null for every other storage."),
  managers: z
    .array(
      z.object({
        principal: StoragePrincipalSchema,
        name: z.string(),
        canAct: z
          .boolean()
          .describe(
            "False for a person who is locked or expired, a service account that is disabled or has no valid key, and a group without a member who can act.",
          ),
      }),
    )
    .describe("Everyone who manages the storage. When none of them can act, an administrator can name a manager, except for My files."),
  createdAt: when,
  deletedAt: when.nullable(),
  removedAt: when.nullable(),
});
export type StorageOverview = z.infer<typeof StorageOverviewSchema>;
export const StorageOverviewListSchema = z.object({ items: z.array(StorageOverviewSchema), nextCursor: z.uuid().nullable() });
export type StorageOverviewList = z.infer<typeof StorageOverviewListSchema>;
