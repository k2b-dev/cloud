import { MessageResponseSchema } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  requiresAdmin,
  requiresAuth,
  respond,
  respondMessage,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { ok, type ServiceError } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  AccessEntrySchema,
  BlankFileSchema,
  ChangeEntrySchema,
  ChangeStorageAccessSchema,
  ChangeStorageSchema,
  CopyEntrySchema,
  CreateStorageSchema,
  CreationConflictSchema,
  DeletionPreviewSchema,
  EntryListQuerySchema,
  EntryListSchema,
  EntryNameSchema,
  EntryParamSchema,
  EntrySchema,
  ErrorResponseSchema,
  FolderViewQuerySchema,
  FolderViewSchema,
  FreeNameSchema,
  GrantStorageAccessSchema,
  HandoverSchema,
  MAX_COPIED_ENTRIES,
  MAX_LEVELS,
  MAX_MOVED_ENTRIES,
  MovePreviewQuerySchema,
  MovePreviewSchema,
  NameManagerSchema,
  PageQuerySchema,
  ReplaceQuerySchema,
  StorageAccessParamSchema,
  StorageChangedSchema,
  StorageListQuerySchema,
  StorageListSchema,
  StorageOverviewListSchema,
  StorageParamSchema,
  StorageSchema,
  StorageUsageSchema,
  VersionConflictSchema,
} from "../contracts";
import { admitCaller, callerOf } from "../permissions";
import { entriesService, storagesService } from "../service";
import type { Incoming } from "../service/files";
import { filesLive } from "../service/live";
import { filesLiveChannels } from "../service/live-channels";
import { downloadHeaders, requestedRange } from "./download";

const refused = (description: string) => jsonResponse(ErrorResponseSchema, description);
const invalid = { 400: refused("Invalid request") };
const signedIn = { 401: refused("Not signed in"), 403: refused("The account or its credential may not do this") };
const oneStorage = { ...signedIn, 404: refused("No such storage, or none the caller may know about") };
const changed = { ...oneStorage, 409: refused("The storage cannot be changed this way now") };

const oneEntry = { ...signedIn, 404: refused("No such file or folder, or none the caller may know about") };
const entryChanged = { ...invalid, ...oneEntry, 409: refused("This is not possible now, for example because the name is taken") };
const uploaded = {
  ...entryChanged,
  413: refused("The file is larger than one request may bring"),
  503: refused("The object storage does not answer; nothing was changed"),
};
const bytes = { "application/octet-stream": { schema: { type: "string" as const, format: "binary" } } };
const count = (value: number) => value.toLocaleString("en");

/** The body as it arrives, and the length the sender announced. */
const incoming = (c: Context): Incoming => {
  const length = c.req.header("content-length");
  return { body: c.req.raw.body, length: length === undefined ? null : Number(length) };
};

/** A refusal that also tells what is there instead. */
const refusedWith = (c: Context, { message, status, code, params }: ServiceError) =>
  respond(c, { ok: false as const, error: message, status, code }, { errorDetails: { ...params } });

/** For work that is silent for longer than an ordinary request may be, such as waiting for object storage or moving a large folder. */
const patiently = async <T>(c: Context, work: Promise<T>): Promise<T> => {
  setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
  try {
    return await work;
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

const app = new Hono<AuthContext>()
  .route("/live", filesLive.routes(filesLiveChannels))
  .use(rateLimit())
  .use(auth.requireRole("authenticated"))
  .use(admitCaller)

  .get(
    "/storages",
    describeRoute({
      tags: ["Storages"],
      summary: "List storages",
      description:
        "The storages the caller can read, each once and with the caller's own permission: My files first, then the oldest storage first. My files is created when it does not exist yet. With state=deleted, the deleted storages the caller manages.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageListSchema, "One page of storages"), ...invalid, ...signedIn },
    }),
    v("query", StorageListQuerySchema),
    async (c) => respond(c, storagesService.list(callerOf(c), c.req.valid("query"))),
  )
  .post(
    "/storages",
    describeRoute({
      tags: ["Storages"],
      summary: "Create a storage",
      description:
        "The caller manages the new storage. It is stored together with everyone in access, or not at all. Sharing needs a credential with Manage.",
      ...requiresAuth,
      responses: {
        201: jsonResponse(StorageSchema, "The new storage, or the one that an earlier request with the same key and content created"),
        ...invalid,
        ...signedIn,
        404: refused("An account or group in access does not exist"),
        409: jsonResponse(
          CreationConflictSchema,
          "An earlier request with this key asked for something else and created the storage named here (CREATED_BEFORE), or permissions are being changed at this moment (ACCESS_BUSY); then try again",
        ),
      },
    }),
    v("json", CreateStorageSchema),
    async (c) => {
      const created = await storagesService.create(callerOf(c), c.req.valid("json"));
      return created.ok || !created.error.params ? respond(c, created, 201) : refusedWith(c, created.error);
    },
  )
  .get(
    "/storages/personal",
    describeRoute({
      tags: ["Storages"],
      summary: "Get My files",
      description:
        "The personal storage of the person behind the request, created when it does not exist yet. A service account with permissions of its own has none.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageSchema, "The personal storage"), ...oneStorage },
    }),
    async (c) => respond(c, storagesService.personal(callerOf(c))),
  )
  .get(
    "/storages/:id",
    describeRoute({
      tags: ["Storages"],
      summary: "Get a storage",
      description: "A deleted storage is found only by those who manage it.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageSchema, "The storage"), ...oneStorage },
    }),
    v("param", StorageParamSchema),
    async (c) => respond(c, storagesService.get(callerOf(c), c.req.valid("param").id)),
  )
  .patch(
    "/storages/:id",
    describeRoute({
      tags: ["Storages"],
      summary: "Change the name or the icon of a storage",
      description: "Needs Manage. The answer says what was there before, so that the change can be taken back.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageChangedSchema, "Storage changed"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", ChangeStorageSchema),
    async (c) =>
      respond(c, async () => {
        const before = await storagesService.update(callerOf(c), c.req.valid("param").id, c.req.valid("json"));
        return before.ok ? ok({ message: "Storage changed", before: before.data }) : before;
      }),
  )
  .get(
    "/storages/:id/deletion-preview",
    describeRoute({
      tags: ["Storages"],
      summary: "See what deleting a storage takes away",
      description: "Needs Manage. Counts the files at this moment and changes nothing.",
      ...requiresAuth,
      responses: { 200: jsonResponse(DeletionPreviewSchema, "What is in the storage"), ...changed },
    }),
    v("param", StorageParamSchema),
    async (c) => respond(c, storagesService.previewDeletion(callerOf(c), c.req.valid("param").id)),
  )
  .delete(
    "/storages/:id",
    describeRoute({
      tags: ["Storages"],
      summary: "Delete a storage",
      description: "Needs Manage. Those who manage it can restore it for 30 days; then it is removed for good.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage deleted"), ...changed },
    }),
    v("param", StorageParamSchema),
    async (c) => respondMessage(c, storagesService.delete(callerOf(c), c.req.valid("param").id), "Storage deleted"),
  )
  .post(
    "/storages/:id/restore",
    describeRoute({
      tags: ["Storages"],
      summary: "Restore a deleted storage",
      description:
        "Needs Manage, and works for 30 days. Everyone has the permission back that they had, unless their account or group is gone.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage restored"), ...changed },
    }),
    v("param", StorageParamSchema),
    async (c) => respondMessage(c, storagesService.restore(callerOf(c), c.req.valid("param").id), "Storage restored"),
  )

  .get(
    "/storages/:id/access",
    describeRoute({
      tags: ["Storage access"],
      summary: "List who has access",
      description: "Needs Manage.",
      ...requiresAuth,
      responses: { 200: jsonResponse(z.array(AccessEntrySchema), "The access list"), ...oneStorage },
    }),
    v("param", StorageParamSchema),
    async (c) => respond(c, storagesService.access.list(callerOf(c), c.req.valid("param").id)),
  )
  .post(
    "/storages/:id/access",
    describeRoute({
      tags: ["Storage access"],
      summary: "Give access",
      description: "Needs Manage. Gives a person, a group, or a service account read, write, or admin, which is Manage.",
      ...requiresAuth,
      responses: { 201: jsonResponse(AccessEntrySchema, "The new entry"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", GrantStorageAccessSchema),
    async (c) => respond(c, storagesService.access.grant(callerOf(c), c.req.valid("param").id, c.req.valid("json")), 201),
  )
  .patch(
    "/storages/:id/access/:accessId",
    describeRoute({
      tags: ["Storage access"],
      summary: "Change a permission",
      description: "Needs Manage. The last manager who can act keeps Manage.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Access changed"), ...invalid, ...changed },
    }),
    v("param", StorageAccessParamSchema),
    v("json", ChangeStorageAccessSchema),
    async (c) => {
      const { id, accessId } = c.req.valid("param");
      return respondMessage(c, storagesService.access.change(callerOf(c), id, accessId, c.req.valid("json").permission), "Access changed");
    },
  )
  .delete(
    "/storages/:id/access/:accessId",
    describeRoute({
      tags: ["Storage access"],
      summary: "Remove access",
      description: "Needs Manage. Managers leave a storage by removing their own entry; the last manager who can act cannot.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Access removed"), ...changed },
    }),
    v("param", StorageAccessParamSchema),
    async (c) => {
      const { id, accessId } = c.req.valid("param");
      return respondMessage(c, storagesService.access.change(callerOf(c), id, accessId, null), "Access removed");
    },
  )

  .get(
    "/entries/:id",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Get a file or folder",
      description: "Needs Read. The ID of a storage is the ID of its top folder. Nothing in a deleted storage is found.",
      ...requiresAuth,
      responses: { 200: jsonResponse(EntrySchema, "The file or folder"), ...oneEntry },
    }),
    v("param", EntryParamSchema),
    async (c) => respond(c, entriesService.get(callerOf(c), c.req.valid("param").id)),
  )
  .get(
    "/entries/:id/children",
    describeRoute({
      tags: ["Files and folders"],
      summary: "List a folder",
      description: "Needs Read. What is directly in the folder, ordered by the bytes of the name. With name, only the entry of that name.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(EntryListSchema, "One page of files and folders"),
        ...invalid,
        ...oneEntry,
        409: refused("This is a file"),
      },
    }),
    v("param", EntryParamSchema),
    v("query", EntryListQuerySchema),
    async (c) => respond(c, entriesService.list(callerOf(c), c.req.valid("param").id, c.req.valid("query"))),
  )
  .get(
    "/entries/:id/view",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Read a folder with its path",
      description:
        "Needs Read. What a page of a folder shows, in one answer: the storage with the caller's permission, everyone else who has access if the caller manages it, the path, how many entries there are, and one page of them in the wanted order. Names are ordered the way people read them, so 2 comes before 10. For a file, the folder it is in.",
      ...requiresAuth,
      responses: { 200: jsonResponse(FolderViewSchema, "The folder"), ...invalid, ...oneEntry },
    }),
    v("param", EntryParamSchema),
    v("query", FolderViewQuerySchema),
    async (c) => respond(c, entriesService.view(callerOf(c), c.req.valid("param").id, c.req.valid("query"))),
  )
  .get(
    "/entries/:id/free-name",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Find a free name in a folder",
      description:
        "Needs Write. The name itself, or the first one with a number that the folder does not have, such as Plan 2.docx. It reserves nothing: creating the entry can still find the name taken.",
      ...requiresAuth,
      responses: { 200: jsonResponse(FreeNameSchema, "A free name"), ...entryChanged },
    }),
    v("param", EntryParamSchema),
    v("query", EntryNameSchema),
    async (c) => respond(c, entriesService.freeName(callerOf(c), c.req.valid("param").id, c.req.valid("query").name)),
  )
  .post(
    "/entries/:id/folders",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Create a folder",
      description: `Needs Write. A name that exists in the folder is refused, so the same request twice creates one folder. Folders can be nested ${MAX_LEVELS} levels deep.`,
      ...requiresAuth,
      responses: { 201: jsonResponse(EntrySchema, "The new folder"), ...entryChanged },
    }),
    v("param", EntryParamSchema),
    v("json", EntryNameSchema),
    async (c) => respond(c, entriesService.createFolder(callerOf(c), c.req.valid("param").id, c.req.valid("json")), 201),
  )
  .post(
    "/entries/:id/files",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Upload a new file",
      description:
        "Needs Write. The body is the content, unchanged and without a form around it. A name that exists in the folder is refused, so the same request twice creates one file. The file appears when its content is stored completely.",
      ...requiresAuth,
      requestBody: { required: true, content: bytes },
      responses: { 201: jsonResponse(EntrySchema, "The new file"), ...uploaded },
    }),
    v("param", EntryParamSchema),
    v("query", EntryNameSchema),
    async (c) =>
      respond(
        c,
        await patiently(c, entriesService.createFile(callerOf(c), c.req.valid("param").id, c.req.valid("query"), incoming(c))),
        201,
      ),
  )
  .post(
    "/entries/:id/blank-files",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Create a blank file",
      description: "Needs Write. A document, spreadsheet, presentation or Markdown note without content, ready to be written in.",
      ...requiresAuth,
      responses: { 201: jsonResponse(EntrySchema, "The new file"), ...uploaded },
    }),
    v("param", EntryParamSchema),
    v("json", BlankFileSchema),
    async (c) =>
      respond(c, await patiently(c, entriesService.createBlankFile(callerOf(c), c.req.valid("param").id, c.req.valid("json"))), 201),
  )
  .get(
    "/entries/:id/content",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Download a file",
      description:
        "Needs Read. The current content, always as a download and never as a page. Takes one byte range. The bytes pass through Cloud, and no address of the object storage is given to anyone, so every request needs the permission at that moment.",
      ...requiresAuth,
      responses: {
        200: { description: "The content", content: bytes },
        ...oneEntry,
        409: refused("This is a folder"),
        416: { description: "The file has no such bytes" },
        503: refused("The object storage does not answer"),
      },
    }),
    v("param", EntryParamSchema),
    async (c) => {
      const file = await entriesService.open(callerOf(c), c.req.valid("param").id);
      if (!file.ok) return respond(c, file);
      const { size } = file.data;
      const headers = downloadHeaders(file.data);
      const range = requestedRange({ range: c.req.header("range"), ifRange: c.req.header("if-range") }, size, headers.ETag);
      if (range === "unsatisfiable") return c.body(null, 416, { ...headers, "Content-Range": `bytes */${size}` });
      const { start, endExclusive } = range ?? { start: 0, endExclusive: size };
      const status = range ? 206 : 200;
      const answer = {
        ...headers,
        "Content-Length": String(endExclusive - start),
        ...(range ? { "Content-Range": `bytes ${start}-${endExclusive - 1}/${size}` } : {}),
      };
      if (size === 0 || c.req.method === "HEAD") return c.body(null, status, answer);
      const content = await patiently(c, file.data.read({ start, endExclusive }));
      if (!content.ok) return respond(c, content);
      // A reader may be slow or pause. It is gone when nothing moves for this long. Nobody can tell when the last bytes have
      // left, so the limit is never put back; instead the connection ends with the answer.
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
      return c.body(content.data, status, { ...answer, Connection: "close" });
    },
  )
  .put(
    "/entries/:id/content",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Replace the content of a file",
      description:
        "Needs Write. The body is the new content. Name the version the account has seen last: when the file has another one by now, nothing changes and the answer carries the current version. So the same request twice replaces once, and the second answer names the version of the first; equal fingerprints tell that the content is the same.",
      ...requiresAuth,
      requestBody: { required: true, content: bytes },
      responses: {
        200: jsonResponse(EntrySchema, "The file with its new version"),
        ...uploaded,
        409: jsonResponse(VersionConflictSchema, "The file has another version by now, or it is a folder"),
      },
    }),
    v("param", EntryParamSchema),
    v("query", ReplaceQuerySchema),
    async (c) => {
      const replaced = await patiently(c, entriesService.replace(callerOf(c), c.req.valid("param").id, c.req.valid("query"), incoming(c)));
      return replaced.ok || !replaced.error.params ? respond(c, replaced) : refusedWith(c, replaced.error);
    },
  )
  .patch(
    "/entries/:id",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Rename or move a file or folder",
      description: `Needs Write, also for the folder it moves to. Its ID and versions stay the same, also in another storage. At most ${count(MAX_MOVED_ENTRIES)} files and folders move to another storage at once; within a storage there is no limit. All or nothing. The same request twice changes nothing the second time.`,
      ...requiresAuth,
      responses: { 200: jsonResponse(EntrySchema, "The file or folder as it is now"), ...entryChanged },
    }),
    v("param", EntryParamSchema),
    v("json", ChangeEntrySchema),
    async (c) => respond(c, await patiently(c, entriesService.change(callerOf(c), c.req.valid("param").id, c.req.valid("json")))),
  )
  .post(
    "/entries/:id/copy",
    describeRoute({
      tags: ["Files and folders"],
      summary: "Copy a file or folder",
      description: `Needs Read, and Write for the folder the copy goes to. Copies everything in a folder, at most ${count(MAX_COPIED_ENTRIES)} files and folders, with the current version of each file. All or nothing. The copies have IDs of their own. A name that exists in the folder is refused, so the same request twice makes one copy.`,
      ...requiresAuth,
      responses: { 201: jsonResponse(EntrySchema, "The copy"), ...entryChanged },
    }),
    v("param", EntryParamSchema),
    v("json", CopyEntrySchema),
    async (c) => respond(c, await patiently(c, entriesService.copy(callerOf(c), c.req.valid("param").id, c.req.valid("json"))), 201),
  )
  .get(
    "/entries/:id/move-preview",
    describeRoute({
      tags: ["Files and folders"],
      summary: "See who has access where an entry would move",
      description:
        "Needs the same permissions as the move: Write for the entry and for the folder. Says whether the storage would change, and with how many people and groups the other one is shared.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MovePreviewSchema, "Whom the storage is shared with"), ...entryChanged },
    }),
    v("param", EntryParamSchema),
    v("query", MovePreviewQuerySchema),
    async (c) => respond(c, entriesService.previewMove(callerOf(c), c.req.valid("param").id, c.req.valid("query"))),
  )

  .get(
    "/admin/storages",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "List every storage",
      description:
        "For administrators: name and managers of every storage, deleted ones included, whether each manager can act now, and whose My files a personal storage is. It opens none of them.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(StorageOverviewListSchema, "One page of storages"), ...invalid, ...signedIn },
    }),
    v("query", PageQuerySchema),
    async (c) => respond(c, storagesService.administration.list(callerOf(c), c.req.valid("query"))),
  )
  .get(
    "/admin/storages/:id/usage",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "See how much a storage holds",
      description:
        "For administrators: the number of files and their size, for one storage at a time, deleted ones included. It names no file and opens none.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(StorageUsageSchema, "Number and size of the files"), ...oneStorage },
    }),
    v("param", StorageParamSchema),
    async (c) => respond(c, storagesService.administration.usage(callerOf(c), c.req.valid("param").id)),
  )
  .post(
    "/admin/storages/:id/manager",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "Name a manager",
      description:
        "For administrators, and only while the storage has no manager who can act, such as when the only one is locked or an empty group. Earlier managers keep their entries. Never for My files. Administrators cannot name themselves or a group they belong to. Recorded.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(MessageResponseSchema, "Manager named"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", NameManagerSchema),
    async (c) =>
      respondMessage(
        c,
        storagesService.administration.nameManager(callerOf(c), c.req.valid("param").id, c.req.valid("json").principal),
        "Manager named",
      ),
  )
  .post(
    "/admin/storages/:id/handover",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "Hand over My files of a deleted account",
      description:
        "For administrators, until the storage is removed 30 days after Cloud noticed the deletion. It becomes a normal storage with the given name, and the given person manages it. Administrators cannot choose themselves. Recorded.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage handed over"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", HandoverSchema),
    async (c) =>
      respondMessage(
        c,
        storagesService.administration.handOver(callerOf(c), c.req.valid("param").id, c.req.valid("json")),
        "Storage handed over",
      ),
  );

export default app;
export type ApiType = typeof app;
