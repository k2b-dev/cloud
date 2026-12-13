import { afterEach, describe, expect, test } from "bun:test";
import { copyObjectInStore, ObjectWriteError, partReader, writeObjectBytes, writeObjectStream } from "./object-store-write";
import { abortUpload, DEFAULT_PART_BYTES, MAX_PART_BYTES, MAX_STREAMED_OBJECT_BYTES, partSizeFor } from "./s3-multipart";

const MiB = 1024 ** 2;
/** The ETag every source object in the fake store has; a copy naming another one is refused. */
const CURRENT = '"current"';
type Hook = (request: Request, url: URL) => Promise<Response | undefined> | Response | undefined;

/** A minimal S3: single PUT, multipart, CopyObject and UploadPartCopy, with hooks to delay or replace answers. */
const fakeStore = (onPartStored?: (part: number) => Promise<void>) => {
  const objects = new Map<string, Uint8Array>();
  const uploads = new Map<string, Map<number, Uint8Array>>();
  const log: string[] = [];
  let next = 0;
  const hooks: Hook[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = decodeURIComponent(url.pathname);
      const uploadId = url.searchParams.get("uploadId");
      const kind = url.searchParams.has("uploads")
        ? "create"
        : url.searchParams.has("partNumber")
          ? request.headers.has("x-amz-copy-source")
            ? `part-copy ${url.searchParams.get("partNumber")} ${request.headers.get("x-amz-copy-source-range")}`
            : `part ${url.searchParams.get("partNumber")}`
          : uploadId && request.method === "POST"
            ? "complete"
            : uploadId && request.method === "DELETE"
              ? "abort"
              : request.headers.has("x-amz-copy-source")
                ? "copy"
                : request.method.toLowerCase();
      log.push(kind);
      if (!request.headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 ")) return new Response(null, { status: 403 });
      for (const hook of hooks) {
        const answer = await hook(request, url);
        if (answer) return answer;
      }
      const body = new Uint8Array(await request.arrayBuffer());
      const stale = () =>
        new Response("<Error><Code>PreconditionFailed</Code></Error>", { status: 412, headers: { "content-type": "application/xml" } });
      if (request.headers.has("x-amz-copy-source") && request.headers.get("x-amz-copy-source-if-match") !== CURRENT) return stale();
      const noUpload = () =>
        new Response("<Error><Code>NoSuchUpload</Code></Error>", { status: 404, headers: { "content-type": "application/xml" } });
      if (kind === "create") {
        const id = `upload-${++next}`;
        uploads.set(id, new Map());
        return new Response(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
      }
      if (kind.startsWith("part-copy")) {
        const parts = uploads.get(uploadId!);
        if (!parts) return noUpload();
        const source = objects.get(decodeURIComponent(request.headers.get("x-amz-copy-source")!));
        const [start, end] = request.headers.get("x-amz-copy-source-range")!.slice(6).split("-").map(Number) as [number, number];
        parts.set(Number(url.searchParams.get("partNumber")), source!.slice(start, end + 1));
        return new Response(`<CopyPartResult><ETag>"copy-${url.searchParams.get("partNumber")}"</ETag></CopyPartResult>`);
      }
      if (kind.startsWith("part")) {
        const parts = uploads.get(uploadId!);
        if (!parts) return noUpload();
        const part = Number(url.searchParams.get("partNumber"));
        parts.set(part, body);
        await onPartStored?.(part);
        return new Response(null, { headers: { etag: `"part-${part}"` } });
      }
      if (kind === "complete") {
        const parts = uploads.get(uploadId!);
        if (!parts) return noUpload();
        const numbers = [...new TextDecoder().decode(body).matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((match) => Number(match[1]));
        objects.set(path, Buffer.concat(numbers.map((number) => parts.get(number)!)));
        uploads.delete(uploadId!);
        return new Response("<CompleteMultipartUploadResult><ETag>&quot;done-2&quot;</ETag></CompleteMultipartUploadResult>");
      }
      if (kind === "abort") return uploads.delete(uploadId!) ? new Response(null, { status: 204 }) : noUpload();
      if (kind === "copy") {
        const source = objects.get(decodeURIComponent(request.headers.get("x-amz-copy-source")!));
        if (!source) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
        objects.set(path, source.slice());
        return new Response('<CopyObjectResult><ETag>"copy"</ETag></CopyObjectResult>');
      }
      if (kind === "put") {
        objects.set(path, body);
        return new Response(null, { headers: { etag: '"put"' } });
      }
      return new Response(null, { status: 400 });
    },
  });
  const connection = {
    endpoint: server.url.origin,
    bucket: "cloud-test",
    region: "garage",
    access_key_id: "test-access",
    secret_access_key: "test-secret",
  };
  return {
    connection,
    objects,
    uploads,
    log,
    hooks,
    stop: () => server.stop(true),
  };
};

let store: ReturnType<typeof fakeStore> | undefined;
afterEach(async () => {
  await store?.stop();
  store = undefined;
});

/** A source of `total` bytes in 64 KiB chunks that records how far it was read and whether it was cancelled. */
const countingSource = (total: number) => {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= total) return controller.close();
      const size = Math.min(64 * 1024, total - state.pulled);
      const chunk = new Uint8Array(size);
      for (let index = 0; index < size; index++) chunk[index] = (state.pulled + index) % 251;
      state.pulled += size;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
};
const expected = (total: number) => Uint8Array.from({ length: total }, (_, index) => index % 251);

describe("part sizing", () => {
  test("fits the budget into 10,000 parts and never goes below 8 MiB", () => {
    expect(partSizeFor(32 * MiB)).toBe(DEFAULT_PART_BYTES);
    expect(partSizeFor(10 * 1024 ** 3)).toBe(DEFAULT_PART_BYTES);
    expect(partSizeFor(200 * 1024 ** 3)).toBe(21 * MiB);
    expect(partSizeFor(MAX_STREAMED_OBJECT_BYTES)).toBe(MAX_PART_BYTES);
  });
});

describe("streamed object writes", () => {
  test("a source that fits one part is a single PUT", async () => {
    store = fakeStore();
    const source = countingSource(100_000);
    expect(await writeObjectStream(store.connection, "private/app/a.bin", source.stream, { maxBytes: 64 * MiB })).toBe(100_000);
    expect(store.log).toEqual(["put"]);
    expect(store.objects.get("/cloud-test/private/app/a.bin")).toEqual(expected(100_000));
  });

  test("a small write holds only its own bytes, not a whole part buffer", async () => {
    const never = new AbortController().signal;
    const small = partReader(countingSource(100_000).stream, DEFAULT_PART_BYTES, 64 * MiB);
    const part = await small.read(never);
    expect(part).toMatchObject({ ended: true });
    expect(part.bytes.byteLength).toBe(100_000);
    expect(part.bytes.buffer.byteLength).toBe(100_000);
    expect(part.bytes).toEqual(expected(100_000));
    // The first part of a larger write is exact as well; later parts fill one part buffer.
    const large = partReader(countingSource(DEFAULT_PART_BYTES + 10).stream, DEFAULT_PART_BYTES, 64 * MiB);
    const first = await large.read(never);
    expect([first.ended, first.bytes.buffer.byteLength]).toEqual([false, DEFAULT_PART_BYTES]);
    const last = await large.read(never);
    expect([last.ended, last.bytes.byteLength]).toEqual([true, 10]);
    expect(Array.from(last.bytes)).toEqual(Array.from(expected(DEFAULT_PART_BYTES + 10).subarray(DEFAULT_PART_BYTES)));
  });

  test("two parts can be in flight, with bounded reads and completion in source order", async () => {
    const total = 3 * DEFAULT_PART_BYTES + 12_345;
    const source = countingSource(total);
    const second = Promise.withResolvers<void>();
    let pulled = 0;
    store = fakeStore(async (part) => {
      if (part === 1) await second.promise;
      if (part === 2) {
        pulled = source.state.pulled;
        second.resolve();
      }
    });
    try {
      const size = await writeObjectStream(store.connection, "private/app/big.bin", source.stream, {
        maxBytes: 64 * MiB,
        signal: AbortSignal.timeout(3_000),
      });
      expect(size).toBe(total);
      expect(pulled).toBeLessThanOrEqual(2 * DEFAULT_PART_BYTES + 64 * 1024);
      expect(store.log[0]).toBe("create");
      expect(store.log.slice(1, -1).sort()).toEqual(["part 1", "part 2", "part 3", "part 4"]);
      expect(store.log.at(-1)).toBe("complete");
      expect(store.objects.get("/cloud-test/private/app/big.bin")).toEqual(expected(total));
    } finally {
      second.resolve();
    }
  });

  test("a rejected second part interrupts the first request before aborting the upload", async () => {
    store = fakeStore();
    const first = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    store.hooks.push(async (_request, url) => {
      const part = url.searchParams.get("partNumber");
      if (part === "1") {
        first.resolve();
        await release.promise;
        return new Response(null, { status: 503 });
      }
      if (part === "2") {
        await first.promise;
        return new Response(null, { status: 403 });
      }
    });
    const source = countingSource(4 * DEFAULT_PART_BYTES);
    try {
      await expect(
        writeObjectStream(store.connection, "private/app/denied.bin", source.stream, {
          maxBytes: 64 * MiB,
          signal: AbortSignal.timeout(3_000),
        }),
      ).rejects.toMatchObject({ outcome: "not_written", code: "storage_write_failed", cause: { status: 403 } });
      expect(store.log.at(-1)).toBe("abort");
      expect(store.log).not.toContain("complete");
      expect(store.uploads.size).toBe(0);
      expect(source.state.cancelled).toBe(true);
    } finally {
      release.resolve();
    }
  });

  test("an aborted signal before the start sends nothing", async () => {
    store = fakeStore();
    const caller = new AbortController();
    caller.abort(new Error("request closed"));
    const source = countingSource(10);
    await expect(
      writeObjectStream(store.connection, "private/app/x", source.stream, { maxBytes: 64, signal: caller.signal }),
    ).rejects.toThrow("request closed");
    await expect(writeObjectBytes(store.connection, "private/app/x", new Uint8Array(1), { signal: caller.signal })).rejects.toThrow(
      "request closed",
    );
    expect(store.log).toEqual([]);
    expect(source.state.cancelled).toBe(true);
  });

  test("an abort during the upload cancels the source, ends the upload and proves nothing was written", async () => {
    store = fakeStore();
    const caller = new AbortController();
    store.hooks.push((_request, url) => {
      if (url.searchParams.get("partNumber") !== "2") return;
      caller.abort(new Error("request closed"));
      return new Promise<Response>(() => {});
    });
    // Longer than what is read before the abort, so the source is still open to be cancelled.
    const source = countingSource(6 * DEFAULT_PART_BYTES);
    const error = await writeObjectStream(store.connection, "private/app/cut.bin", source.stream, {
      maxBytes: 64 * MiB,
      signal: caller.signal,
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ObjectWriteError);
    expect(error).toMatchObject({ outcome: "not_written", code: "storage_write_aborted" });
    expect((error as Error).cause).toEqual(new Error("request closed"));
    expect(store.log.at(-1)).toBe("abort");
    expect(store.log).not.toContain("complete");
    expect(store.uploads.size).toBe(0);
    expect(store.objects.size).toBe(0);
    expect(source.state.cancelled).toBe(true);
  });

  test("a completion that wins against an abort is a successful write", async () => {
    store = fakeStore();
    const caller = new AbortController();
    let completed: (() => void) | undefined;
    store.hooks.push(async (request, url) => {
      if (request.method !== "POST" || !url.searchParams.has("uploadId")) return;
      // The store applies the completion, but its answer never arrives before the caller gives up.
      const parts = store!.uploads.get(url.searchParams.get("uploadId")!)!;
      const ordered = [...parts.keys()].sort((a, b) => a - b).map((number) => parts.get(number)!);
      store!.objects.set(decodeURIComponent(url.pathname), Buffer.concat(ordered));
      store!.uploads.delete(url.searchParams.get("uploadId")!);
      caller.abort(new Error("request closed"));
      await new Promise<void>((resolve) => {
        completed = resolve;
      });
      return new Response("<CompleteMultipartUploadResult/>");
    });
    const total = DEFAULT_PART_BYTES + 10;
    const written = await writeObjectStream(store.connection, "private/app/race.bin", countingSource(total).stream, {
      maxBytes: 64 * MiB,
      signal: caller.signal,
    });
    completed?.();
    expect(written).toBe(total);
    expect(store.log.slice(-2)).toEqual(["complete", "abort"]);
    expect(store.objects.get("/cloud-test/private/app/race.bin")).toEqual(expected(total));
  });

  test("an unconfirmed end is reported as unknown after the bounded abort attempts", async () => {
    store = fakeStore();
    store.hooks.push((request, url) => {
      if (url.searchParams.get("partNumber") === "2") return new Response(null, { status: 503 });
      if (request.method === "DELETE") return new Response(null, { status: 500 });
    });
    const error = await writeObjectStream(store.connection, "private/app/lost.bin", countingSource(2 * DEFAULT_PART_BYTES).stream, {
      maxBytes: 64 * MiB,
    }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ outcome: "unknown", code: "storage_write_failed" });
    expect(store.log.filter((entry) => entry === "abort")).toHaveLength(3);
  }, 15_000);

  test("a source past the budget ends the started upload without an object", async () => {
    store = fakeStore();
    const source = countingSource(DEFAULT_PART_BYTES + 2 * MiB);
    const error = await writeObjectStream(store.connection, "private/app/large.bin", source.stream, {
      maxBytes: DEFAULT_PART_BYTES + MiB,
    }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ outcome: "not_written", code: "storage_write_too_large" });
    expect((error as Error).cause).toMatchObject({ code: "storage_write_too_large" });
    expect(store.log.at(-1)).toBe("abort");
    expect(store.objects.size).toBe(0);
    expect(source.state.cancelled).toBe(true);
  });

  test("a source past the budget within its first part has the same error shape and sends nothing", async () => {
    store = fakeStore();
    const source = countingSource(2 * MiB);
    const error = await writeObjectStream(store.connection, "private/app/small.bin", source.stream, { maxBytes: MiB }).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ObjectWriteError);
    expect(error).toMatchObject({ outcome: "not_written", code: "storage_write_too_large" });
    expect((error as Error).cause).toBeInstanceOf(RangeError);
    expect(store.log).toEqual([]);
    expect(source.state.cancelled).toBe(true);
  });

  test("a failed part stops a slow source read at once and ends the upload", async () => {
    store = fakeStore();
    store.hooks.push((_request, url) => {
      if (url.searchParams.get("partNumber") === "1") return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    });
    let cancelled = false;
    let pulled = 0;
    // One full part, then a read that never delivers: only cancellation ends it.
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= DEFAULT_PART_BYTES) return new Promise<void>(() => {});
        pulled += MiB;
        controller.enqueue(new Uint8Array(MiB));
      },
      cancel() {
        cancelled = true;
      },
    });
    const started = performance.now();
    const error = await writeObjectStream(store.connection, "private/app/denied.bin", source, { maxBytes: 64 * MiB }).catch(
      (reason: unknown) => reason,
    );
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(error).toMatchObject({ outcome: "not_written", code: "storage_write_failed" });
    expect((error as Error).cause).toMatchObject({ name: "S3RequestFailure", status: 403 });
    expect(store.log.slice(-2)).toEqual(["part 1", "abort"]);
    expect(cancelled).toBe(true);
  });

  test("a source that ignores cancellation does not hold back the end of the upload", async () => {
    store = fakeStore();
    store.hooks.push((_request, url) => {
      if (url.searchParams.get("partNumber") === "2") return new Response("<Error><Code>InternalError</Code></Error>", { status: 500 });
    });
    let pulled = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 2 * DEFAULT_PART_BYTES) return new Promise<void>(() => {});
        pulled += MiB;
        controller.enqueue(new Uint8Array(MiB));
      },
      cancel: () => new Promise<void>(() => {}),
    });
    const error = await writeObjectStream(store.connection, "private/app/stuck.bin", source, { maxBytes: 64 * MiB }).catch(
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({ outcome: "not_written", code: "storage_write_failed" });
    expect(store.log.at(-1)).toBe("abort");
    expect(store.uploads.size).toBe(0);
  }, 15_000);

  test("a single PUT knows its outcome only from an answer", async () => {
    store = fakeStore();
    store.hooks.push(() => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }));
    await expect(writeObjectBytes(store.connection, "private/app/a", new Uint8Array(3), {})).rejects.toMatchObject({
      outcome: "not_written",
      code: "storage_write_failed",
    });
    store.hooks.length = 0;
    const caller = new AbortController();
    store.hooks.push(() => {
      caller.abort(new Error("request closed"));
      return new Promise<Response>(() => {});
    });
    await expect(writeObjectBytes(store.connection, "private/app/a", new Uint8Array(3), { signal: caller.signal })).rejects.toMatchObject({
      outcome: "unknown",
      code: "storage_write_aborted",
    });
  });

  test("a confirmed end is final: the store refuses every later part of that upload", async () => {
    store = fakeStore();
    store.uploads.set("upload-x", new Map());
    expect(await abortUpload(store.connection, "private/app/x", "upload-x")).toBe("aborted");
    expect(await abortUpload(store.connection, "private/app/x", "upload-x")).toBe("absent");
    const late = await fetch(`${store.connection.endpoint}/cloud-test/private/app/x?partNumber=1&uploadId=upload-x`, {
      method: "PUT",
      body: "late",
      headers: { authorization: "AWS4-HMAC-SHA256 test" },
    });
    expect(late.status).toBe(404);
    expect(store.objects.size).toBe(0);
  });
});

describe("copies inside the store", () => {
  test("copy uses one CopyObject request and never reads the bytes", async () => {
    store = fakeStore();
    store.objects.set("/cloud-test/private/app/source.bin", expected(1000));
    expect(await copyObjectInStore(store.connection, "private/app/source.bin", "private/app/copy.bin", { size: 1000, etag: CURRENT })).toBe(
      1000,
    );
    expect(store.log).toEqual(["copy"]);
    expect(store.objects.get("/cloud-test/private/app/copy.bin")).toEqual(expected(1000));
  });

  test("a source replaced after it was measured fails the copy without writing", async () => {
    store = fakeStore();
    store.objects.set("/cloud-test/private/app/source.bin", expected(25));
    const stale = { size: 25, etag: '"measured-earlier"' };
    await expect(copyObjectInStore(store.connection, "private/app/source.bin", "private/app/one.bin", stale)).rejects.toMatchObject({
      outcome: "not_written",
      code: "storage_write_failed",
    });
    await expect(
      copyObjectInStore(store.connection, "private/app/source.bin", "private/app/parts.bin", stale, { partBytes: 10 }),
    ).rejects.toMatchObject({ outcome: "not_written", code: "storage_write_failed" });
    expect(store.log.slice(-2)).toEqual(["part-copy 1 bytes=0-9", "abort"]);
    expect([...store.objects.keys()]).toEqual(["/cloud-test/private/app/source.bin"]);
  });

  test("an object above the single-copy limit copies part by part with byte ranges", async () => {
    store = fakeStore();
    store.objects.set("/cloud-test/private/app/source.bin", expected(25));
    expect(
      await copyObjectInStore(
        store.connection,
        "private/app/source.bin",
        "private/app/copy.bin",
        { size: 25, etag: CURRENT },
        { partBytes: 10 },
      ),
    ).toBe(25);
    expect(store.log).toEqual(["create", "part-copy 1 bytes=0-9", "part-copy 2 bytes=10-19", "part-copy 3 bytes=20-24", "complete"]);
    expect(store.objects.get("/cloud-test/private/app/copy.bin")).toEqual(expected(25));
  });
});
