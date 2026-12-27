import {
  type AuthContext,
  auth,
  middleware,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  requiresAdmin,
  respond,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { ok } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import {
  AdminFoldersSchema,
  AdminUploadInputSchema,
  AdminUploadPartSchema,
  AdminUploadStatusSchema,
  AdminUploadTargetSchema,
  ChecksumInputSchema,
  PrepareStorageSchema,
  UploadIdSchema,
} from "../contracts";
import { requestCall } from "../files-call";
import { filesService as service } from "../service";

/** Reading a large part back and publishing a large file send nothing for a while. */
async function patient<T>(c: Context<AuthContext>, run: () => Promise<T>): Promise<T> {
  setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
  try {
    return await run();
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
}
const id = v("param", UploadIdSchema);

/**
 * Uploads of the administration into the storage of a local account, a local group or a machine account. Every request
 * passes the role check here and the canonical one in the service, so an upload ends with the role that started it.
 */
export const adminFilesApi = new Hono<AuthContext>()
  .use("*", auth.requireRole("admin"))
  .post(
    "/storage",
    middleware.openapi({ summary: "Find or create the storage an administrator uploads into", ...requiresAdmin }),
    v("json", PrepareStorageSchema),
    async (c) => respond(c, ok(await service.prepareStorage(requestCall(c), c.req.valid("json")))),
  )
  .post(
    "/folders",
    middleware.openapi({ summary: "Create folders in a storage as administrator", ...requiresAdmin }),
    v("json", AdminFoldersSchema),
    async (c) => respond(c, ok(await service.adminFolders(requestCall(c), c.req.valid("json")))),
  )
  .post(
    "/checksums",
    middleware.openapi({ summary: "Read stored content back and return its SHA-256", ...requiresAdmin }),
    v("json", ChecksumInputSchema),
    async (c) =>
      patient(c, async () => respond(c, ok(await service.storedChecksums(requestCall(c), c.req.valid("json"), c.req.raw.signal)))),
  )
  .post(
    "/uploads",
    middleware.openapi({ summary: "Open an upload into a storage as administrator", ...requiresAdmin }),
    v("json", AdminUploadInputSchema),
    async (c) => respond(c, ok(await service.adminUpload(requestCall(c), c.req.valid("json")))),
  )
  .post(
    "/uploads/:id/lease",
    middleware.openapi({ summary: "Keep an upload of the administration open", ...requiresAdmin }),
    id,
    v("json", AdminUploadTargetSchema),
    async (c) => respond(c, ok(await service.adminUploadLease(requestCall(c), { ...c.req.valid("json"), ...c.req.valid("param") }))),
  )
  .get(
    "/uploads/:id/content",
    middleware.openapi({ summary: "Read which parts of an upload have arrived", ...requiresAdmin }),
    id,
    v("query", AdminUploadStatusSchema),
    async (c) => {
      const { segments, ...query } = c.req.valid("query");
      const input = { ...query, ...c.req.valid("param") };
      return segments
        ? c.json(await service.adminUploadSegments(requestCall(c), input))
        : c.json(await service.adminUploadStatus(requestCall(c), input));
    },
  )
  .put(
    "/uploads/:id/content",
    middleware.openapi({ summary: "Send one part of an upload", ...requiresAdmin }),
    id,
    v("query", AdminUploadPartSchema),
    async (c) => {
      const { segment, baseId } = c.req.valid("query");
      return c.json(await service.adminUploadSegment(requestCall(c), { baseId, index: segment, ...c.req.valid("param") }, c.req.raw));
    },
  )
  .post(
    "/uploads/:id/commit",
    middleware.openapi({ summary: "Publish a complete upload of the administration", ...requiresAdmin }),
    id,
    v("json", AdminUploadTargetSchema),
    async (c) =>
      patient(c, async () =>
        respond(c, ok(await service.adminCommitUpload(requestCall(c), { ...c.req.valid("json"), ...c.req.valid("param") }))),
      ),
  )
  .post(
    "/uploads/:id/abort",
    middleware.openapi({ summary: "Abort an upload of the administration", ...requiresAdmin }),
    id,
    v("json", AdminUploadTargetSchema),
    async (c) => {
      await service.adminAbortUpload(requestCall(c), { ...c.req.valid("json"), ...c.req.valid("param") });
      return respond(c, ok({ aborted: true }));
    },
  );
