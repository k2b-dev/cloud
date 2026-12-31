import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { S3Client } from "bun";
import { objectStoreBackend, testObjectStoreConnection } from "../_internal/object-store-config";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../_internal/process-identity";
import { DEFAULT_STORAGE_BUCKET_ID, StorageBucketIdSchema } from "../contracts/storage-buckets";
import { MAX_IN_MEMORY_OBJECT_BYTES, storage } from "./object-store";
import * as settingsStore from "./settings/store";

const defaults = {
  "storage.endpoint": "http://127.0.0.1:1",
  "storage.bucket": "cloud-test",
  "storage.access_key_id": "test-access",
  "storage.secret_access_key": "test-secret",
  "storage.region": "garage",
  "storage.max_object_bytes": 32,
  "app.url": "https://cloud.example.test",
};
let config: Record<string, unknown>;
let restoreSettings: () => void;
let previousId: string | undefined;
beforeEach(() => {
  config = { ...defaults };
  const spy = spyOn(settingsStore, "readStates").mockImplementation(
    async (keys) => new Map(keys.map((key) => [key, { stored: "readable" as const, value: config[key] }])),
  );
  const readSpy = spyOn(settingsStore, "readKey").mockImplementation(async (key) => config[key]);
  restoreSettings = () => {
    spy.mockRestore();
    readSpy.mockRestore();
  };
  previousId = getProcessApplicationId();
  clearProcessApplicationId();
  bindProcessApplicationId("inventory");
});
afterEach(() => {
  restoreSettings();
  clearProcessApplicationId();
  if (previousId) bindProcessApplicationId(previousId);
});

const malicious = [
  "",
  ".",
  "..",
  "../secret",
  "../../../secret.txt",
  "x/../secret",
  "x/./secret",
  "x/..",
  "x/.",
  "/secret",
  "//host/secret",
  "x//secret",
  "x/",
  "x///y",
  "\\secret",
  "x\\..\\secret",
  "x/..\\secret",
  "%2e%2e/secret",
  "%2E%2E/secret",
  ".%2e/secret",
  "%2e./secret",
  "%2fsecret",
  "x%2F..%2Fsecret",
  "%5c..%5csecret",
  "%252e%252e%252fsecret",
  "%25%32%65",
  "%00secret",
  "100%.txt",
  "x\0y",
  "x\ny",
  "x\ry",
  "x\ty",
  "x\u007fy",
  "x\u0085y",
  "x\u202ey",
  "x\u200by",
  "x\ud800y",
  "cafe\u0301.txt",
  "a/" + "x".repeat(1024),
  "界".repeat(342),
];

describe("object-store key boundary", () => {
  test("bucket handles validate synchronously, share the default objects and produce stable URLs without I/O", async () => {
    expect(storage.bucket(DEFAULT_STORAGE_BUCKET_ID).file).toBe(storage.file);
    expect(storage.bucket(DEFAULT_STORAGE_BUCKET_ID).public).toBe(storage.public);
    for (const value of ["invalid", null, 42]) {
      try {
        Reflect.apply(storage.bucket, storage, [value]);
        throw new Error("Accepted an invalid ID");
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
        expect(error).toMatchObject({ code: "storage_bucket_invalid" });
      }
    }
    const id = StorageBucketIdSchema.parse("12345678-1234-1234-1234-123456789012");
    expect(await storage.bucket(id).public.file("café/a?b.png").url).toBe(
      `https://cloud.example.test/public/storage/~${id}/inventory/caf%C3%A9/a%3Fb.png`,
    );
    expect(await storage.bucket(DEFAULT_STORAGE_BUCKET_ID).public.file("a.png").url).toBe(await storage.public.file("a.png").url);
  });
  test.each(malicious)("rejects key %j before issuing an S3 request", (key) => {
    expect(() => storage.file(key)).toThrow();
    expect(() => storage.public.file(key)).toThrow();
  });
  test.each(malicious.filter((key) => key !== "" && !key.endsWith("/")))("rejects list prefix %j", async (prefix) => {
    await expect(storage.list({ prefix })).rejects.toThrow();
  });
  test.each(malicious)("rejects copy target and startAfter %j", async (key) => {
    await expect(storage.file("valid.txt").copy(key)).rejects.toThrow();
    await expect(storage.list({ startAfter: key })).rejects.toThrow();
  });
  test("accepts literal Unicode, punctuation, and the full S3 UTF-8 byte boundary", () => {
    for (const key of ["café/界.txt", "a..b/.hidden", "a?b#c", "a:b", "space name.txt"]) {
      expect(storage.file(key).key).toBe(key);
    }
    const prefixBytes = Buffer.byteLength("private/inventory/");
    expect(storage.file("x".repeat(1024 - prefixBytes)).key.length).toBe(1024 - prefixBytes);
    expect(() => storage.file("x".repeat(1025 - prefixBytes))).toThrow("1,024");
  });
  test("two apps in one declared package resolve to the same area", async () => {
    clearProcessApplicationId();
    bindProcessApplicationId("orders", [], "shop");
    const first = new URL(await storage.file("document.pdf").presign()).pathname;
    clearProcessApplicationId();
    bindProcessApplicationId("stock", [], "shop");
    expect(new URL(await storage.file("document.pdf").presign()).pathname).toBe(first);
    expect(first).toBe("/cloud-test/private/shop/document.pdf");
    expect(() => storage.public.file("photo.png").presign()).toThrow("url");
  });
  test("requires a started application and validates even internal app identifiers", () => {
    clearProcessApplicationId();
    expect(() => storage.file("file")).toThrow("Start the application");
    bindProcessApplicationId("../other");
    expect(() => storage.file("file")).toThrow("application package");
  });
  test("rejects extra signing methods and bounds expiry", async () => {
    const file = storage.file("file");
    for (const expiresIn of [0, -1, 901, NaN, Infinity, 1.5]) expect(() => file.presign({ expiresIn })).toThrow();
    // A JavaScript caller is not restricted by TypeScript's option types.
    const options = JSON.parse('{"method":"PUT","bucket":"other"}');
    expect(() => file.presign(options)).toThrow("upload through write");
    const url = new URL(await file.presign());
    expect(url.pathname).toBe("/cloud-test/private/inventory/file");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(new URL(await file.presign({ expiresIn: 900 })).searchParams.get("X-Amz-Expires")).toBe("900");
    const injected = JSON.parse(
      '{"endpoint":"http://other.test","bucket":"other","accessKeyId":"other","secretAccessKey":"other","acl":"public-read"}',
    );
    const signed = new URL(await file.presign(injected));
    expect(signed.origin).toBe("http://127.0.0.1:1");
    expect(signed.pathname).toStartWith("/cloud-test/private/inventory/");
    expect(signed.searchParams.get("X-Amz-Credential")).toStartWith("test-access/");
  });
  test("a GET presign names the download as RFC 8187 asks, and a type needs that name", async () => {
    const file = storage.file("file");
    const url = new URL(await file.presign({ fileName: `Max's "Plan" (v2)*ä.txt`, type: "text/plain" }));
    expect(url.searchParams.get("response-content-disposition")).toBe(
      `attachment; filename="Max's _Plan_ (v2)*_.txt"; filename*=UTF-8''Max%27s%20%22Plan%22%20%28v2%29%2A%C3%A4.txt`,
    );
    expect(url.searchParams.get("response-content-type")).toBe("text/plain");
    expect(() => file.presign({ type: "text/html" })).toThrow("fileName");
    expect(() => file.presign({ method: "HEAD", fileName: "a.txt" })).toThrow("GET");
  });
  test("bounds known and streamed upload sizes before contacting S3 and cancels overload", async () => {
    const file = storage.file("file");
    for (const data of ["界".repeat(11), new Uint8Array(33), new ArrayBuffer(33), new Blob([new Uint8Array(33)])]) {
      await expect(file.write(data)).rejects.toMatchObject({ code: "storage_write_too_large", outcome: "not_written" });
    }
    let cancelled = false;
    const data = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(17));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(file.write(new Response(data))).rejects.toMatchObject({ code: "storage_write_too_large", outcome: "not_written" });
    expect(cancelled).toBe(true);
  });
  test("a range is one bounded GET and refuses a full, displaced, short or overlong answer", async () => {
    const calls: (string | null)[] = [];
    let status = 206;
    let range = "bytes 7-9/10";
    let body = "789";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        calls.push(request.headers.get("range"));
        return new Response(body, { status, headers: { "content-range": range } });
      },
    });
    config["storage.endpoint"] = server.url.origin;
    const file = storage.file("object.bin");
    const read = (maxBytes = 3) => new Response(file.stream({ range: { start: 7, endExclusive: 10 }, maxBytes })).text();
    try {
      for (const [start, endExclusive] of [
        [-1, 3],
        [0, 0],
        [1, 0],
        [0, 1.5],
        [0, Infinity],
      ] as const)
        expect(() => file.stream({ range: { start, endExclusive } })).toThrow(RangeError);
      await expect(read(2)).rejects.toThrow("2-byte");
      await expect(new Response(file.stream({ range: { start: 0, endExclusive: 33 } })).bytes()).rejects.toThrow("32-byte");
      expect(calls).toEqual([]);
      expect(await read()).toBe("789");
      expect(calls).toEqual(["bytes=7-9"]);
      status = 200;
      await expect(read()).rejects.toThrow("InvalidRangeResponse");
      status = 206;
      for (range of ["bytes 6-8/10", "bytes 7-9/*", "bytes 7-9/9", ""]) await expect(read()).rejects.toThrow("InvalidRangeResponse");
      range = "bytes 7-9/10";
      for (body of ["78", "7890"]) await expect(read()).rejects.toThrow("InvalidRangeResponse");
      const request = new AbortController();
      const stream = file.stream({ range: { start: 7, endExclusive: 10 }, signal: request.signal });
      request.abort(new Error("cancelled"));
      await expect(new Response(stream).bytes()).rejects.toThrow("cancelled");
      expect(calls).toHaveLength(8);
    } finally {
      await server.stop(true);
    }
  });
  test("returns a stable installation URL only for public objects", async () => {
    expect(() => storage.file("document.pdf").url).toThrow("Private");
    const file = storage.public.file("café/a?b#c.png");
    expect(await file.url).toBe("https://cloud.example.test/public/storage/inventory/caf%C3%A9/a%3Fb%23c.png");
    expect(await file.url).toBe(await file.url);
    expect(Object.isFrozen(file)).toBe(true);
    expect(Object.keys(file)).not.toContain("client");
    config["app.url"] = "https://cloud2.example.test/";
    expect(await file.url).toStartWith("https://cloud2.example.test/public/storage/");
  });
  test("applies saved configuration changes to existing file handles without restart", async () => {
    const file = storage.file("document.pdf");
    expect(new URL(await file.presign()).pathname).toBe("/cloud-test/private/inventory/document.pdf");
    config["storage.bucket"] = "other-test";
    config["storage.access_key_id"] = "rotated-access";
    config["storage.endpoint"] = "http://127.0.0.1:2";
    const rotated = new URL(await file.presign());
    expect(rotated.origin).toBe("http://127.0.0.1:2");
    expect(rotated.pathname).toBe("/other-test/private/inventory/document.pdf");
    expect(rotated.searchParams.get("X-Amz-Credential")).toStartWith("rotated-access/");
    config["storage.secret_access_key"] = "";
    await expect(file.presign()).rejects.toThrow("Storage is not configured");
  });
  test("Bun signing and WHATWG URL parsing normalize literal parent segments; the wrapper rejects them", () => {
    const client = new S3Client({
      endpoint: defaults["storage.endpoint"],
      bucket: defaults["storage.bucket"],
      accessKeyId: defaults["storage.access_key_id"],
      secretAccessKey: defaults["storage.secret_access_key"],
      region: "us-east-1",
    });
    const traversal = "inventory/../other/secret.txt";
    expect(new URL(client.file(traversal).presign()).pathname).toBe("/cloud-test/other/secret.txt");
    expect(new URL("http://example.test/packages/inventory/%2e%2e/other").pathname).toBe("/packages/other");
    expect(() => storage.file("../../other/private/secret.txt").presign()).toThrow();
  });
});

describe("object-store transport boundary", () => {
  test("forces relative prefixes and pagination even when a JavaScript caller supplies transport overrides", async () => {
    let query: URL | undefined;
    let responseKey = "private/inventory/folder/item.txt";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        query = new URL(request.url);
        return new Response(
          `<?xml version="1.0"?><ListBucketResult><Name>cloud-test</Name><Prefix>private/inventory/folder/</Prefix><KeyCount>1</KeyCount><MaxKeys>2</MaxKeys><IsTruncated>false</IsTruncated><Contents><Key>${responseKey}</Key><Size>4</Size><ETag>"etag"</ETag></Contents></ListBucketResult>`,
          { headers: { "content-type": "application/xml" } },
        );
      },
    });
    config["storage.endpoint"] = server.url.origin;
    try {
      const options = {
        prefix: "folder/",
        startAfter: "folder/before.txt",
        maxKeys: 2,
        continuationToken: "opaque-token",
        bucket: "foreign",
        endpoint: "http://foreign.test",
        delimiter: "/",
        encodingType: "url",
      };
      const result = await storage.list(options);
      expect(query?.pathname).toBe("/cloud-test/");
      expect(query?.searchParams.get("prefix")).toBe("private/inventory/folder/");
      expect(query?.searchParams.get("start-after")).toBe("private/inventory/folder/before.txt");
      expect(query?.searchParams.get("continuation-token")).toBe("opaque-token");
      expect(query?.searchParams.get("max-keys")).toBe("2");
      expect(query?.searchParams.has("delimiter")).toBe(false);
      expect(query?.searchParams.has("encoding-type")).toBe(false);
      expect(result.contents?.map((item) => item.key)).toEqual(["folder/item.txt"]);
      for (const bad of ["other/item.txt", "private/inventory/elsewhere.txt"]) {
        responseKey = bad;
        await expect(storage.list({ prefix: "folder/" })).rejects.toThrow();
      }
    } finally {
      await server.stop(true);
    }
  });
  test("list skips nonconforming external keys without losing the page token", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken>${["folder/", "100%.pdf", "x/../secret", "valid.pdf"].map((key) => `<Contents><Key>private/inventory/${key}</Key><Size>1</Size></Contents>`).join("")}</ListBucketResult>`,
          { headers: { "content-type": "application/xml" } },
        ),
    });
    config["storage.endpoint"] = server.url.origin;
    try {
      const result = await storage.list();
      expect(result.contents?.map((item) => item.key)).toEqual(["valid.pdf"]);
      expect(result.nextContinuationToken).toBe("next");
    } finally {
      await server.stop(true);
    }
  });
  test("stat and size use HEAD; writes ignore credential and ACL overrides; streamed reads have a byte budget", async () => {
    const requests: { method: string; path: string; acl: string | null; body: string }[] = [];
    const contentTypes: (string | null)[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        contentTypes.push(request.headers.get("content-type"));
        requests.push({
          method: request.method,
          path: new URL(request.url).pathname,
          acl: request.headers.get("x-amz-acl"),
          body: await request.text(),
        });
        if (request.method === "HEAD")
          return new Response(null, {
            headers: {
              "content-length": "4",
              "content-type": "text/plain",
              etag: '"etag"',
              "last-modified": "Wed, 28 Oct 2026 12:00:00 GMT",
            },
          });
        if (request.method === "PUT" || request.method === "DELETE") return new Response(null, { headers: { etag: '"etag"' } });
        return new Response("x".repeat(33));
      },
    });
    config["storage.endpoint"] = server.url.origin;
    try {
      const file = storage.file("safe.txt");
      expect(await file.size).toBe(4);
      expect((await file.stat()).size).toBe(4);
      expect(requests.map((request) => request.method)).toEqual(["HEAD", "HEAD"]);
      const options = {
        type: "text/plain",
        bucket: "foreign",
        endpoint: "http://foreign.test",
        acl: "public-read",
        secretAccessKey: "foreign",
      };
      expect(await file.write("safe", options)).toBe(4);
      expect(requests.at(-1)).toEqual({ method: "PUT", path: "/cloud-test/private/inventory/safe.txt", acl: null, body: "safe" });
      await file.write(new Blob(["safe"], { type: "image/png" }));
      expect(contentTypes.at(-1)).toBe("image/png");
      await file.write(new Response("safe", { headers: { "content-type": "image/webp" } }));
      expect(contentTypes.at(-1)).toBe("image/webp");
      await file.write(new Blob(["safe"], { type: "image/png" }), { type: "text/plain" });
      expect(contentTypes.at(-1)).toStartWith("text/plain");
      await expect(file.bytes()).rejects.toThrow("32-byte");
      await expect(file.text()).rejects.toThrow("32-byte");
      await expect(new Response(file.stream()).bytes()).rejects.toThrow("32-byte");
      await file.delete();
      expect(requests.at(-1)?.path).toBe("/cloud-test/private/inventory/safe.txt");
      expect(requests.at(-1)?.method).toBe("DELETE");
    } finally {
      await server.stop(true);
    }
  });
});

describe("object-store call budgets and cancellation", () => {
  test("a signal ends the request of stat and delete, and not only the wait for it", async () => {
    // Accepts every connection and never answers.
    const open = new Map<Socket, string>();
    const asked: (() => void)[] = [];
    const silent = createServer((socket) => {
      open.set(socket, "");
      socket.on("error", () => {});
      socket.on("close", () => open.delete(socket));
      socket.once("data", (data) => {
        open.set(socket, data.toString("latin1").split(" ", 1)[0]!);
        asked.shift()?.();
      });
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const address = silent.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    config["storage.endpoint"] = `http://127.0.0.1:${address.port}`;
    const file = storage.file("silent.txt");
    try {
      for (const [method, run] of [
        ["HEAD", (signal: AbortSignal) => file.stat({ signal })],
        ["DELETE", (signal: AbortSignal) => file.delete({ signal })],
      ] as const) {
        const abort = new AbortController();
        const arrived = new Promise<void>((resolve) => asked.push(resolve));
        const outcome = run(abort.signal).then(
          () => "answered",
          (error: unknown) => error,
        );
        await arrived;
        expect([...open.values()]).toEqual([method]);
        const closed = new Promise<void>((resolve) => [...open.keys()][0]!.once("close", () => resolve()));
        const reason = new Error("too long");
        abort.abort(reason);
        expect(await outcome).toBe(reason);
        await closed;
        expect(open.size).toBe(0);
        // A signal that is over already sends nothing.
        await expect(run(abort.signal)).rejects.toBe(reason);
        expect(open.size).toBe(0);
      }
    } finally {
      for (const socket of open.keys()) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  test.each(["stat", "delete"] as const)("%s fails with the same code with a signal as without one", async (operation) => {
    let answer: { status: number; code: string } | "nothing" = "nothing";
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => {
        if (answer === "nothing") return socket.destroy();
        const xml = operation === "stat" ? "" : `<Error><Code>${answer.code}</Code><Message>Refused</Message></Error>`;
        socket.end(`HTTP/1.1 ${answer.status} Refused\r\nContent-Length: ${xml.length}\r\nConnection: close\r\n\r\n${xml}`);
      });
    });
    const port = await new Promise<number>((resolve, reject) =>
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("Missing port"));
      }),
    );
    config["storage.endpoint"] = `http://127.0.0.1:${port}`;
    const file = storage.file("refused.txt");
    const codes = async () => {
      const found: unknown[] = [];
      for (const options of [undefined, { signal: new AbortController().signal }])
        found.push(
          await file[operation](options).then(
            () => "no error",
            (error: { code?: unknown }) => error.code,
          ),
        );
      return found;
    };
    const both = (code: string) => [code, code];
    // The answer to a HEAD has no body, so the store cannot say more than its status there.
    const named = (code: string, status: string) => both(operation === "stat" ? status : code);
    try {
      answer = { status: 403, code: "InvalidAccessKeyId" };
      expect(await codes()).toEqual(named("InvalidAccessKeyId", "UnknownError"));
      answer = { status: 404, code: "NoSuchBucket" };
      expect(await codes()).toEqual(named("NoSuchBucket", "NoSuchKey"));
      answer = { status: 503, code: "SlowDown" };
      expect(await codes()).toEqual(named("SlowDown", "UnknownError"));
      answer = "nothing";
      expect(await codes()).toEqual(both("ConnectionClosed"));
      // The address says https, and the store speaks plain HTTP.
      answer = { status: 400, code: "BadRequest" };
      config["storage.endpoint"] = `https://127.0.0.1:${port}`;
      expect(await codes()).toEqual(both("TLSHandshakeFailed"));
      config["storage.endpoint"] = `http://127.0.0.1:${port}`;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // Nobody listens there any more.
    expect(await codes()).toEqual(both("ConnectionRefused"));
  });

  test("a call may lower the operator budget and never raise it", async () => {
    const bodies: number[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.method === "PUT") {
          bodies.push((await request.arrayBuffer()).byteLength);
          return new Response(null, { headers: { etag: '"etag"' } });
        }
        return new Response("x".repeat(40));
      },
    });
    config["storage.endpoint"] = server.url.origin;
    try {
      const file = storage.file("big.bin");
      const source = () => new Blob([new Uint8Array(40)]).stream();
      // The operator budget (32 bytes here) is the ceiling: a call can lower it, never raise it.
      for (const options of [{}, { maxBytes: 64 }])
        await expect(file.write(source(), options)).rejects.toMatchObject({ code: "storage_write_too_large", outcome: "not_written" });
      await expect(file.write("x".repeat(20), { maxBytes: 10 })).rejects.toMatchObject({ code: "storage_write_too_large" });
      expect(await file.write("x".repeat(20), { maxBytes: 64 })).toBe(20);
      expect(bodies).toEqual([20]);
      for (const maxBytes of [0, 1.5]) await expect(file.write("x", { maxBytes })).rejects.toThrow("maxBytes");
      await expect(new Response(file.stream()).bytes()).rejects.toThrow("32-byte");
      await expect(new Response(file.stream({ maxBytes: 64 })).bytes()).rejects.toThrow("32-byte");
    } finally {
      await server.stop(true);
    }
  });

  test("text() and bytes() keep their own memory ceiling below a larger operator budget", async () => {
    const size = MAX_IN_MEMORY_OBJECT_BYTES + 1;
    const chunk = new Uint8Array(1024 ** 2);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent >= size) return controller.close();
            const next = chunk.subarray(0, Math.min(chunk.byteLength, size - sent));
            sent += next.byteLength;
            controller.enqueue(next);
          },
        });
        return new Response(body, { headers: { "content-length": String(size) } });
      },
    });
    config["storage.endpoint"] = server.url.origin;
    config["storage.max_object_bytes"] = 64 * 1024 ** 3;
    try {
      const file = storage.file("huge.bin");
      await expect(file.bytes()).rejects.toThrow(`${MAX_IN_MEMORY_OBJECT_BYTES}-byte`);
      await expect(file.text()).rejects.toThrow(`${MAX_IN_MEMORY_OBJECT_BYTES}-byte`);
      // A stream reads past it, up to the operator budget.
      let read = 0;
      for await (const part of file.stream()) read += part.byteLength;
      expect(read).toBe(size);
    } finally {
      await server.stop(true);
    }
  });

  test("a read follows its signal and an aborted write or copy sends nothing", async () => {
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests++;
        return new Response(
          new ReadableStream({
            pull: async (controller) => {
              await Bun.sleep(5);
              controller.enqueue(new Uint8Array(1));
            },
          }),
        );
      },
    });
    config["storage.endpoint"] = server.url.origin;
    config["storage.max_object_bytes"] = 1024;
    try {
      const caller = new AbortController();
      const reader = storage.file("slow.bin").stream({ signal: caller.signal }).getReader();
      await reader.read();
      caller.abort(new Error("request closed"));
      await expect(reader.read()).rejects.toThrow("request closed");
      const before = requests;
      await expect(storage.file("a").write("data", { signal: caller.signal })).rejects.toThrow("request closed");
      await expect(storage.file("a").copy("b", { signal: caller.signal })).rejects.toThrow("request closed");
      expect(requests).toBe(before);
    } finally {
      await server.stop(true);
    }
  });
});

describe("saved storage connection", () => {
  test("rejects incomplete, invalid and unreadable settings without exposing secrets", async () => {
    for (const endpoint of [
      "",
      "ftp://garage.test",
      "http://user:secret@garage.test",
      "https://garage.test/path",
      "https://garage.test/?secret=value",
    ]) {
      config["storage.endpoint"] = endpoint;
      await expect(objectStoreBackend()).rejects.toThrow(/Storage/);
    }
    const unreadable = spyOn(settingsStore, "readStates").mockResolvedValue(
      new Map([["storage.secret_access_key", { stored: "unreadable", value: "" }]]),
    );
    try {
      await expect(objectStoreBackend()).rejects.toThrow("cannot be decrypted");
    } finally {
      unreadable.mockRestore();
    }
  });
  test("configured() reports the operator's choice of a bucket without a request to the store", async () => {
    const read = spyOn(settingsStore, "bulkRead").mockImplementation(async (keys) => new Map(keys.map((key) => [key, config[key]])));
    const request = spyOn(globalThis, "fetch");
    try {
      expect(await storage.configured()).toBe(true);
      for (const key of ["storage.endpoint", "storage.bucket"]) {
        config = { ...defaults, [key]: "" };
        expect(await storage.configured()).toBe(false);
      }
      // An unreadable address is a fault to report, not an installation without object storage.
      read.mockRejectedValue(new settingsStore.SettingUnreadableError("storage.endpoint"));
      expect(await storage.configured()).toBe(true);
      read.mockRejectedValue(new Error("database unavailable"));
      await expect(storage.configured()).rejects.toThrow("database unavailable");
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      read.mockRestore();
    }
  });
  test("administrator probe writes, reads and deletes a single randomized object", async () => {
    let content: string | undefined;
    const requests: { method: string; path: string }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push({ method: request.method, path: new URL(request.url).pathname });
        if (new URL(request.url).searchParams.has("list-type"))
          return new Response("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>");
        if (request.method === "PUT") {
          content = await request.text();
          return new Response(null);
        }
        if (request.method === "DELETE") {
          content = undefined;
          return new Response(null, { status: 204 });
        }
        if (content === undefined) return new Response(null, { status: 404 });
        return new Response(content);
      },
    });
    config["storage.endpoint"] = server.url.origin;
    try {
      await testObjectStoreConnection();
      expect(requests.map((request) => request.method)).toEqual(["GET", "GET", "PUT", "GET", "DELETE", "HEAD"]);
      expect(new Set(requests.slice(2).map((request) => request.path)).size).toBe(1);
      expect(requests[2]?.path).toStartWith("/cloud-test/cloud-connection-test/");
      expect(content).toBeUndefined();
    } finally {
      await server.stop(true);
    }
  });
});
