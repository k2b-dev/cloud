import { awaitNetworkOperation } from "../services/network-transport";
import {
  abortUpload,
  completeUpload,
  copyObject,
  createUpload,
  partSizeFor,
  putObject,
  S3_MAX_COPY_OBJECT_BYTES,
  S3RequestFailure,
  type UploadedPart,
  uploadPart,
  uploadPartCopy,
} from "./s3-multipart";
import type { S3Bytes, S3Connection } from "./s3-request";

/** `not_written`: this attempt ended and never creates or changes the object. `unknown`: it may still have done so. */
export type ObjectWriteOutcome = "not_written" | "unknown";
export type ObjectWriteErrorCode = "storage_write_aborted" | "storage_write_failed" | "storage_write_too_large";

/**
 * A write that did not finish: it reached the store and failed or was aborted, or its data exceeded the byte budget at
 * any point. Invalid input and an already aborted signal throw unchanged, because nothing was sent.
 */
export class ObjectWriteError extends Error {
  constructor(
    readonly outcome: ObjectWriteOutcome,
    readonly code: ObjectWriteErrorCode,
    options: ErrorOptions,
  ) {
    const what = {
      storage_write_aborted: "was aborted",
      storage_write_failed: "failed",
      storage_write_too_large: "exceeds its byte budget",
    }[code];
    super(
      `Object store write ${what}; ${outcome === "not_written" ? "the object was not written" : "the object may have been written"}.`,
      options,
    );
    this.name = "ObjectWriteError";
  }
}

export const assertObjectSize = (size: number, limit: number): void => {
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) throw new RangeError(`Object exceeds the ${limit}-byte limit.`);
};
/** The one shape of a write over budget, before or during sending. */
export const assertWriteSize = (size: number, limit: number): void => {
  try {
    assertObjectSize(size, limit);
  } catch (error) {
    throw new ObjectWriteError("not_written", "storage_write_too_large", { cause: error });
  }
};

const never = new AbortController().signal;
const tooLarge = (error: unknown) => error instanceof ObjectWriteError && error.code === "storage_write_too_large";
const failed = (error: unknown, outcome: ObjectWriteOutcome, signal: AbortSignal) =>
  new ObjectWriteError(
    outcome,
    signal.aborted ? "storage_write_aborted" : tooLarge(error) ? "storage_write_too_large" : "storage_write_failed",
    {
      cause: signal.aborted ? signal.reason : error,
    },
  );
/** Only an answer from the store proves that a single request did not write. */
const singleRequestOutcome = (error: unknown): ObjectWriteOutcome =>
  error instanceof S3RequestFailure && error.answered ? "not_written" : "unknown";
/** A source that ignores cancellation must not hold up the end of the upload. */
const CANCEL_WAIT_MS = 5_000;

type Part = { bytes: S3Bytes; ended: boolean };
/**
 * Read up to one part. The first part collects its chunks and joins them at their exact size, so a small write holds
 * only its own bytes; later parts fill one buffer of `partBytes`. Memory holds at most two parts and one source chunk.
 */
export const partReader = (source: ReadableStream<Uint8Array>, partBytes: number, maxBytes: number) => {
  const reader = source.getReader();
  let carry: Uint8Array | undefined;
  let total = 0;
  let parts = 0;
  const read = async (signal: AbortSignal): Promise<Part> => {
    const first = parts++ === 0;
    const chunks: Uint8Array[] = [];
    let buffer: S3Bytes | undefined;
    let size = 0;
    const bytes = (): S3Bytes =>
      first ? new Uint8Array(Bun.concatArrayBuffers(chunks)) : buffer ? buffer.subarray(0, size) : new Uint8Array();
    for (;;) {
      if (carry) {
        const take = Math.min(carry.byteLength, partBytes - size);
        if (first) chunks.push(carry.subarray(0, take));
        else {
          buffer ??= new Uint8Array(partBytes);
          buffer.set(carry.subarray(0, take), size);
        }
        size += take;
        carry = take < carry.byteLength ? carry.subarray(take) : undefined;
      }
      if (size === partBytes) return { bytes: bytes(), ended: false };
      const next = await awaitNetworkOperation(reader.read(), signal);
      if (next.done) return { bytes: bytes(), ended: true };
      total += next.value.byteLength;
      assertWriteSize(total, maxBytes);
      carry = next.value;
    }
  };
  return {
    read,
    get total() {
      return total;
    },
    /** Cancel the source, waiting at most a few seconds for it. */
    async cancel(reason: unknown) {
      const cancelled = reader
        .cancel(reason)
        .catch(() => {})
        .then(() => reader.releaseLock());
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([cancelled, new Promise<void>((resolve) => (timer = setTimeout(resolve, CANCEL_WAIT_MS)))]);
      clearTimeout(timer);
    },
    release() {
      reader.releaseLock();
    },
  };
};

/**
 * Write one object from a stream with bounded memory. A source that fits one part is sent with a single PUT;
 * anything larger becomes a multipart upload, which never shows a partial object and which `abortUpload` can end
 * provably. The caller's signal reaches the source read and every store request; a failed part stops the read
 * at once, and a failed read stops the part.
 */
export const writeObjectStream = async (
  connection: S3Connection,
  path: string,
  source: ReadableStream<Uint8Array>,
  options: { type?: string; maxBytes: number; signal?: AbortSignal; partBytes?: number },
): Promise<number> => {
  const signal = options.signal ?? never;
  if (signal.aborted) {
    await source.cancel(signal.reason).catch(() => {});
    throw signal.reason;
  }
  const partBytes = options.partBytes ?? partSizeFor(options.maxBytes);
  const parts = partReader(source, partBytes, options.maxBytes);
  let first: Part;
  try {
    first = await parts.read(signal);
  } catch (error) {
    await parts.cancel(error);
    throw error;
  }
  if (first.ended) {
    parts.release();
    return writeObjectBytes(connection, path, first.bytes, { type: options.type, signal });
  }
  let uploadId: string;
  try {
    signal.throwIfAborted();
    uploadId = await createUpload(connection, path, options.type, signal);
  } catch (error) {
    await parts.cancel(error);
    // An unanswered start may have opened an upload nobody knows; it never becomes an object by itself.
    if (error instanceof S3RequestFailure) throw failed(error, "not_written", signal);
    throw error;
  }
  const local = new AbortController();
  const run = AbortSignal.any([signal, local.signal]);
  const stopOnFailure = <T>(work: Promise<T>) =>
    work.catch((error: unknown) => {
      local.abort(error);
      throw error;
    });
  let completionSent = false;
  try {
    const uploaded: UploadedPart[] = [];
    let current = first;
    for (let partNumber = 1; ; partNumber++) {
      const [sent, next] = await Promise.allSettled([
        stopOnFailure(uploadPart(connection, path, uploadId, partNumber, current.bytes, run)),
        current.ended ? Promise.resolve(undefined) : stopOnFailure(parts.read(run)),
      ]);
      // The first failure is the cause; the other side only stopped because of it.
      if (local.signal.aborted) throw local.signal.reason;
      if (sent.status === "rejected") throw sent.reason;
      if (next.status === "rejected") throw next.reason;
      uploaded.push(sent.value);
      if (!next.value || next.value.bytes.byteLength === 0) break;
      current = next.value;
    }
    signal.throwIfAborted();
    completionSent = true;
    await completeUpload(connection, path, uploadId, uploaded, signal);
    parts.release();
    return parts.total;
  } catch (error) {
    // End the upload first; the source gets a bounded wait alongside.
    const [end] = await Promise.all([abortUpload(connection, path, uploadId), parts.cancel(error)]);
    // Only completion or abort removes an upload. This attempt did not abort it, so a sent completion won the race.
    if (end === "absent" && completionSent) return parts.total;
    throw failed(error, end === "unknown" ? "unknown" : "not_written", signal);
  }
};

export const writeObjectBytes = async (
  connection: S3Connection,
  path: string,
  bytes: S3Bytes,
  options: { type?: string; signal?: AbortSignal },
): Promise<number> => {
  const signal = options.signal ?? never;
  signal.throwIfAborted();
  try {
    await putObject(connection, path, bytes, options.type, signal);
    return bytes.byteLength;
  } catch (error) {
    // A single PUT cannot be recalled once sent; without an answer, the store may still apply it.
    throw failed(error, singleRequestOutcome(error), signal);
  }
};

/**
 * Copy inside the store; bytes never pass through this process. Above 5 GiB the copy runs part by part. Every request
 * names the measured version (`etag`), so a source replaced meanwhile fails the copy with `not_written`.
 */
export const copyObjectInStore = async (
  connection: S3Connection,
  from: string,
  to: string,
  source: { size: number; type?: string; etag: string },
  options: { signal?: AbortSignal; partBytes?: number } = {},
): Promise<number> => {
  const signal = options.signal ?? never;
  signal.throwIfAborted();
  // `partBytes` is a test seam: it also lowers the single-request threshold, so tests reach the part copy.
  const partBytes = options.partBytes ?? Math.max(partSizeFor(source.size), 1024 ** 3);
  if (source.size <= (options.partBytes ?? S3_MAX_COPY_OBJECT_BYTES)) {
    try {
      await copyObject(connection, { path: from, etag: source.etag }, to, source.size, signal);
      return source.size;
    } catch (error) {
      throw failed(error, singleRequestOutcome(error), signal);
    }
  }
  let uploadId: string;
  try {
    uploadId = await createUpload(connection, to, source.type, signal);
  } catch (error) {
    throw failed(error, "not_written", signal);
  }
  let completionSent = false;
  try {
    const uploaded: UploadedPart[] = [];
    for (let start = 0, partNumber = 1; start < source.size; start += partBytes, partNumber++) {
      const end = Math.min(start + partBytes, source.size) - 1;
      uploaded.push(await uploadPartCopy(connection, to, uploadId, partNumber, { path: from, etag: source.etag, start, end }, signal));
    }
    signal.throwIfAborted();
    completionSent = true;
    await completeUpload(connection, to, uploadId, uploaded, signal);
    return source.size;
  } catch (error) {
    const end = await abortUpload(connection, to, uploadId);
    if (end === "absent" && completionSent) return source.size;
    throw failed(error, end === "unknown" ? "unknown" : "not_written", signal);
  }
};
