import type { S3ListObjectsResponse, S3Stats } from "bun";
import { objectStoreArea } from "../_internal/object-store-area";
import { objectStoreBackend } from "../_internal/object-store-config";
import { downloadObjectRange } from "../_internal/object-store-download";
import { validateObjectKey as validateKey } from "../_internal/object-store-key";
import { type ObjectVerifyEntry, type ObjectVerifyOptions, verifyObjects } from "../_internal/object-store-verify";
import {
  assertObjectSize,
  assertWriteSize,
  copyObjectInStore,
  ObjectWriteError,
  writeObjectBytes,
  writeObjectStream,
} from "../_internal/object-store-write";
import {
  abortUpload,
  completeUpload,
  createUpload,
  deleteObject,
  headObject,
  MAX_PART_BYTES,
  openObjectRange,
  partSizeFor,
  readObjectRange,
  S3_MAX_PARTS,
  S3RequestFailure,
  uploadPart,
} from "../_internal/s3-multipart";
import { DEFAULT_STORAGE_BUCKET_ID, parseStorageBucketId, type StorageBucketId } from "../contracts/storage-buckets";
import { publicCloudOrigin } from "../shared/app-url";
import { awaitNetworkOperation } from "./network-transport";
import { get } from "./settings";
import { bulkRead, SettingUnreadableError } from "./settings/store";
import { listStorageBuckets } from "./storage-buckets/rows";

export type {
  ObjectVerifyEntry,
  ObjectVerifyFinding,
  ObjectVerifyOptions,
  ObjectVerifyResult,
} from "../_internal/object-store-verify";
export { ObjectWriteError, type ObjectWriteErrorCode, type ObjectWriteOutcome } from "../_internal/object-store-write";
export type ObjectVisibility = "private" | "public";
export type ObjectWriteData = string | ArrayBuffer | ArrayBufferView | Blob | Request | Response | ReadableStream<Uint8Array>;
/**
 * `maxBytes` lowers the budget of this call below `storage.max_object_bytes`, the operator's ceiling for every path;
 * it never raises it. Streamed data holds at most two parts and one chunk in memory, whatever its size. `signal` reaches
 * the source and the store.
 */
export type ObjectWriteOptions = { type?: string; signal?: AbortSignal; maxBytes?: number };
export type ObjectReadOptions = {
  signal?: AbortSignal;
  maxBytes?: number;
  /** Exactly these bytes, from the zero-based start up to (but excluding) endExclusive. */
  range?: { start: number; endExclusive: number };
};
/** `silentMs` is how long S3 may send no byte while the download waits for one. The default is 30 seconds. */
export type ObjectDownloadOptions = { range: { start: number; endExclusive: number }; signal?: AbortSignal; silentMs?: number };
export type ObjectCopyOptions = { signal?: AbortSignal; maxBytes?: number };
/** For GET, `fileName` makes the answer a download with that name and `type` sets its content type. */
export type ObjectPresignOptions = { method?: "GET" | "HEAD" | "DELETE"; expiresIn?: number; fileName?: string; type?: string };
export type ObjectListOptions = {
  prefix?: string;
  startAfter?: string;
  continuationToken?: string;
  maxKeys?: number;
};
export type ObjectListResult = Pick<S3ListObjectsResponse, "contents" | "isTruncated" | "nextContinuationToken">;

export interface ObjectStoreFile {
  readonly key: string;
  readonly size: Promise<number>;
  stat(options?: { signal?: AbortSignal }): Promise<S3Stats>;
  write(data: ObjectWriteData, options?: ObjectWriteOptions): Promise<number>;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
  stream(options?: ObjectReadOptions): ReadableStream<Uint8Array>;
  /**
   * An interval for a reader who may be slow or pause, such as a person who saves a file. It ends only when it is
   * complete, when the reader or `signal` ends it, or when S3 sends nothing for `silentMs`. It holds less than 4 MiB and,
   * while the reader pauses, no connection to S3.
   */
  download(options: ObjectDownloadOptions): ReadableStream<Uint8Array>;
  exists(): Promise<boolean>;
  delete(options?: { signal?: AbortSignal }): Promise<void>;
  copy(destinationKey: string, options?: ObjectCopyOptions): Promise<number>;
  presign(options?: ObjectPresignOptions): Promise<string>;
  /** Write this object in parts across separate calls, for example one browser request per part. */
  readonly upload: ObjectUpload;
  readonly url: Promise<string>;
}

/**
 * A resumable multipart write. The caller keeps the upload id and each part's ETag, sends parts 1–10,000 of at most
 * 64 MiB (all but the last at least 5 MiB), and ends with `complete` or `abort`. The object appears only on `complete`;
 * an upload that is never ended stays invisible until the operator's cleanup removes its parts.
 */
export type ObjectUpload = {
  start(options?: { type?: string; signal?: AbortSignal }): Promise<string>;
  part(uploadId: string, partNumber: number, bytes: Uint8Array, options?: { signal?: AbortSignal }): Promise<string>;
  /**
   * Deletes the object and fails with `storage_write_too_large` when it exceeds `maxBytes` (at most the installation
   * budget). A known total `size` above that budget is refused before the store joins the parts, and nothing is deleted.
   */
  complete(
    uploadId: string,
    parts: readonly { partNumber: number; etag: string }[],
    options?: { signal?: AbortSignal; maxBytes?: number; size?: number },
  ): Promise<number>;
  /**
   * `aborted` and `absent` prove that the upload takes no more parts and no `complete`; `unknown` does not. An object
   * from an earlier `complete` stays, so callers queue the key for deletion before `start`.
   */
  abort(uploadId: string): Promise<"aborted" | "absent" | "unknown">;
};

/** `text()` and `bytes()` hold the whole object in memory, so they read at most this much whatever the operator allows. */
export const MAX_IN_MEMORY_OBJECT_BYTES = 256 * 1024 ** 2;

/**
 * `Content-Disposition: attachment` with an ASCII `filename` for old clients and the exact UTF-8 name in `filename*`.
 * RFC 8187 allows only attr-chars unencoded, so `'()*`, which `encodeURIComponent` keeps, are encoded too.
 */
const attachment = (fileName: string): string => {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

/** A call may lower the operator's budget, never raise it. */
const callBudget = (requested: number | undefined, limit: number): number => {
  if (requested === undefined) return limit;
  if (!Number.isSafeInteger(requested) || requested < 1) throw new RangeError("maxBytes must be a positive whole number of bytes.");
  return Math.min(requested, limit);
};

/** Pull one chunk at a time, propagate cancellation and the caller's signal, and reject past the budget. */
const boundedStream = (
  source: () => Promise<ReadableStream<Uint8Array>>,
  limit: () => Promise<number>,
  signal?: AbortSignal,
  range?: { length: number; request: AbortController },
): ReadableStream<Uint8Array> => {
  let opened: Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>; limit: number }> | undefined;
  const open = () =>
    (opened ??= (async () => {
      signal?.throwIfAborted();
      const budget = await limit();
      return { reader: (await source()).getReader(), limit: budget };
    })());
  let size = 0;
  const close = async (reason: unknown) => {
    range?.request.abort(reason);
    const current = await opened?.catch(() => undefined);
    if (!current) return;
    await current.reader.cancel(reason).catch(() => {});
    current.reader.releaseLock();
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const current = signal ? await awaitNetworkOperation(open(), signal) : await open();
          const next = signal ? await awaitNetworkOperation(current.reader.read(), signal) : await current.reader.read();
          if (next.done) {
            if (range && size !== range.length) throw new RangeError("Incomplete object range.");
            current.reader.releaseLock();
            controller.close();
            return;
          }
          size += next.value.byteLength;
          assertObjectSize(size, current.limit);
          controller.enqueue(next.value);
        } catch (error) {
          await close(error);
          controller.error(error);
        }
      },
      cancel: close,
    },
    { highWaterMark: 0 },
  );
};

const assertRange = ({ start, endExclusive }: { start: number; endExclusive: number }) => {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endExclusive) || start < 0 || endExclusive <= start)
    throw new RangeError("An object range needs a nonnegative start and a larger exclusive end, both whole bytes.");
};

const never = new AbortController().signal;
/** One request of a multipart upload: a refusal proves nothing was written by it, a lost answer does not. */
const writeStep = async <T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> => {
  signal?.throwIfAborted();
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof S3RequestFailure)) throw error;
    throw new ObjectWriteError(
      error.answered ? "not_written" : "unknown",
      signal?.aborted ? "storage_write_aborted" : "storage_write_failed",
      {
        cause: signal?.aborted ? signal.reason : error,
      },
    );
  }
};

const file = (
  key: string,
  visibility: ObjectVisibility = "private",
  bucketId: StorageBucketId = DEFAULT_STORAGE_BUCKET_ID,
): ObjectStoreFile => {
  const backend = () => objectStoreBackend(bucketId);
  const prefix = objectStoreArea(visibility);
  validateKey(key, prefix);
  const path = prefix + key;
  const stream = (options: ObjectReadOptions = {}) => {
    const backendOnce = (() => {
      let pending: ReturnType<typeof backend> | undefined;
      return () => (pending ??= backend());
    })();
    if (options.range) {
      assertRange(options.range);
      const { start, endExclusive } = options.range;
      const request = new AbortController();
      const length = endExclusive - start;
      const signal = options.signal ? AbortSignal.any([options.signal, request.signal]) : request.signal;
      return boundedStream(
        async () => readObjectRange((await backendOnce()).config, path, start, endExclusive, signal),
        async () => {
          assertObjectSize(length, callBudget(options.maxBytes, (await backendOnce()).limit));
          return length;
        },
        signal,
        { request, length },
      );
    }
    return boundedStream(
      async () => (await backendOnce()).client.file(path).stream(),
      async () => callBudget(options.maxBytes, (await backendOnce()).limit),
      options.signal,
    );
  };
  return Object.freeze({
    key,
    get size() {
      return backend().then(({ client }) => client.size(path));
    },
    async stat({ signal }: { signal?: AbortSignal } = {}) {
      signal?.throwIfAborted();
      const { client, config } = await backend();
      // Bun's client has no abort option, so only a call without a signal goes through it.
      if (!signal) return client.stat(path);
      const found = await headObject(config, path, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        throw error;
      });
      if (!found) throw Object.assign(new Error("Object store object does not exist."), { code: "NoSuchKey" });
      const { size, etag, type = "", lastModified } = found;
      return { size, etag, type, lastModified };
    },
    async write(data: ObjectWriteData, options: ObjectWriteOptions = {}) {
      options.signal?.throwIfAborted();
      const { config, limit } = await backend();
      const maxBytes = callBudget(options.maxBytes, limit);
      const inheritedType =
        data instanceof Blob
          ? data.type
          : data instanceof Request || data instanceof Response
            ? data.headers.get("content-type")
            : undefined;
      const target = { type: options.type ?? (inheritedType || undefined), signal: options.signal };
      if (typeof data === "string" || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const view = typeof data === "string" ? new TextEncoder().encode(data) : ArrayBuffer.isView(data) ? data : new Uint8Array(data);
        assertWriteSize(view.byteLength, maxBytes);
        // fetch cannot send shared memory; copy only that case.
        const bytes =
          view.buffer instanceof ArrayBuffer
            ? new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
            : new Uint8Array(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        if (bytes.byteLength <= partSizeFor(maxBytes)) return writeObjectBytes(config, path, bytes, target);
        const whole = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        });
        return writeObjectStream(config, path, whole, { ...target, maxBytes });
      }
      if (data instanceof Blob) assertWriteSize(data.size, maxBytes);
      const source =
        data instanceof Blob
          ? data.stream()
          : data instanceof Request || data instanceof Response
            ? data.body
            : data instanceof ReadableStream
              ? data
              : undefined;
      if (source === undefined) throw new TypeError("Unsupported object data.");
      if (source === null) return writeObjectBytes(config, path, new Uint8Array(), target);
      return writeObjectStream(config, path, source, { ...target, maxBytes });
    },
    text: () => new Response(stream({ maxBytes: MAX_IN_MEMORY_OBJECT_BYTES })).text(),
    bytes: () => new Response(stream({ maxBytes: MAX_IN_MEMORY_OBJECT_BYTES })).bytes(),
    stream,
    download({ range, signal, silentMs = 30_000 }: ObjectDownloadOptions) {
      assertRange(range);
      // Asked for once, so that a long download needs the database only at its beginning.
      const connection = (() => {
        let pending: ReturnType<typeof backend> | undefined;
        return () => (pending ??= backend());
      })();
      return downloadObjectRange(
        async (part, etag, wanted) => {
          const { config, limit } = await connection();
          assertObjectSize(range.endExclusive - range.start, limit);
          return openObjectRange(config, path, { ...part, etag }, wanted);
        },
        range,
        { signal, silentMs },
      );
    },
    async exists() {
      return (await backend()).client.file(path).exists();
    },
    async delete({ signal }: { signal?: AbortSignal } = {}) {
      signal?.throwIfAborted();
      const { client, config } = await backend();
      if (!signal) return client.file(path).delete();
      await deleteObject(config, path, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        throw error;
      });
    },
    async copy(destinationKey: string, options: ObjectCopyOptions = {}) {
      validateKey(destinationKey, prefix);
      options.signal?.throwIfAborted();
      const { config, limit } = await backend();
      const maxBytes = callBudget(options.maxBytes, limit);
      const signal = options.signal ?? new AbortController().signal;
      const source = await headObject(config, path, signal).catch((error: unknown) => {
        throw error instanceof S3RequestFailure
          ? new ObjectWriteError("not_written", signal.aborted ? "storage_write_aborted" : "storage_write_failed", { cause: error })
          : error;
      });
      if (!source) throw Object.assign(new Error("Object store copy source does not exist."), { code: "NoSuchKey" });
      assertWriteSize(source.size, maxBytes);
      return copyObjectInStore(config, path, prefix + destinationKey, source, { signal: options.signal });
    },
    presign(options: ObjectPresignOptions = {}) {
      if (visibility !== "private") throw new Error("Use url for public objects.");
      const expiresIn = options.expiresIn ?? 300;
      const method = options.method ?? "GET";
      if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 900) throw new RangeError("Presign expiry must be 1–900 seconds.");
      if (!["GET", "HEAD", "DELETE"].includes(method))
        throw new TypeError("Presign supports GET, HEAD, and DELETE; upload through write().");
      if ((options.fileName !== undefined || options.type !== undefined) && method !== "GET")
        throw new TypeError("Only a GET presign names a download.");
      // A type without an attachment would let the store serve an uploaded type inline.
      if (options.type !== undefined && options.fileName === undefined) throw new TypeError("A presign type needs a fileName.");
      const download = {
        ...(options.fileName === undefined ? {} : { contentDisposition: attachment(options.fileName) }),
        ...(options.type === undefined ? {} : { type: options.type }),
      };
      return backend().then(({ client }) => client.file(path).presign({ method, expiresIn, ...download }));
    },
    upload: Object.freeze({
      async start(options: { type?: string; signal?: AbortSignal } = {}) {
        const { config } = await backend();
        return writeStep(options.signal, () => createUpload(config, path, options.type, options.signal ?? never));
      },
      async part(uploadId: string, partNumber: number, bytes: Uint8Array, options: { signal?: AbortSignal } = {}) {
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > S3_MAX_PARTS)
          throw new RangeError("Part number must be 1–10000.");
        if (bytes.byteLength > MAX_PART_BYTES) throw new RangeError(`A part holds at most ${MAX_PART_BYTES} bytes.`);
        const { config } = await backend();
        const owned =
          bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
        const part = await writeStep(options.signal, () => uploadPart(config, path, uploadId, partNumber, owned, options.signal ?? never));
        return part.etag;
      },
      async complete(
        uploadId: string,
        parts: readonly { partNumber: number; etag: string }[],
        options: { signal?: AbortSignal; maxBytes?: number; size?: number } = {},
      ) {
        if (
          parts.length < 1 ||
          parts.length > S3_MAX_PARTS ||
          parts.some((part, index) => index > 0 && part.partNumber <= parts[index - 1]!.partNumber)
        )
          throw new RangeError("Parts must be 1–10000 in ascending order.");
        const { config, limit } = await backend();
        const maxBytes = callBudget(options.maxBytes, limit);
        if (options.size !== undefined) assertWriteSize(options.size, maxBytes);
        await writeStep(options.signal, () => completeUpload(config, path, uploadId, parts, options.signal ?? never));
        const written = await headObject(config, path, options.signal ?? never);
        if (!written) throw new ObjectWriteError("unknown", "storage_write_failed", {});
        if (written.size > maxBytes) {
          await (await backend()).client.file(path).delete();
          assertWriteSize(written.size, maxBytes);
        }
        return written.size;
      },
      async abort(uploadId: string) {
        return abortUpload((await backend()).config, path, uploadId);
      },
    }),
    get url() {
      if (visibility !== "public") throw new Error("Private objects have no public URL.");
      return get<string>("app.url").then(
        (base) =>
          `${publicCloudOrigin(base)}/public/storage/${bucketId === DEFAULT_STORAGE_BUCKET_ID ? "" : `~${bucketId}/`}${path.slice("public/".length).split("/").map(encodeURIComponent).join("/")}`,
      );
    },
  });
};

/** App-bound S3 operations. Identity comes from app.start(), never from an API parameter. */
const list = async (
  options: ObjectListOptions = {},
  visibility: ObjectVisibility = "private",
  bucketId: StorageBucketId = DEFAULT_STORAGE_BUCKET_ID,
): Promise<ObjectListResult> => {
  const prefix = objectStoreArea(visibility);
  const relative = validateKey(options.prefix ?? "", prefix, true);
  const startAfter = options.startAfter === undefined ? undefined : prefix + validateKey(options.startAfter, prefix);
  const maxKeys = options.maxKeys ?? 1000;
  if (!Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > 1000) throw new RangeError("List maxKeys must be 1–1,000.");
  if (
    options.continuationToken !== undefined &&
    (typeof options.continuationToken !== "string" || options.continuationToken.length > 8192)
  ) {
    throw new TypeError("Invalid S3 continuation token.");
  }
  const { client } = await objectStoreBackend(bucketId);
  const result = await client.list({ prefix: prefix + relative, startAfter, maxKeys, continuationToken: options.continuationToken });
  const contents = result.contents?.flatMap((object) => {
    if (!object.key.startsWith(prefix + relative)) throw new Error("S3 returned an object outside the requested area.");
    try {
      return [{ ...object, key: validateKey(object.key.slice(prefix.length), prefix) }];
    } catch {
      // Console folder markers and externally written nonconforming names are
      // inaccessible through this API, but must not break paging for valid keys.
      return [];
    }
  });
  return { contents, isTruncated: result.isTruncated, nextContinuationToken: result.nextContinuationToken };
};

const untilAborted = <T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
};

const verify =
  (visibility: ObjectVisibility, id: StorageBucketId) =>
  (expected: Iterable<ObjectVerifyEntry> | AsyncIterable<ObjectVerifyEntry>, options: ObjectVerifyOptions = {}) => {
    validateKey(options.prefix ?? "", objectStoreArea(visibility), true);
    // Bun's S3 listing takes no signal, so an abort stops waiting for the page in flight.
    return verifyObjects(
      expected,
      (prefix, continuationToken) => untilAborted(list({ prefix, continuationToken }, visibility, id), options.signal),
      options,
    );
  };

const bucketStore = (id: StorageBucketId) =>
  Object.freeze({
    file: (key: string) => file(key, "private", id),
    list: (options?: ObjectListOptions) => list(options, "private", id),
    verify: verify("private", id),
    public: Object.freeze({
      file: (key: string) => file(key, "public", id),
      list: (options?: ObjectListOptions) => list(options, "public", id),
      verify: verify("public", id),
    }),
  });
const defaultStore = bucketStore(DEFAULT_STORAGE_BUCKET_ID);
/** An address that this process cannot read still means that the operator chose a bucket. */
const configured = async (): Promise<boolean> => {
  try {
    const values = await bulkRead(["storage.endpoint", "storage.bucket"], { strict: true });
    return [...values.values()].every(Boolean);
  } catch (error) {
    if (error instanceof SettingUnreadableError) return true;
    throw error;
  }
};
export const storage = Object.freeze({
  ...defaultStore,
  bucket(id: StorageBucketId) {
    const parsed = parseStorageBucketId(id);
    if (!parsed) throw Object.assign(new TypeError("Invalid storage bucket ID."), { code: "storage_bucket_invalid" });
    return parsed === DEFAULT_STORAGE_BUCKET_ID ? defaultStore : bucketStore(parsed);
  },
  buckets: listStorageBuckets,
  /**
   * Whether the operator connected the default bucket. Reads the cached settings and sends no request to the store, so
   * `true` does not mean that the store answers.
   */
  configured,
});
