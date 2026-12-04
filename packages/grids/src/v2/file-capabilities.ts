import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, CapabilityFileMetadataSchema, type CapabilityStream } from "@k2b/cloud/contracts";
import { hasPermission } from "@k2b/cloud/server";
import { err, fail, isServiceError, ok } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { app } from "../config";
import { PAGE_MAX } from "../engine/page";
import { gridsActionReview } from "../integrity-review";
import { basePermission } from "./access";
import { openEngine } from "./bases";
import { cleanFileName, maxFileBytes, readUpload, storeUploadedFile, type V2File } from "./files";
import { actorIdOf } from "./people";

const Input = z.strictObject({
  table: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/)
    .describe("Table name in the base."),
  field: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/)
    .describe("File field name in that table."),
  file: CapabilityFileMetadataSchema,
});
const File = z.strictObject({ ref: z.string(), name: z.string(), type: z.string(), size: z.number().int().nonnegative() });
const Data = z.strictObject({ uploadId: z.uuid(), file: File.nullable() });
type Input = z.infer<typeof Input>;
type Directory = { generation: number; object: string | null };
type Upload = {
  id: string;
  request_hash: string;
  generation: number;
  schema_version: number;
  table_name: string;
  field_name: string;
  name: string;
  media_type: string;
  size_bytes: number;
  aborted: boolean;
  file: V2File | null;
  expires_at: Date;
};
// Matches the platform stream expiry and the existing file claim's working day.
const KEEP_MS = 24 * 3600_000;
const callerOf = (context: CapabilityExecutionContext) => ({ actor: context.actor, accessSubject: context.accessSubject });
const changed = () => ({ code: "FILE_UPLOAD_CHANGED", message: "The base or its fields changed; prepare a new upload.", status: 409 });
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const receipt = (upload: Upload) => ({ data: { uploadId: upload.id, file: upload.file } });

/** Base lock precedes upload lock. No connection or row lock is held while receiving bytes. */
async function withBase<T>(context: CapabilityExecutionContext, run: (tx: SQL, base: Directory) => Promise<T>): Promise<T> {
  context.signal.throwIfAborted();
  if (!(await app.settings.get("grids.v2_preview"))) throw err.notFound("Base");
  const id = context.target?.id;
  if (!id || !z.uuid().safeParse(id).success) throw err.notFound("Base");
  return sql.begin(async (tx) => {
    const [base] = await tx<Directory[]>`SELECT generation, object FROM grids.v2_bases
      WHERE id=${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    const permission = await basePermission(id, callerOf(context), tx);
    if (!base || permission === "none") throw err.notFound("Base");
    if (!hasPermission(permission, "write")) throw err.forbidden("This needs Write.");
    return run(tx, base);
  });
}

async function engine(context: CapabilityExecutionContext, directory: Directory, input: { table: string; field: string }) {
  const opened = await openEngine(context.target!.id, directory.object ?? context.target!.id);
  if (!opened.ok) throw opened.error;
  const table = opened.data.schema.tables.find((entry) => entry.name === input.table);
  if (!table?.fields.some((field) => field.name === input.field && field.type === "file")) throw err.notFound("File field");
  return { base: opened.data, label: table.label || table.name };
}

async function sizeLimit(size: number) {
  const limit = await maxFileBytes();
  if (size > limit) throw { code: "FILE_TOO_LARGE", message: `A file has at most ${Math.round(limit / 1024 / 1024)} MB.`, status: 413 };
  return limit;
}

async function withUpload<T>(
  stream: CapabilityStream,
  context: CapabilityExecutionContext,
  run: (upload: Upload, tx: SQL, directory: Directory) => Promise<T>,
): Promise<T> {
  if (!z.uuid().safeParse(stream.id).success) throw err.notFound("File upload");
  return withBase(context, async (tx, directory) => {
    const [upload] = await tx<Upload[]>`SELECT * FROM grids.v2_file_uploads
      WHERE id=${stream.id}::uuid AND base_id=${context.target!.id}::uuid
        AND actor_id=${actorIdOf(context.actor)} AND subject=${JSON.stringify(context.accessSubject)}::text::jsonb FOR UPDATE`;
    if (!upload) throw err.notFound("File upload");
    if (upload.expires_at.getTime() <= Date.now())
      throw { code: "FILE_UPLOAD_EXPIRED", message: "File upload expired; prepare a new upload.", status: 410 };
    if (upload.generation !== directory.generation) throw changed();
    context.signal.throwIfAborted();
    return run(upload, tx, directory);
  });
}

async function prepare(input: Input, context: CapabilityExecutionContext) {
  if (!context.idempotencyKey) return fail(err.badInput("An idempotency key is required"));
  try {
    await sizeLimit(input.file.size);
    const name = cleanFileName(input.file.name ?? "file");
    if (!name) return fail(err.badInput("A file needs a name."));
    return ok(
      await withBase(context, async (tx, directory) => {
        const { base } = await engine(context, directory, input);
        const operation = digest([
          "v2.file.upload",
          context.target,
          actorIdOf(context.actor),
          context.accessSubject,
          context.idempotencyKey,
        ]);
        const request = digest([input.table, input.field, input.file]);
        await tx`INSERT INTO grids.v2_file_uploads
        (base_id,operation_key,request_hash,actor_id,subject,generation,schema_version,table_name,field_name,name,media_type,size_bytes,expires_at)
        VALUES (${context.target!.id}::uuid,${operation},${request},${actorIdOf(context.actor)},${JSON.stringify(context.accessSubject)}::text::jsonb,
          ${directory.generation},${base.schema.version},${input.table},${input.field},${name},${input.file.mediaType},${input.file.size},
          now()+${KEEP_MS}*interval '1 millisecond') ON CONFLICT(operation_key) DO NOTHING`;
        const [upload] = await tx<Upload[]>`SELECT * FROM grids.v2_file_uploads WHERE operation_key=${operation} FOR UPDATE`;
        if (!upload) throw err.unavailable("The file upload could not be prepared.");
        if (upload.request_hash !== request) throw err.conflict("This idempotency key belongs to a different file upload.");
        if (upload.expires_at.getTime() <= Date.now())
          throw { code: "FILE_UPLOAD_EXPIRED", message: "File upload expired; use a new idempotency key.", status: 410 };
        if (upload.generation !== directory.generation || upload.schema_version !== base.schema.version) throw changed();
        return {
          ...receipt(upload),
          stream: {
            id: upload.id,
            direction: "write" as const,
            name: upload.name,
            mediaType: upload.media_type,
            size: Number(upload.size_bytes),
            expiresAt: upload.expires_at.toISOString(),
          },
        };
      }),
    );
  } catch (error) {
    if (isServiceError(error)) return fail(error);
    throw error;
  }
}

const stream = {
  direction: "write" as const,
  // The manifest is static; the installation's dynamic setting is checked at prepare and each write.
  // This is the platform metadata's numeric transport ceiling, not a second Grids file-size setting.
  // The platform's exactStream independently enforces the prepared descriptor's declared length.
  maxBytes: Number.MAX_SAFE_INTEGER,
  async write(descriptor: CapabilityStream, body: ReadableStream<Uint8Array>, context: CapabilityExecutionContext) {
    try {
      const upload = await withUpload(descriptor, context, async (current) => current);
      if (upload.file) {
        await body.cancel();
        return receipt(upload);
      }
      if (upload.aborted) throw err.conflict("File upload was cancelled; prepare a new upload.");
      const limit = await sizeLimit(Number(upload.size_bytes));
      const read = await readUpload(body, Math.min(limit, Number(upload.size_bytes)), context.signal);
      if (!read.ok) throw read.error.code === "FILE_TOO_LARGE" ? err.badInput("The file did not match its declared size.") : read.error;
      if (read.data.bytes.byteLength !== Number(upload.size_bytes)) throw err.badInput("The file did not match its declared size.");
      const target = await withUpload(descriptor, context, async (current, _tx, directory) => {
        if (current.file) return { state: "completed", upload: current } as const;
        if (current.aborted) throw err.conflict("File upload was cancelled; prepare a new upload.");
        const maxBytes = Math.min(await sizeLimit(Number(current.size_bytes)), Number(current.size_bytes));
        const { base } = await engine(context, directory, { table: current.table_name, field: current.field_name });
        if (base.schema.version !== current.schema_version) throw changed();
        return { state: "open", upload: current, base, maxBytes } as const;
      });
      if (target.state === "completed") return receipt(target.upload);
      // Storage and its retryable claim run without a Postgres transaction or base row lock.
      const saved = await storeUploadedFile(
        context.target!.id,
        target.base,
        {
          table: target.upload.table_name,
          field: target.upload.field_name,
          name: target.upload.name,
          type: target.upload.media_type,
          ...read.data,
          maxBytes: target.maxBytes,
          signal: context.signal,
        },
        callerOf(context),
      );
      return await withUpload(descriptor, context, async (current, tx, directory) => {
        if (current.file) return receipt(current);
        if (current.aborted) throw err.conflict("File upload was cancelled; prepare a new upload.");
        await sizeLimit(Number(current.size_bytes));
        const { base } = await engine(context, directory, { table: current.table_name, field: current.field_name });
        if (base.schema.version !== current.schema_version) throw changed();
        if (!saved.ok) throw saved.error;
        // A crash before this commit is safe: retry stores/deduplicates the same bytes and grants the normal claim.
        // A final refusal leaves unreferenced bytes to the existing file sweep.
        await tx`UPDATE grids.v2_file_uploads SET file=${JSON.stringify(saved.data)}::text::jsonb WHERE id=${current.id}::uuid`;
        return receipt({ ...current, file: saved.data });
      });
    } catch (error) {
      await body.cancel().catch(() => undefined);
      throw error;
    }
  },
  status: (descriptor: CapabilityStream, context: CapabilityExecutionContext) =>
    withUpload(descriptor, context, async (upload) =>
      upload.file
        ? { state: "completed" as const, result: receipt(upload) }
        : { state: upload.aborted ? ("aborted" as const) : ("open" as const) },
    ),
  abort: (descriptor: CapabilityStream, context: CapabilityExecutionContext) =>
    withUpload(descriptor, context, async (upload, tx) => {
      if (!upload.file) await tx`UPDATE grids.v2_file_uploads SET aborted=true WHERE id=${upload.id}::uuid`;
    }),
};

export const v2FileActions = {
  "v2.file.upload": {
    title: "Upload a file to a Grids v2 base",
    description:
      "Upload a FileRef for one table's file field. Returns its reference for v2.record.create/update/finalize; does not change a record. Needs Write. Retry the same upload with its idempotency key and inspect stream status after a lost reply. The installation's grids.max_file_size_mb applies.",
    target: "v2_base",
    input: Input,
    data: Data,
    destructive: false,
    openWorld: false,
    idempotency: "required",
    policy: { silent: "shared" },
    review: async (input: Input, context: CapabilityExecutionContext) => {
      try {
        return ok(
          await withBase(context, async (_tx, directory) => {
            await sizeLimit(input.file.size);
            const { label } = await engine(context, directory, input);
            return gridsActionReview(
              context,
              context.locale?.startsWith("de") ? `Datei für ${label} hochladen` : `Upload a file for ${label}`,
              input,
              `v2:${context.target!.id}:${input.table}`,
            );
          }),
        );
      } catch (error) {
        if (isServiceError(error)) return fail(error);
        throw error;
      }
    },
    run: prepare,
    stream,
  },
} as const;

/** Small metadata/receipt rows expire independently; the existing file sweep owns abandoned byte cleanup. */
export async function sweepFileUploads(now: Date): Promise<number> {
  const removed = await sql`DELETE FROM grids.v2_file_uploads WHERE id IN
    (SELECT id FROM grids.v2_file_uploads WHERE expires_at<=${now} ORDER BY expires_at,id LIMIT ${PAGE_MAX} FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  return removed.length;
}
