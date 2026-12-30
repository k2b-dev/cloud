import { readS3Answer, type S3Bytes, type S3Connection, s3ErrorCode, s3ObjectPath, s3Request, xmlValue } from "./s3-request";

const MiB = 1024 ** 2;
/** S3 contract: every part but the last has at least 5 MiB, one upload has at most 10,000 parts. */
export const S3_MIN_PART_BYTES = 5 * MiB;
export const S3_MAX_PARTS = 10_000;
/** A single CopyObject copies at most 5 GiB; larger objects copy part by part on the server. */
export const S3_MAX_COPY_OBJECT_BYTES = 5 * 1024 ** 3;
/** Part size when the object is small enough; S3 tooling commonly uses 8 MiB. */
export const DEFAULT_PART_BYTES = 8 * MiB;
/** Memory budget of one part. A streamed write holds at most two parts, including requests in flight. */
export const MAX_PART_BYTES = 64 * MiB;
/** Largest object a streamed write accepts: 10,000 parts of the part budget (625 GiB). */
export const MAX_STREAMED_OBJECT_BYTES = S3_MAX_PARTS * MAX_PART_BYTES;

/** The smallest whole-MiB part size that fits `maxBytes` into 10,000 parts, at least the default part. */
export const partSizeFor = (maxBytes: number): number => Math.max(DEFAULT_PART_BYTES, Math.ceil(maxBytes / S3_MAX_PARTS / MiB) * MiB);

// Control answers are small. Data requests get a size-proportional budget at the slowest supported
// uplink (64 KiB/s, the same floor Files uses for browser uploads), so a stalled store cannot hold a write forever.
const CONTROL_DEADLINE_MS = 60_000;
const MIN_BYTES_PER_SECOND = 64 * 1024;
/** Extra time to move `bytes` at `rate` bytes per second. */
const transfer = (bytes: number, rate = MIN_BYTES_PER_SECOND) => Math.ceil((bytes / rate) * 1000);
// Copies stay inside the store; budget them at 1 MiB/s, far below any disk.
const STORE_BYTES_PER_SECOND = MiB;

/** What Bun's S3 client calls the errors of a connection that `fetch` reports with the names of the system. */
const CONNECTION_CODES: Record<string, string> = {
  ECONNREFUSED: "ConnectionRefused",
  ENOTFOUND: "DNSResolveFailed",
  ECONNRESET: "ConnectionClosed",
  EPROTO: "TLSHandshakeFailed",
};

/** A request that got an answer (`answered`) proves the store refused it; without an answer the effect is unknown. */
export class S3RequestFailure extends Error {
  constructor(
    readonly operation: string,
    readonly status: number | undefined,
    readonly s3Code: string | undefined,
    options?: ErrorOptions,
  ) {
    // Fixed text only: S3 messages can echo keys or signed URLs.
    super(`Object store ${operation} failed${status ? ` (${status}${s3Code ? ` ${s3Code}` : ""})` : ""}.`, options);
    this.name = "S3RequestFailure";
  }
  get answered(): boolean {
    return this.status !== undefined;
  }
  /** The `code` that Bun's S3 client gives the same failure, so that callers of `storage` meet one set of codes. */
  get code(): string {
    if (this.s3Code) return this.s3Code;
    const { cause } = this;
    if (this.answered || !(cause instanceof Error) || !("code" in cause)) return "UnknownError";
    const code = String(cause.code);
    return CONNECTION_CODES[code] ?? code;
  }
}

const send = async (
  connection: S3Connection,
  operation: string,
  input: Parameters<typeof s3Request>[1],
): Promise<{ response: Response; xml: string }> => {
  let response: Response;
  try {
    response = await s3Request(connection, input);
  } catch (error) {
    throw new S3RequestFailure(operation, undefined, undefined, { cause: error });
  }
  let xml: string;
  try {
    xml = await readS3Answer(response);
  } catch (error) {
    // A 2xx whose answer could not be read does not prove the outcome.
    throw new S3RequestFailure(operation, response.ok ? undefined : response.status, undefined, { cause: error });
  }
  const code = s3ErrorCode(xml);
  if (!response.ok || code) throw new S3RequestFailure(operation, response.status, code);
  return { response, xml };
};
const within = (signal: AbortSignal, extraMs = 0) => AbortSignal.any([signal, AbortSignal.timeout(CONTROL_DEADLINE_MS + extraMs)]);
const contentType = (type: string | undefined): Record<string, string> => (type ? { "content-type": type } : {});

export const putObject = async (connection: S3Connection, path: string, body: S3Bytes, type: string | undefined, signal: AbortSignal) => {
  await send(connection, "upload", {
    method: "PUT",
    key: path,
    body,
    headers: contentType(type),
    signal: within(signal, transfer(body.byteLength)),
  });
};

export const createUpload = async (connection: S3Connection, path: string, type: string | undefined, signal: AbortSignal) => {
  const { xml } = await send(connection, "upload start", {
    method: "POST",
    key: path,
    query: { uploads: "" },
    headers: contentType(type),
    signal: within(signal),
  });
  const uploadId = xmlValue(xml, "UploadId");
  if (!uploadId) throw new S3RequestFailure("upload start", 200, "MissingUploadId");
  return uploadId;
};

export type UploadedPart = { partNumber: number; etag: string };
export const uploadPart = async (
  connection: S3Connection,
  path: string,
  uploadId: string,
  partNumber: number,
  body: S3Bytes,
  signal: AbortSignal,
): Promise<UploadedPart> => {
  const { response } = await send(connection, "part upload", {
    method: "PUT",
    key: path,
    query: { partNumber: String(partNumber), uploadId },
    body,
    signal: within(signal, transfer(body.byteLength)),
  });
  const etag = response.headers.get("etag");
  if (!etag) throw new S3RequestFailure("part upload", response.status, "MissingETag");
  return { partNumber, etag };
};

export const uploadPartCopy = async (
  connection: S3Connection,
  path: string,
  uploadId: string,
  partNumber: number,
  source: { path: string; etag: string; start: number; end: number },
  signal: AbortSignal,
): Promise<UploadedPart> => {
  const { xml } = await send(connection, "part copy", {
    method: "PUT",
    key: path,
    query: { partNumber: String(partNumber), uploadId },
    headers: {
      "x-amz-copy-source": s3ObjectPath(connection, source.path),
      // Every part comes from the version that was measured; a replaced source answers 412.
      "x-amz-copy-source-if-match": source.etag,
      "x-amz-copy-source-range": `bytes=${source.start}-${source.end}`,
    },
    signal: within(signal, transfer(source.end - source.start + 1, STORE_BYTES_PER_SECOND)),
  });
  const etag = xmlValue(xml, "ETag");
  if (!etag) throw new S3RequestFailure("part copy", 200, "MissingETag");
  return { partNumber, etag };
};

export const completeUpload = async (
  connection: S3Connection,
  path: string,
  uploadId: string,
  parts: readonly UploadedPart[],
  signal: AbortSignal,
) => {
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const body = new TextEncoder().encode(
    `<CompleteMultipartUpload>${parts.map((part) => `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${escape(part.etag)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`,
  );
  // Assembling a large upload takes the store a while; allow 10 ms per part (100 s for 10,000 parts).
  await send(connection, "upload completion", {
    method: "POST",
    key: path,
    query: { uploadId },
    body,
    headers: { "content-type": "application/xml" },
    signal: within(signal, parts.length * 10),
  });
};

export type UploadEnd = "aborted" | "absent" | "unknown";
const ABORT_ATTEMPTS = 3;
const ABORT_ATTEMPT_MS = 10_000;
/**
 * End an upload. `aborted`: the store dropped it, so it can never complete. `absent`: the store no longer knows it,
 * because it already completed or someone else aborted it. `unknown`: no attempt got an answer within the budget.
 * Runs on its own bounded budget, independent of the caller's signal, because it is the cleanup after that signal.
 */
export const abortUpload = async (connection: S3Connection, path: string, uploadId: string, wait = Bun.sleep): Promise<UploadEnd> => {
  for (let attempt = 1; attempt <= ABORT_ATTEMPTS; attempt++) {
    try {
      await send(connection, "upload abort", {
        method: "DELETE",
        key: path,
        query: { uploadId },
        signal: AbortSignal.timeout(ABORT_ATTEMPT_MS),
      });
      return "aborted";
    } catch (error) {
      if (error instanceof S3RequestFailure && (error.status === 404 || error.s3Code === "NoSuchUpload")) return "absent";
      if (attempt < ABORT_ATTEMPTS) await wait(attempt * 1000);
    }
  }
  return "unknown";
};

export const copyObject = async (
  connection: S3Connection,
  from: { path: string; etag: string },
  to: string,
  size: number,
  signal: AbortSignal,
) => {
  await send(connection, "copy", {
    method: "PUT",
    key: to,
    headers: { "x-amz-copy-source": s3ObjectPath(connection, from.path), "x-amz-copy-source-if-match": from.etag },
    // The store copies inside one request; budget it like moving those bytes inside the store.
    signal: within(signal, transfer(size, STORE_BYTES_PER_SECOND)),
  });
};

export const headObject = async (connection: S3Connection, path: string, signal: AbortSignal) => {
  let response: Response;
  try {
    response = await s3Request(connection, { method: "HEAD", key: path, signal: within(signal) });
  } catch (error) {
    throw new S3RequestFailure("lookup", undefined, undefined, { cause: error });
  }
  await response.body?.cancel();
  if (response.status === 404) return null;
  if (!response.ok) throw new S3RequestFailure("lookup", response.status, undefined);
  const etag = response.headers.get("etag");
  if (!etag) throw new S3RequestFailure("lookup", response.status, "MissingETag");
  return {
    size: Number(response.headers.get("content-length")),
    type: response.headers.get("content-type") ?? undefined,
    etag,
    lastModified: new Date(response.headers.get("last-modified") ?? Number.NaN),
  };
};

export const deleteObject = async (connection: S3Connection, path: string, signal: AbortSignal) => {
  await send(connection, "delete", { method: "DELETE", key: path, signal: within(signal) });
};

/**
 * One interval of an object, with the ETag of the answer. With `etag`, only from the object that has it. A partial read
 * must not silently turn into a full download or a shorter interval. Only `signal` limits its time.
 */
export async function openObjectRange(
  connection: S3Connection,
  path: string,
  { start, endExclusive, etag }: { start: number; endExclusive: number; etag?: string },
  signal: AbortSignal,
) {
  const length = endExclusive - start;
  const interval = `${start}-${endExclusive - 1}`;
  let response: Response;
  try {
    response = await s3Request(connection, {
      method: "GET",
      key: path,
      signal,
      headers: { range: `bytes=${interval}`, "accept-encoding": "identity", ...(etag === undefined ? {} : { "if-match": etag }) },
    });
  } catch (error) {
    throw new S3RequestFailure("range read", undefined, undefined, { cause: error });
  }
  const range = /^bytes (\d+-\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
  const total = Number(range?.[2]);
  const contentLength = response.headers.get("content-length");
  if (
    response.status !== 206 ||
    !response.body ||
    range?.[1] !== interval ||
    !Number.isSafeInteger(total) ||
    total < endExclusive ||
    (contentLength !== null && contentLength !== String(length))
  ) {
    await response.body?.cancel();
    throw new S3RequestFailure("range read", response.status, "InvalidRangeResponse");
  }
  return { body: response.body, etag: response.headers.get("etag") };
}

/** The same as one stream, with a limit for the whole time it may take. */
export const readObjectRange = async (
  connection: S3Connection,
  path: string,
  start: number,
  endExclusive: number,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> => {
  try {
    return (await openObjectRange(connection, path, { start, endExclusive }, within(signal, transfer(endExclusive - start)))).body;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
};
