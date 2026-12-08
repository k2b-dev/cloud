import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, jsonResponse, respond } from "@k2b/cloud/server";
import type { Context } from "hono";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { readFile, uploadFile } from "../v2/files";
import { fileResponse } from "./download-response";
import { v } from "./validator";

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const TableParam = z.object({ id: z.string().uuid(), table: name });
const FileParam = TableParam.extend({ record: z.string().max(16), field: name });
const UploadQuery = z.object({ field: name, name: z.string().min(1).max(1000) });
const FileAnswer = z.object({ ref: z.string(), name: z.string(), type: z.string(), size: z.number() });

const caller = (c: Context<AuthContext>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });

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
      summary:
        "Store a file for a file field (Write); the body is the file's bytes, its type the Content-Type; set the answered `ref` as the field's value",
      responses: {
        200: jsonResponse(FileAnswer, "The stored file"),
        400: jsonResponse(ErrorResponseSchema, "No name"),
        403: jsonResponse(ErrorResponseSchema, "Needs Write"),
        404: jsonResponse(ErrorResponseSchema, "Not found, no such file field, or Grids v2 is switched off"),
        409: jsonResponse(ErrorResponseSchema, "The file did not arrive completely, or the base is being restored"),
        413: jsonResponse(ErrorResponseSchema, "Larger than `grids.max_file_size_mb`, or the base is full"),
      },
    }),
    v("param", TableParam),
    v("query", UploadQuery),
    // Write and the field are checked before the body is read; the body is read as it arrives, up to the limit
    async (c) => {
      const { id, table } = c.req.valid("param");
      const { field, name } = c.req.valid("query");
      const type = (c.req.header("content-type") ?? "").split(";")[0]!.trim();
      return respond(c, await uploadFile(id, { table, field, name, type, body: c.req.raw.body }, caller(c)));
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
