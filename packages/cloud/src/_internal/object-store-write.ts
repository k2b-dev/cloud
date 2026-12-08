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

/**
 * A write that reached the object store and did not finish. Errors before the first store request (invalid input,
 * size budget, an already aborted signal) are thrown unchanged, because nothing was sent.
 */
export class ObjectWriteError extends Error {
  readonly code: "storage_write_aborted" | "storage_write_failed";
  constructor(
    readonly outcome: ObjectWriteOutcome,
    aborted: boolean,
    options: ErrorOptions,
  ) {
    super(
      `Object store write ${aborted ? "was aborted" : "failed"}; ${outcome === "not_written" ? "the object was not written" : "the object may have been written"}.`,
      options,
    );
    this.name = "ObjectWriteError";
    this.code = aborted ? "storage_write_aborted" : "storage_write_failed";
  }
}

export const assertObjectSize = (size: number, limit: number): void => {
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) throw new RangeError(`Object exceeds the ${limit}-byte limit.`);
};

const never = new AbortController().signal;
const failed = (error: unknown, outcome: ObjectWriteOutcome, signal: AbortSignal) =>
  new ObjectWriteError(outcome, signal.aborted, { cause: signal.aborted ? signal.reason : error });
/** Only an answer from the store proves that a single request did not write. */
const singleRequestOutcome = (error: unknown): ObjectWriteOutcome =>
  error instanceof S3RequestFailure && error.answered ? "not_written" : "unknown";

type Part = { bytes: S3Bytes; ended: boolean };
/** Read up to one part, holding at most one part plus one source chunk in memory. */
const partReader = (source: ReadableStream<Uint8Array>, partBytes: number, maxBytes: number, signal: AbortSignal) => {
  const reader = source.getReader();
  let carry: Uint8Array | undefined;
  let total = 0;
  const read = async (): Promise<Part> => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      if (carry) {
        // Views, not copies: a large in-memory source is split without copying it again.
        const take = Math.min(carry.byteLength, partBytes - size);
        chunks.push(carry.subarray(0, take));
        size += take;
        carry = take < carry.byteLength ? carry.subarray(take) : undefined;
      }
      if (size === partBytes) return { bytes: Buffer.concat(chunks, size), ended: false };
      const next = await awaitNetworkOperation(reader.read(), signal);
      if (next.done) return { bytes: Buffer.concat(chunks, size), ended: true };
      total += next.value.byteLength;
      assertObjectSize(total, maxBytes);
      carry = next.value;
    }
  };
  return {
    read,
    get total() {
      return total;
    },
    async cancel(reason: unknown) {
      await reader.cancel(reason).catch(() => {});
      reader.releaseLock();
    },
    release() {
      reader.releaseLock();
    },
  };
};

/**
 * Write one object from a stream with bounded memory. A source that fits one part is sent with a single PUT;
 * anything larger becomes a multipart upload, which never shows a partial object and which `abortUpload` can end
 * provably. The caller's signal reaches the source read and every store request.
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
  const parts = partReader(source, partBytes, options.maxBytes, signal);
  let first: Part;
  try {
    first = await parts.read();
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
  let completionSent = false;
  try {
    const uploaded: UploadedPart[] = [];
    let current = first;
    for (let partNumber = 1; ; partNumber++) {
      const [sent, next] = await Promise.allSettled([
        uploadPart(connection, path, uploadId, partNumber, current.bytes, signal),
        current.ended ? Promise.resolve(undefined) : parts.read(),
      ]);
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
    await parts.cancel(error);
    const end = await abortUpload(connection, path, uploadId);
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

/** Copy inside the store; bytes never pass through this process. Above 5 GiB the copy runs part by part. */
export const copyObjectInStore = async (
  connection: S3Connection,
  from: string,
  to: string,
  source: { size: number; type?: string },
  options: { signal?: AbortSignal; partBytes?: number } = {},
): Promise<number> => {
  const signal = options.signal ?? never;
  signal.throwIfAborted();
  // `partBytes` is a test seam: it also lowers the single-request threshold, so tests reach the part copy.
  const partBytes = options.partBytes ?? Math.max(partSizeFor(source.size), 1024 ** 3);
  if (source.size <= (options.partBytes ?? S3_MAX_COPY_OBJECT_BYTES)) {
    try {
      await copyObject(connection, from, to, source.size, signal);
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
      uploaded.push(await uploadPartCopy(connection, to, uploadId, partNumber, { path: from, start, end }, signal));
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
