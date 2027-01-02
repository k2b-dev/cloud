import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, CapabilityFileMetadataSchema, type CapabilityStream } from "@k2b/cloud/contracts";
import { err, fail, isServiceError, ok } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { PAGE_MAX } from "../engine/page";
import { gridsActionReview } from "../integrity-review";
import { baseCaller, baseTransaction, requireBase } from "./access";
import { openEngine } from "./bases";
import { cleanFileName, maxFileBytes, readUpload, storeUploadedFile, type V2File } from "./files";
import { actorIdOf, ownActorIds, ownActorIdsSql, personIdOf } from "./people";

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
type Directory = { id: string; generation: number; object: string | null };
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
const callerOf = (context: CapabilityExecutionContext) => baseCaller(context.authority);
const changed = () => ({ code: "FILE_UPLOAD_CHANGED", message: "The base or its fields changed; prepare a new upload.", status: 409 });
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const receipt = (upload: Upload) => ({ data: { uploadId: upload.id, file: upload.file } });

/**
 * Base lock precedes upload lock. No connection or row lock is held while receiving bytes. An upload belongs to whose
 * rights apply: a person goes on in the browser with what a program of theirs began, and the other way round. They send the
 * request again with its idempotency key, and Core answers with a reference for that sign-in. Whoever goes on needs Write
 * here and now, and so does their sign-in.
 */
async function withBase<T>(
  context: CapabilityExecutionContext,
  run: (tx: SQL, base: Directory, upload?: Upload) => Promise<T>,
  uploadId?: string,
): Promise<T> {
  context.signal.throwIfAborted();
  const id = context.target?.id;
  if (!id || !z.uuid().safeParse(id).success) throw err.notFound("Base");
  return baseTransaction(async (tx) => {
    const [base] = await tx<Directory[]>`SELECT id, generation, object FROM grids.bases
      WHERE id=${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!base) throw err.notFound("Base");
    const [upload] = uploadId
      ? await tx<Upload[]>`SELECT * FROM grids.file_uploads
      WHERE id=${uploadId}::uuid AND base_id=${base.id}::uuid
        AND actor_id=ANY(${ownActorIdsSql(callerOf(context))}) FOR UPDATE`
      : [];
    const grant = await requireBase(base.id, callerOf(context), "write", tx);
    if (!grant) throw err.notFound("Base");
    if (!grant.id) throw err.forbidden("This needs Write.");
    return run(tx, { ...base, id: grant.id }, upload);
  });
}

async function engine(directory: Directory, input: { table: string; field: string }) {
  const opened = await openEngine(directory.id, directory.object ?? directory.id);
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
  uploadId: string,
  context: CapabilityExecutionContext,
  run: (upload: Upload, tx: SQL, directory: Directory) => Promise<T>,
): Promise<T> {
  if (!z.uuid().safeParse(uploadId).success) throw err.notFound("File upload");
  return withBase(
    context,
    async (tx, directory, upload) => {
      if (!upload) throw err.notFound("File upload");
      if (upload.expires_at.getTime() <= Date.now())
        throw { code: "FILE_UPLOAD_EXPIRED", message: "File upload expired; prepare a new upload.", status: 410 };
      if (upload.generation !== directory.generation) throw changed();
      context.signal.throwIfAborted();
      return run(upload, tx, directory);
    },
    uploadId,
  );
}

async function prepare(input: Input, context: CapabilityExecutionContext) {
  context = { ...context, target: context.target && { ...context.target } };
  try {
    return ok(
      await withBase(context, async (tx, directory) => {
        if (!context.idempotencyKey) throw err.badInput("An idempotency key is required");
        await sizeLimit(input.file.size);
        const name = cleanFileName(input.file.name ?? "file");
        if (!name) throw err.badInput("A file needs a name.");
        const { base } = await engine(directory, input);
        const target = { ...context.target, id: directory.id };
        const caller = callerOf(context);
        const own = await ownActorIds(caller, tx);
        // The first one stands for all: the person, or an account with rights of its own.
        const operation = digest(["file.upload", target, own[0], context.idempotencyKey]);
        // Rows from before name who acted and their subject, so any of them can have begun it. They live for a day.
        const person = personIdOf(context);
        const subjectOf = (id: string) => {
          if (person === undefined) return context.accessSubject;
          const [kind, account] = id.split(":");
          return { type: "user", userId: person, ...(kind === "account" ? {} : { delegatedByServiceAccountId: account }) };
        };
        const earlier = own.map((id) => digest(["file.upload", target, id, subjectOf(id), context.idempotencyKey]));
        const request = digest([input.table, input.field, input.file]);
        await tx`INSERT INTO grids.file_uploads
        (base_id,operation_key,request_hash,actor_id,subject,generation,schema_version,table_name,field_name,name,media_type,size_bytes,expires_at)
        SELECT ${directory.id}::uuid,${operation},${request},${actorIdOf(caller)},${JSON.stringify(context.accessSubject)}::text::jsonb,
          ${directory.generation},${base.schema.version},${input.table},${input.field},${name},${input.file.mediaType},${input.file.size}::bigint,
          now()+${KEEP_MS}*interval '1 millisecond'
        WHERE NOT EXISTS (SELECT 1 FROM grids.file_uploads WHERE operation_key=ANY(${tx.array(earlier, "text")}))
        ON CONFLICT(operation_key) DO NOTHING`;
        const [upload] = await tx<Upload[]>`SELECT * FROM grids.file_uploads
          WHERE operation_key=${operation} OR operation_key=ANY(${tx.array(earlier, "text")})
          ORDER BY operation_key=${operation} DESC, actor_id=${actorIdOf(caller)} DESC, expires_at, id LIMIT 1 FOR UPDATE`;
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
    context = { ...context, target: context.target && { ...context.target } };
    try {
      const uploadId = descriptor.id;
      const upload = await withUpload(uploadId, context, async (current) => current);
      if (upload.file) {
        await body.cancel();
        return receipt(upload);
      }
      if (upload.aborted) throw err.conflict("File upload was cancelled; prepare a new upload.");
      const limit = await sizeLimit(Number(upload.size_bytes));
      const read = await readUpload(body, Math.min(limit, Number(upload.size_bytes)), context.signal);
      if (!read.ok) throw read.error.code === "FILE_TOO_LARGE" ? err.badInput("The file did not match its declared size.") : read.error;
      if (read.data.bytes.byteLength !== Number(upload.size_bytes)) throw err.badInput("The file did not match its declared size.");
      const target = await withUpload(uploadId, context, async (current, _tx, directory) => {
        if (current.file) return { state: "completed", upload: current } as const;
        if (current.aborted) throw err.conflict("File upload was cancelled; prepare a new upload.");
        const maxBytes = Math.min(await sizeLimit(Number(current.size_bytes)), Number(current.size_bytes));
        const { base } = await engine(directory, { table: current.table_name, field: current.field_name });
        if (base.schema.version !== current.schema_version) throw changed();
        return { state: "open", upload: current, base, id: directory.id, maxBytes } as const;
      });
      if (target.state === "completed") return receipt(target.upload);
      // Storage and its retryable claim run without a Postgres transaction or base row lock.
      const saved = await storeUploadedFile(
        target.id,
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
      return await withUpload(uploadId, context, async (current, tx, directory) => {
        if (current.file) return receipt(current);
        if (current.aborted) throw err.conflict("File upload was cancelled; prepare a new upload.");
        await sizeLimit(Number(current.size_bytes));
        const { base } = await engine(directory, { table: current.table_name, field: current.field_name });
        if (base.schema.version !== current.schema_version) throw changed();
        if (!saved.ok) throw saved.error;
        // A crash before this commit is safe: retry stores/deduplicates the same bytes and grants the normal claim.
        // A final refusal leaves unreferenced bytes to the existing file sweep.
        await tx`UPDATE grids.file_uploads SET file=${JSON.stringify(saved.data)}::text::jsonb WHERE id=${current.id}::uuid`;
        return receipt({ ...current, file: saved.data });
      });
    } catch (error) {
      await body.cancel().catch(() => undefined);
      throw error;
    }
  },
  status: (descriptor: CapabilityStream, context: CapabilityExecutionContext) =>
    withUpload(descriptor.id, context, async (upload) =>
      upload.file
        ? { state: "completed" as const, result: receipt(upload) }
        : { state: upload.aborted ? ("aborted" as const) : ("open" as const) },
    ),
  abort: (descriptor: CapabilityStream, context: CapabilityExecutionContext) =>
    withUpload(descriptor.id, context, async (upload, tx) => {
      if (!upload.file) await tx`UPDATE grids.file_uploads SET aborted=true WHERE id=${upload.id}::uuid`;
    }),
};

export const v2FileActions = {
  "file.upload": {
    title: "Upload a file to a Grids base",
    description:
      "Upload binary content and return a FileRef for a Grids attachment. Pass the reference to record.create/update/finalize to save it in a record. Requires Write. Reuse the idempotency key and check stream status after a lost reply. The installation's grids.max_file_size_mb applies.",
    target: "base",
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
            const { label } = await engine(directory, input);
            return gridsActionReview(
              context,
              context.locale?.startsWith("de") ? `Datei für ${label} hochladen` : `Upload a file for ${label}`,
              input,
              `v2:${directory.id}:${input.table}`,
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
  const removed = await sql`DELETE FROM grids.file_uploads WHERE id IN
    (SELECT id FROM grids.file_uploads WHERE expires_at<=${now} ORDER BY expires_at,id LIMIT ${PAGE_MAX} FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  return removed.length;
}
