import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, jsonResponse, respond } from "@k2b/cloud/server";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { maxFileBytes, readFile, uploadFile } from "../v2/files";
import { fileResponse } from "./download-response";
import { v } from "./validator";

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const TableParam = z.object({ id: z.string().uuid(), table: name });
const FileParam = TableParam.extend({ record: z.string().max(16), field: name });
const UploadForm = z.object({ field: name, file: z.instanceof(File) });
const FileAnswer = z.object({ ref: z.string(), name: z.string(), type: z.string(), size: z.number() });
/** Room for the form's own parts beside the file. */
const FORM_OVERHEAD = 64 * 1024;

const caller = (c: Context<AuthContext>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });
const tooLarge = (c: Context) => c.json({ code: "FILE_TOO_LARGE", message: "The file is larger than this installation takes." }, 413);

/**
 * Files of a Grids v2 table's file fields, mounted at `/api/grids/v2/bases/:id/tables/:table/files` behind the bases
 * router's switch. An upload (Write) stores the bytes in the base and answers the reference a record write then sets;
 * a download (Read) goes through the record whose field names the file.
 */
const v2FilesApi = new Hono<AuthContext>()
  .post(
    "/",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Store a file for a file field (Write); set the answered `ref` as the field's value",
      responses: {
        200: jsonResponse(FileAnswer, "The stored file"),
        400: jsonResponse(ErrorResponseSchema, "No name"),
        403: jsonResponse(ErrorResponseSchema, "Needs Write"),
        404: jsonResponse(ErrorResponseSchema, "Not found, no such file field, or Grids v2 is switched off"),
        413: jsonResponse(ErrorResponseSchema, "Larger than `grids.max_file_size_mb`, or the base is full"),
      },
    }),
    v("param", TableParam),
    // the limit is the admin setting, read per request so a change applies without a restart
    async (c, next) => bodyLimit({ maxSize: (await maxFileBytes()) + FORM_OVERHEAD, onError: tooLarge })(c, next),
    v("form", UploadForm),
    async (c) => {
      const { id, table } = c.req.valid("param");
      const { field, file } = c.req.valid("form");
      const bytes = new Uint8Array(await file.arrayBuffer());
      return respond(c, await uploadFile(id, { table, field, name: file.name, type: file.type, bytes }, caller(c)));
    },
  )
  .get(
    "/:record/:field",
    describeRoute({
      tags: ["Grids v2:Record"],
      summary: "Download the file a record's file field names (Read)",
      responses: {
        200: { description: "The file's bytes", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
        404: jsonResponse(ErrorResponseSchema, "Not found, the field holds no file, or Grids v2 is switched off"),
      },
    }),
    v("param", FileParam),
    async (c) => {
      const { id, table, record, field } = c.req.valid("param");
      const read = await readFile(id, { table, record, field }, caller(c));
      if (!read.ok) return respond(c, read);
      // a download, never shown inside Cloud's origin: files are what people put there
      return fileResponse({ stream: read.data.stream, sizeBytes: read.data.size }, read.data.name, read.data.type, {
        "Content-Security-Policy": "sandbox",
      });
    },
  );

export default v2FilesApi;
