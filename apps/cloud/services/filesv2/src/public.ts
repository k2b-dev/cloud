import {
  type AuthContext,
  auth,
  getLocale,
  middleware,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  respond,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { FilegateError } from "@k2b/filegate";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { publicErrorMessage } from "./api/messages";
import { EntryQuerySchema, PublicBrowseQuerySchema, PublicUploadInputSchema, UploadIdSchema } from "./contracts";

/** The picture a visitor asks for: the large one of a single file, or an image's small one for its row. */
const PublicPreviewQuerySchema = EntryQuerySchema.extend({ size: z.enum(["small", "large"]).default("large") });

import { publicUploadPath, publicUploadRateLimit } from "./public-upload-rate-limit";
import { FilesError, filesService } from "./service";
import { shareAccessContext } from "./service/share-access-context";
import { setShareAccessCookie, shareAccessCookie } from "./share-access-cookie";

/** Public routes re-resolve the share and enforce its optional password on every call. */
export const publicApi = new Hono<AuthContext>()
  // A share's public note sits next to file names that writers of the shared folder choose without holding the link.
  .use("*", middleware.noTransform())
  .use(
    "*",
    rateLimit({
      keyBy: "ip",
      limitPerSecond: 10,
      windowSecs: 60,
      routes: [{ method: "POST", path: publicUploadPath, disabled: true }],
    }),
  )
  .use("*", publicUploadRateLimit)
  .use("*", auth.requireRole("*"))
  .use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    await next();
  })
  .onError((error, c) => {
    const known = error instanceof FilesError;
    const code = known
      ? error.code
      : error instanceof FilegateError && error.code === "cursor_invalid"
        ? "cursor_invalid"
        : error instanceof FilegateError && error.status === 404
          ? "not_found"
          : "unavailable";
    return respond(c, {
      ok: false,
      error: publicErrorMessage(code, getLocale(c)),
      status: known ? error.status : code === "cursor_invalid" ? 409 : code === "not_found" ? 404 : 503,
      code,
    });
  })
  .all("/transfer/:ticket", async (c) => {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
    try {
      return await filesService.transfer(c.req.param("ticket") ?? "", c.req.raw);
    } finally {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  })
  .post(
    "/:kind/:token/api/unlock",
    rateLimit({ keyBy: "ip", limitPerSecond: 5, windowSecs: 60 }),
    bodyLimit({ maxSize: 2048 }),
    v("json", z.object({ password: z.string().min(1).max(256) }).strict()),
    async (c) => {
      const kind = c.req.param("kind") === "s" ? "download" : c.req.param("kind") === "inbox" ? "inbox" : null;
      if (!kind) throw new FilesError("not_found", 404);
      const token = c.req.param("token") ?? "";
      const access = await filesService.unlockShare(token, kind, c.req.valid("json").password, shareAccessContext(c));
      setShareAccessCookie(c, kind, token, access);
      return respond(c, ok({ unlocked: true }));
    },
  )
  .get("/s/:token/api", v("query", PublicBrowseQuerySchema), async (c) =>
    respond(
      c,
      ok(
        await filesService.publicShare(
          c.req.param("token") ?? "",
          "download",
          c.req.valid("query"),
          shareAccessCookie(c),
          shareAccessContext(c),
        ),
      ),
    ),
  )
  .post("/s/:token/api/download", v("json", EntryQuerySchema), async (c) =>
    respond(
      c,
      ok(
        await filesService.publicShareDownload(
          c.req.param("token") ?? "",
          c.req.valid("json").path,
          shareAccessCookie(c),
          shareAccessContext(c),
        ),
      ),
    ),
  )
  // A visitor's picture of one shared file, from Files' preview pipeline under the link's checks on every request: its
  // large preview (a document's first page, an image as itself) or an image's small one for its row. Pending answers
  // 202 with Retry-After; anything else that is not a picture answers as the API's 404, like a missing file.
  .get("/s/:token/api/preview", v("query", PublicPreviewQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const read = await filesService.publicSharePreview(
      c.req.param("token") ?? "",
      query.path,
      query.size,
      shareAccessCookie(c),
      c.req.raw.signal,
    );
    const result = read.result;
    if (result.state === "pending") {
      c.header("Retry-After", String(result.retryAfter));
      return c.body(null, 202);
    }
    if (result.state !== "ready") throw new FilesError("not_found", 404);
    return new Response(result.body, {
      headers: {
        "Content-Type": result.type,
        "Content-Length": String(result.bytes),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        ...(result.type === "application/pdf"
          ? {
              "Content-Disposition": "inline",
              "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
            }
          : {}),
      },
    });
  })
  .post("/s/:token/api/archive", async (c) =>
    respond(c, ok(await filesService.publicShareArchive(c.req.param("token") ?? "", shareAccessCookie(c), shareAccessContext(c)))),
  )
  .get("/inbox/:token/api", v("query", PublicBrowseQuerySchema), async (c) =>
    respond(
      c,
      ok(
        await filesService.publicShare(
          c.req.param("token") ?? "",
          "inbox",
          c.req.valid("query"),
          shareAccessCookie(c),
          shareAccessContext(c),
        ),
      ),
    ),
  )
  .post("/inbox/:token/api/uploads", v("json", PublicUploadInputSchema), async (c) =>
    respond(
      c,
      ok(
        await filesService.publicInboxUpload(
          c.req.param("token") ?? "",
          c.req.valid("json"),
          shareAccessCookie(c),
          c.req.header("x-request-id")?.slice(0, 64) ?? null,
        ),
      ),
    ),
  )
  .post("/inbox/:token/api/uploads/:id/lease", v("param", UploadIdSchema.extend({ token: UploadIdSchema.shape.id })), async (c) =>
    respond(c, ok(await filesService.publicInboxLease(c.req.param("token") ?? "", c.req.valid("param").id, shareAccessCookie(c)))),
  )
  .post("/inbox/:token/api/uploads/:id/commit", v("param", UploadIdSchema.extend({ token: UploadIdSchema.shape.id })), async (c) => {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
    try {
      return respond(
        c,
        ok(await filesService.publicInboxCommit(c.req.param("token") ?? "", c.req.valid("param").id, shareAccessCookie(c))),
      );
    } finally {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  })
  .post("/inbox/:token/api/uploads/:id/abort", v("param", UploadIdSchema.extend({ token: UploadIdSchema.shape.id })), async (c) => {
    await filesService.publicInboxAbort(c.req.param("token") ?? "", c.req.valid("param").id, shareAccessCookie(c));
    return respond(c, ok({ aborted: true }));
  });
export type PublicApiType = typeof publicApi;
