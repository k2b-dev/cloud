import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, jsonResponse, respond } from "@k2b/cloud/server";
import { err, fail } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { app } from "../config";
import { TRANSFER_CHUNK_BYTES, TransferInputSchema, TransferSchema } from "../v2/transfer-contracts";
import { submitTransfer } from "../v2/transfer-jobs";
import {
  cancelTransfer,
  createTransfer,
  downloadTransfer,
  finishTransferUpload,
  getTransfer,
  listTransfers,
  retryTransfer,
  uploadTransferChunk,
} from "../v2/transfers";
import { v } from "./validator";

const Id = z.object({ transfer: z.string().uuid() });
const Part = Id.extend({ part: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
const responses = {
  200: jsonResponse(TransferSchema, "The durable transfer and its progress"),
  400: jsonResponse(ErrorResponseSchema, "Invalid input"),
  401: jsonResponse(ErrorResponseSchema, "Authentication required"),
  403: jsonResponse(ErrorResponseSchema, "Forbidden"),
  404: jsonResponse(ErrorResponseSchema, "Not found"),
  409: jsonResponse(ErrorResponseSchema, "Transfer state changed"),
  413: jsonResponse(ErrorResponseSchema, "Storage budget exceeded"),
  429: jsonResponse(ErrorResponseSchema, "Transfer budget full"),
};

/** Transfers use small JSON intents and resumable binary chunks; files never enter a NATS payload. */
const v2TransfersApi = new Hono<AuthContext>()
  .use("*", async (c, next) => {
    if (!(await app.settings.get("grids.v2_preview"))) return respond(c, fail(err.notFound("Not found")));
    await next();
  })
  .use(auth.requireRole("authenticated"))
  .get(
    "/",
    describeRoute({
      tags: ["Grids v2:Transfer"],
      summary: "The caller's latest transfers, at most 100",
      responses: { 200: jsonResponse(z.array(TransferSchema), "Transfers"), 401: responses[401], 403: responses[403] },
    }),
    async (c) => respond(c, await listTransfers({ actor: c.get("actor"), accessSubject: c.get("accessSubject") })),
  )
  .post(
    "/",
    describeRoute({ tags: ["Grids v2:Transfer"], summary: "Start an export or a resumable import upload", responses }),
    v("json", TransferInputSchema),
    async (c) => {
      const caller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
      const created = await createTransfer(c.req.valid("json"), caller);
      if (!created.ok) return respond(c, created);
      if (created.data.status === "queued") await submitTransfer(created.data.id);
      return respond(c, await getTransfer(created.data.id, caller));
    },
  )
  .get(
    "/:transfer",
    describeRoute({ tags: ["Grids v2:Transfer"], summary: "Read progress or resume an interrupted upload", responses }),
    v("param", Id),
    async (c) =>
      respond(c, await getTransfer(c.req.valid("param").transfer, { actor: c.get("actor"), accessSubject: c.get("accessSubject") })),
  )
  .put(
    "/:transfer/chunks/:part",
    describeRoute({
      tags: ["Grids v2:Transfer"],
      summary: "Upload one sequential chunk, at most 1 MiB; repeating identical bytes is safe",
      requestBody: { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
      responses,
    }),
    v("param", Part),
    async (c) => {
      const stream = c.req.raw.body;
      if (!stream) return respond(c, fail(err.badInput("An upload chunk needs a body.")));
      const reader = stream.getReader();
      const body = new Uint8Array(TRANSFER_CHUNK_BYTES);
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > body.byteLength)
            return respond(c, fail({ code: "TOO_LARGE", message: "An upload chunk has at most 1048576 bytes.", status: 413 }));
          body.set(part.value, bytes - part.value.byteLength);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const { transfer, part } = c.req.valid("param");
      return respond(
        c,
        await uploadTransferChunk(transfer, part, body.subarray(0, bytes), {
          actor: c.get("actor"),
          accessSubject: c.get("accessSubject"),
        }),
      );
    },
  )
  .post(
    "/:transfer/finish",
    describeRoute({ tags: ["Grids v2:Transfer"], summary: "Finish the upload and queue its checked import", responses }),
    v("param", Id),
    async (c) => {
      const caller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
      const result = await finishTransferUpload(c.req.valid("param").transfer, caller);
      if (!result.ok) return respond(c, result);
      await submitTransfer(result.data.id);
      return respond(c, await getTransfer(result.data.id, caller));
    },
  )
  .post(
    "/:transfer/retry",
    describeRoute({ tags: ["Grids v2:Transfer"], summary: "Retry a failed or cancelled transfer from its durable checkpoint", responses }),
    v("param", Id),
    async (c) => {
      const caller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
      const result = await retryTransfer(c.req.valid("param").transfer, caller);
      if (!result.ok) return respond(c, result);
      await submitTransfer(result.data.id);
      return respond(c, await getTransfer(result.data.id, caller));
    },
  )
  .post(
    "/:transfer/cancel",
    describeRoute({ tags: ["Grids v2:Transfer"], summary: "Cancel; a cancelled import is never published", responses }),
    v("param", Id),
    async (c) =>
      respond(c, await cancelTransfer(c.req.valid("param").transfer, { actor: c.get("actor"), accessSubject: c.get("accessSubject") })),
  )
  .get(
    "/:transfer/download",
    describeRoute({
      tags: ["Grids v2:Transfer"],
      summary: "Stream the completed SQLite export",
      responses: {
        200: { description: "SQLite file", content: { "application/vnd.sqlite3": { schema: { type: "string", format: "binary" } } } },
        404: responses[404],
        409: responses[409],
      },
    }),
    v("param", Id),
    async (c) => {
      const result = await downloadTransfer(
        c.req.valid("param").transfer,
        { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
        c.req.raw.signal,
      );
      if (!result.ok) return respond(c, result);
      const fallback = result.data.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      return new Response(result.data.body, {
        headers: {
          "Content-Type": "application/vnd.sqlite3",
          "Content-Length": String(result.data.bytes),
          "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(result.data.fileName.toWellFormed())}`,
          "Cache-Control": "private, no-store",
        },
      });
    },
  );

export default v2TransfersApi;
