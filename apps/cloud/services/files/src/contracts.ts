import { AccessEntrySchema, ErrorResponseSchema } from "@k2b/cloud/contracts";
import { z } from "zod";

export { AccessEntrySchema, ErrorResponseSchema };

/** Characters, counted the way the database counts them. */
export const STORAGE_NAME_LIMIT = 120;
/** How long a deleted storage, and My files of a deleted account, can still be brought back. */
export const KEPT_DAYS = 30;

const StoragePermissionSchema = z.enum(["read", "write", "admin"]);
const when = z.iso.datetime();

export const StorageSchema = z.object({
  id: z.uuid(),
  name: z.string().nullable().describe("The name people gave the storage; null for My files, which nobody names."),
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

/** Whom a storage can be shared with. Everyone signed in, or everyone with a link, is no choice here. */
export const StoragePrincipalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: requestedId }),
  z.object({ type: z.literal("group"), groupId: requestedId }),
  z.object({ type: z.literal("service_account"), serviceAccountId: requestedId }),
]);
export type StoragePrincipal = z.infer<typeof StoragePrincipalSchema>;

export const GrantStorageAccessSchema = z.object({ principal: StoragePrincipalSchema, permission: StoragePermissionSchema });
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
          .describe("False for an account that is locked, expired, or disabled, and for a group without a member who can act."),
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
