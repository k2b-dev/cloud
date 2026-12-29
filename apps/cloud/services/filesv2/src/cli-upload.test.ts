import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { sha256 } from "@k2b/filegate/utils";
import type { Hono } from "hono";
import { hc } from "hono/client";
import { apiError } from "./api/api-error";
import filesCli from "./cli";
import { uploadFile as runUploadFile } from "./cli-upload";
import type { EntryResult, UploadSession } from "./contracts";
import { UPLOAD_COMMIT_DEADLINE_MS, UploadTransferError, uploadResponseFailure } from "./upload-transfer";

// Existing outcome tests exercise one attempt; retry regressions below supply their own budget.
const uploadFile: typeof runUploadFile = (ctx, input, api, options = { retryDelays: [] }) => runUploadFile(ctx, input, api, options);

const originalFetch = globalThis.fetch;
const defaults = new Map<string, string>();
const errors: string[] = [];
const ctx = {
  error: (value: string) => void errors.push(value),
  getDefault: async (key: string) => defaults.get(key),
  setDefault: async (key: string, value: string | undefined) => {
    if (value === undefined) defaults.delete(key);
    else defaults.set(key, value);
  },
  options: { profile: "test", server: "https://cloud.test", token: "cloud-secret", output: "json" as const },
};
const directories: string[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];
beforeEach(() => setSystemTime(new Date("2026-10-15T00:00:00Z")));
afterEach(async () => {
  setSystemTime();
  globalThis.fetch = originalFetch;
  defaults.clear();
  errors.length = 0;
  for (const server of servers.splice(0)) server.stop(true);
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
async function file(contents: string, name = "file") {
  const dir = await mkdtemp(join(tmpdir(), "filesv2-upload-"));
  directories.push(dir);
  const path = join(dir, name);
  await writeFile(path, contents);
  return path;
}
const result: EntryResult = {
  base: {
    id: "base",
    area: "cloud",
    kind: "users",
    name: "Home",
    status: "existing",
    reason: null,
    indexEnabled: false,
    versioningEnabled: false,
  },
  entry: { name: "file", path: "file", size: 12, directory: false, modified: "2026-09-19" },
};
const session = (url: string, size = 12): UploadSession => ({
  id: "session",
  path: "file",
  size,
  chunkSize: 4,
  state: "open",
  url,
  expires: "2099-01-01",
});

test("CLI reads bounded disk-backed segments and reauthorizes an expired lease", async () => {
  const local = await file("abcdefghijkl");
  const chunks: string[] = [];
  let renews = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      expect(request.headers.get("authorization")).toBeNull();
      expect(request.headers.get("cookie")).toBeNull();
      if (new URL(request.url).pathname === "/expired") return Response.json({ error: "expired_capability" }, { status: 401 });
      if (new URL(request.url).searchParams.has("segments"))
        return Response.json({
          items: await Promise.all(chunks.map(async (chunk, index) => ({ index, hash: await sha256(new TextEncoder().encode(chunk)) }))),
        });
      if (request.method === "PUT") chunks.push(await request.text());
      return Response.json({
        id: "session",
        root: "cloud",
        size: 12,
        chunkSize: 4,
        state: "open",
        uploadedSegments: 0,
        received: chunks.join("").length,
      });
    },
  });
  servers.push(server);
  const actual = await uploadFile(ctx, local, {
    scope: "base/path/error",
    open: async () => session(`${server.url}expired`),
    renew: async (_id, signal) => {
      expect(signal.aborted).toBe(false);
      renews++;
      return { url: `${server.url}valid` };
    },
    commit: async (_id, signal) => {
      expect(signal.aborted).toBe(false);
      return result;
    },
    abort: async () => {
      throw new Error("Unexpected abort");
    },
  });
  expect(actual).toEqual(result);
  expect(chunks).toEqual(["abcd", "efgh", "ijkl"]);
  expect(renews).toBe(1);
});

test("CLI caps repeated lease rejection, masks lease details, and aborts with a fresh signal", async () => {
  const local = await file("");
  let renews = 0,
    aborts = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ message: "secret-lease", error: "expired_capability" }, { status: 401 }),
  });
  servers.push(server);
  await expect(
    uploadFile(ctx, local, {
      scope: "base/path/error",
      open: async () => session(server.url.href, 0),
      renew: async () => {
        renews++;
        return { url: server.url.href };
      },
      commit: async () => result,
      abort: async (_id, signal) => {
        expect(signal.aborted).toBe(false);
        aborts++;
      },
    }),
  ).rejects.toThrow("Filegate upload failed.");
  expect(renews).toBe(3);
  expect(aborts).toBe(1);
});

test("CLI cancellation during open removes process listeners", async () => {
  const local = await file("");
  const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  await expect(
    uploadFile(ctx, local, {
      scope: "base/path/error",
      open: async (_size, signal) => {
        process.emit("SIGINT");
        signal.throwIfAborted();
        throw new Error("unreachable");
      },
      renew: async () => ({ url: "https://filegate.test" }),
      commit: async () => result,
      abort: async () => {},
    }),
  ).rejects.toThrow("Upload cancelled.");
  expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(before);
});

test("CLI never aborts an ambiguous commit after cancellation", async () => {
  const local = await file("");
  let aborts = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ id: "session", root: "cloud", size: 0, chunkSize: 4, state: "open", uploadedSegments: 0, received: 0 }),
  });
  servers.push(server);
  await expect(
    uploadFile(ctx, local, {
      scope: "base/path/error",
      open: async () => session(server.url.href, 0),
      renew: async () => ({ url: server.url.href }),
      commit: async (_id, signal) => {
        process.emit("SIGINT");
        signal.throwIfAborted();
        return result;
      },
      abort: async () => {
        aborts++;
      },
    }),
  ).rejects.toThrow("Upload cancelled.");
  expect(aborts).toBe(0);
});

test("healthy long uploads may renew repeatedly while each failing segment remains bounded", async () => {
  const local = await file("abcdefghijklmnopqrst");
  const attempted = new Set<string>();
  const accepted = new Map<number, string>();
  let renews = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).searchParams.has("segments"))
        return Response.json({ items: [...accepted].map(([index, hash]) => ({ index, hash })) });
      const segment = new URL(request.url).searchParams.get("segment")!;
      if (request.method === "PUT" && !attempted.has(segment)) {
        attempted.add(segment);
        return Response.json({ error: "expired_capability" }, { status: 401 });
      }
      if (request.method === "PUT") accepted.set(Number(segment), await sha256(await request.arrayBuffer()));
      return Response.json({
        id: "session",
        root: "cloud",
        size: 20,
        chunkSize: 4,
        state: "open",
        uploadedSegments: accepted.size,
        received: accepted.size * 4,
      });
    },
  });
  servers.push(server);
  await uploadFile(ctx, local, {
    scope: "base/path/error",
    open: async () => session(server.url.href, 20),
    renew: async () => {
      renews++;
      return { url: server.url.href };
    },
    commit: async () => result,
    abort: async () => {
      throw new Error("Unexpected abort");
    },
  });
  expect(renews).toBe(5);
});

test("lost start responses retain the durable key and committed replay transfers no bytes", async () => {
  const local = await file("abc");
  let issued: string | undefined;
  const api = {
    scope: "base/file/error",
    open: async (_size: number, _signal: AbortSignal, key: string): Promise<UploadSession> => {
      issued = key;
      throw new Error("response lost");
    },
    renew: async () => {
      throw new Error("must not renew terminal replay");
    },
    commit: async () => result,
    abort: async () => {
      throw new Error("must not abort terminal replay");
    },
  };
  await expect(uploadFile(ctx, local, api)).rejects.toThrow("response lost");
  expect(defaults.size).toBe(1);
  expect([...defaults.values()][0]).toBe(issued!);
  const replayed = await uploadFile(ctx, local, {
    ...api,
    open: async (_size, _signal, key) => {
      expect(key).toBe(issued!);
      return { id: "session", path: "file", size: 3, chunkSize: 8 * 1024 * 1024, state: "committed", expires: "2099-01-01" };
    },
  });
  expect(replayed).toEqual(result);
  expect(defaults.size).toBe(0);
});

test.each(["en", "de"])("TTY progress uses acknowledged bytes, throttles updates, and always shows 100 percent (%s)", async (locale) => {
  const local = await file("abcdefghijklmnopqrst");
  const descriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  const nativeFetch = globalThis.fetch;
  const start = Date.UTC(2026, 9, 15);
  const now = spyOn(Date, "now").mockReturnValue(start);
  let received = 0;
  let put = 0;
  Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).searchParams.has("segments")) return Response.json({ items: [] });
      if (init?.method === "PUT") {
        received += 4;
        now.mockReturnValue(start + [100, 999, 1000, 1100, 1101][put++]!);
      }
      return Response.json({ id: "session", root: "cloud", size: 20, chunkSize: 4, state: "open", received });
    },
    { preconnect: nativeFetch.preconnect },
  );
  try {
    await uploadFile({ ...ctx, options: { ...ctx.options, output: "text", locale } }, local, {
      scope: "base/path/error",
      open: async () => session("https://filegate.test/lease?token=secret", 20),
      renew: async () => {
        throw new Error("must not renew");
      },
      commit: async () => {
        expect(errors.at(-2)).toEndWith("(100 %)");
        return result;
      },
      abort: async () => {
        throw new Error("must not abort");
      },
    });
    const uploading = locale === "de" ? "Hochladen" : "Uploading";
    const of = locale === "de" ? "von" : "of";
    expect(errors).toEqual([
      `${uploading} file`,
      `\x1b[1A\x1b[2K${uploading} file: 0.0 MiB ${of} 0.0 MiB (0 %)`,
      `\x1b[1A\x1b[2K${uploading} file: 0.0 MiB ${of} 0.0 MiB (60 %)`,
      `\x1b[1A\x1b[2K${uploading} file: 0.0 MiB ${of} 0.0 MiB (100 %)`,
      locale === "de" ? "Upload abschließen…" : "Finishing upload…",
      locale === "de" ? "Upload abgeschlossen." : "Upload done.",
    ]);
  } finally {
    globalThis.fetch = nativeFetch;
    now.mockRestore();
    if (descriptor) Object.defineProperty(process.stderr, "isTTY", descriptor);
    else Reflect.deleteProperty(process.stderr, "isTTY");
  }
});

test.each([50, 0, undefined])("TTY upload lines fit the terminal and preserve progress amounts (columns: %s)", async (columns) => {
  const name = `${"写真😀".repeat(12)}.txt`;
  const local = await file("abc", name);
  const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  const columnsDescriptor = Object.getOwnPropertyDescriptor(process.stderr, "columns");
  Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });
  Object.defineProperty(process.stderr, "columns", { configurable: true, value: columns });
  try {
    await uploadFile({ ...ctx, options: { ...ctx.options, output: "text" } }, local, {
      scope: "base/path/error",
      open: async () => ({ ...session("https://filegate.test/unused", 3), state: "committed" }),
      renew: async () => {
        throw new Error("must not renew");
      },
      commit: async () => result,
      abort: async () => {
        throw new Error("must not abort");
      },
    });
    expect(errors).toHaveLength(4);
    const prefix = "\x1b[1A\x1b[2K";
    const amount = ": 0.0 MiB of 0.0 MiB (100 %)";
    expect(errors[1]).toStartWith(prefix);
    expect(errors[1]).toEndWith(amount);
    if (columns) {
      for (const line of errors) expect(Bun.stringWidth(line.replace(prefix, ""))).toBeLessThanOrEqual(columns - 1);
      expect(errors[0]).toEndWith("…");
      expect(errors[1]).toContain(`…${amount}`);
    } else {
      expect(errors[0]).toBe(`Uploading ${name}`);
      expect(errors[1]).toBe(`${prefix}Uploading ${name}${amount}`);
    }
  } finally {
    if (ttyDescriptor) Object.defineProperty(process.stderr, "isTTY", ttyDescriptor);
    else Reflect.deleteProperty(process.stderr, "isTTY");
    if (columnsDescriptor) Object.defineProperty(process.stderr, "columns", columnsDescriptor);
    else Reflect.deleteProperty(process.stderr, "columns");
  }
});

test.each([
  { kind: "busy", en: "The file server is busy. Try again later.", de: "Der Dateiserver ist ausgelastet. Versuche es später erneut." },
  { kind: "network", en: "No connection to the file server.", de: "Keine Verbindung zum Dateiserver." },
  { kind: "stalled", en: "No response from the file server.", de: "Keine Antwort vom Dateiserver." },
])("CLI localizes $kind transfer failures while preserving the session", async ({ kind, en, de }) => {
  const local = await file("");
  const nativeFetch = globalThis.fetch;
  const nativeTimeout = AbortSignal.timeout;
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => nativeTimeout(Math.min(ms, 40)));
  let aborts = 0;
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (kind === "network") throw new TypeError("https://filegate.test/lease?token=secret");
      if (kind === "busy") return Response.json({ error: "busy" }, { status: 503, headers: { "Retry-After": "5" } });
      return new Promise<Response>((_, reject) => {
        init?.signal?.throwIfAborted();
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    },
    { preconnect: nativeFetch.preconnect },
  );
  try {
    for (const [locale, message] of [
      ["en", en],
      ["de", de],
    ]) {
      await expect(
        uploadFile({ ...ctx, options: { ...ctx.options, locale } }, local, {
          scope: "base/path/error",
          open: async () => session("https://filegate.test/lease?token=secret", 0),
          renew: async () => {
            throw new Error("must not renew");
          },
          commit: async () => {
            throw new Error("must not commit");
          },
          abort: async () => {
            aborts++;
          },
        }),
      ).rejects.toThrow(message);
    }
    expect(aborts).toBe(0);
    expect(defaults.size).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    globalThis.fetch = nativeFetch;
    timeout.mockRestore();
  }
});

test.each(["open", "commit"])("CLI localizes a Cloud %s deadline without aborting an uncertain result", async (phase) => {
  const local = await file("");
  const nativeTimeout = AbortSignal.timeout;
  const deadlines: number[] = [];
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    deadlines.push(ms);
    return nativeTimeout(40);
  });
  const pending = (signal: AbortSignal): Promise<never> =>
    new Promise((_, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  try {
    for (const [locale, message] of [
      [
        "en",
        phase === "commit"
          ? "Cloud did not finish the upload in time. Run the command again to continue."
          : "No response from Cloud within 60 seconds.",
      ],
      [
        "de",
        phase === "commit"
          ? "Cloud hat den Upload nicht rechtzeitig abgeschlossen. Führe den Befehl erneut aus, um fortzufahren."
          : "Keine Antwort von Cloud innerhalb von 60 Sekunden.",
      ],
    ]) {
      await expect(
        uploadFile({ ...ctx, options: { ...ctx.options, locale } }, local, {
          scope: "base/path/error",
          open: async (_size, signal) =>
            phase === "open" ? pending(signal) : { ...session("https://filegate.test/unused", 0), state: "committed" },
          renew: async () => {
            throw new Error("must not renew");
          },
          commit: async (_id, signal) => pending(signal),
          abort: async () => {
            throw new Error("must not abort an uncertain result");
          },
        }),
      ).rejects.toThrow(message);
    }
    expect(deadlines).toEqual(phase === "open" ? [60_000, 60_000] : [60_000, UPLOAD_COMMIT_DEADLINE_MS, 60_000, UPLOAD_COMMIT_DEADLINE_MS]);
  } finally {
    timeout.mockRestore();
  }
});

test("a failed abort after a final transfer error keeps the resume key", async () => {
  const local = await file("");
  globalThis.fetch = Object.assign(async () => Response.json({ error: "segment_mismatch" }, { status: 409 }), {
    preconnect: originalFetch.preconnect,
  });
  let aborts = 0;
  await expect(
    uploadFile(ctx, local, {
      scope: "abort-fails",
      open: async () => session("https://filegate.test/lease", 0),
      renew: async () => {
        throw new Error("must not renew");
      },
      commit: async () => {
        throw new Error("must not commit");
      },
      abort: async () => {
        aborts++;
        throw await uploadResponseFailure(Response.json({ message: "unavailable" }, { status: 500 }), "failed");
      },
    }),
  ).rejects.toMatchObject({ cause: { kind: "final", origin: "filegate" } });
  expect(aborts).toBe(1);
  expect(defaults.size).toBe(1);
});

test("a transient 503 transfer failure keeps the resume key without aborting", async () => {
  const local = await file("");
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "upload_capacity" }, { status: 503, headers: { "Retry-After": "5" } }),
    { preconnect: originalFetch.preconnect },
  );
  let aborts = 0;
  let caught: unknown;
  try {
    await uploadFile(ctx, local, {
      scope: "capacity",
      open: async () => session("https://filegate.test/lease", 0),
      renew: async () => {
        throw new Error("must not renew");
      },
      commit: async () => {
        throw new Error("must not commit");
      },
      abort: async () => {
        aborts++;
      },
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(caught).toHaveProperty("cause", expect.any(UploadTransferError));
  expect(caught).toHaveProperty("cause.kind", "busy");
  expect(aborts).toBe(0);
  expect(defaults.size).toBe(1);
});

test.each([
  {
    status: 429,
    kind: "rate_limited",
    en: "Too many uploads in a short time. Try again later.",
    de: "Zu viele Uploads in kurzer Zeit. Versuche es später erneut.",
  },
  { status: 500, kind: "server", en: "500 server broke", de: "500 server broke" },
  { status: 409, kind: "final", en: "409 session closed", de: "409 session closed" },
])("CLI preserves Cloud $kind causes and localized messages", async ({ status, kind, en, de }) => {
  const local = await file("");
  for (const [locale, message] of [
    ["en", en],
    ["de", de],
  ]) {
    const failure = await uploadResponseFailure(
      Response.json({ message: status === 409 ? "session closed" : "server broke" }, { status }),
      "failed",
    );
    failure.message = `${status} ${failure.message}`;
    await expect(
      uploadFile({ ...ctx, options: { ...ctx.options, locale } }, local, {
        scope: "cloud",
        open: async () => {
          throw failure;
        },
        renew: async () => {
          throw new Error("must not renew");
        },
        commit: async () => {
          throw new Error("must not commit");
        },
        abort: async () => {
          throw new Error("must not abort");
        },
      }),
    ).rejects.toMatchObject({ message, cause: { kind, origin: "cloud" } });
    expect(defaults.size).toBe(kind === "final" ? 0 : 1);
  }
});

test.each(["en", "de"])("CLI names a Cloud network failure (%s) and keeps its key", async (locale) => {
  const local = await file("");
  await expect(
    uploadFile({ ...ctx, options: { ...ctx.options, locale } }, local, {
      scope: "cloud-network",
      open: async () => {
        throw new TypeError("fetch failed");
      },
      renew: async () => {
        throw new Error("must not renew");
      },
      commit: async () => {
        throw new Error("must not commit");
      },
      abort: async () => {
        throw new Error("must not abort");
      },
    }),
  ).rejects.toMatchObject({
    message: locale === "de" ? "Keine Verbindung zu Cloud." : "No connection to Cloud.",
    cause: { kind: "network", origin: "cloud" },
  });
  expect(defaults.size).toBe(1);
});

test.each([200, 500])("put removes its resume key only when the real abort callback confirms success (%s)", async (abortStatus) => {
  const local = await file("");
  let aborts = 0;
  globalThis.fetch = Object.assign(async () => Response.json({ error: "segment_mismatch" }, { status: 409 }), {
    preconnect: originalFetch.preconnect,
  });
  const context: CloudCliContext = {
    ...ctx,
    args: ["put", local, "cloud:users:11111111-1111-4111-8111-111111111111:/file"],
    flags: {},
    createApiClient: <TApi extends Hono>(basePath: string) =>
      hc<TApi>(`https://cloud.test${basePath}`, {
        fetch: async (input: Parameters<typeof fetch>[0]) => {
          if (String(input).endsWith("/abort")) {
            aborts++;
            return Response.json({ code: "internal", message: "Abort failed" }, { status: abortStatus });
          }
          return Response.json(session("https://filegate.test/lease", 0));
        },
      }),
    fetch: async () => {
      throw new Error("unexpected fetch");
    },
    readJson: async (response) => response.json(),
    print: () => {},
    write: async () => {},
    json: () => {},
    jsonLine: () => {},
    table: () => {},
  };
  await expect(filesCli.run(context)).rejects.toMatchObject({ cause: { kind: "final", origin: "filegate" } });
  expect(aborts).toBe(1);
  expect(defaults.size).toBe(abortStatus === 200 ? 0 : 1);
});

test.each([
  {
    code: "upload_requests",
    kind: "rate_limited",
    en: "This upload sent too many requests",
    de: "Dieser Upload hat zu viele Anfragen gesendet",
  },
  { code: "upload_memory", kind: "busy", en: "Too many uploads at the same time", de: "Zu viele Uploads zur selben Zeit" },
] as const)("CLI names the limit $code, says that parts are kept, and keeps its key", async ({ code, kind, en, de }) => {
  const local = await file("");
  for (const [locale, limit, wait, next] of [
    ["en", en, "retrying in 0 s", "The finished parts are kept. Run the command again in a minute to continue."],
    [
      "de",
      de,
      "neuer Versuch in 0 s",
      "Die fertigen Teile bleiben erhalten. Führe den Befehl in einer Minute erneut aus, um fortzufahren.",
    ],
  ] as const) {
    errors.length = 0;
    await expect(
      uploadFile(
        { ...ctx, options: { ...ctx.options, locale, output: "text" } },
        local,
        {
          scope: "limit",
          open: async () => {
            throw new UploadTransferError("failed", kind, undefined, 0, "filegate", code);
          },
          renew: async () => {
            throw new Error("must not renew");
          },
          commit: async () => {
            throw new Error("must not commit");
          },
          abort: async () => {
            throw new Error("must not abort");
          },
        },
        { retryDelays: [0, 0, 0, 0, 0] },
      ),
    ).rejects.toMatchObject({ message: `${limit}. ${next}`, cause: { code } });
    expect(errors.some((line) => line.startsWith(`${limit}, ${wait}`))).toBe(true);
    expect(defaults.size).toBe(1);
  }
});

test.each(["network", "stalled", "busy", "rate_limited"] as const)(
  "CLI retries %s on the same key with localized wait lines only in text mode",
  async (kind) => {
    const local = await file("");
    for (const locale of ["en", "de"] as const) {
      for (const output of ["text", "json", "jsonl"] as const) {
        errors.length = 0;
        const keys: string[] = [];
        const error = new UploadTransferError("failed", kind, undefined, kind === "rate_limited" ? 0 : undefined);
        await uploadFile(
          { ...ctx, options: { ...ctx.options, locale, output } },
          local,
          {
            scope: "retry-text",
            open: async (_size, _signal, key) => {
              keys.push(key);
              if (keys.length === 1) throw error;
              return { ...session("https://files.test/unused", 0), state: "committed" };
            },
            renew: async () => {
              throw new Error("must not renew");
            },
            commit: async () => result,
            abort: async () => {
              throw new Error("must not abort");
            },
          },
          { retryDelays: [1, 1, 1, 1, 1] },
        );
        expect(keys).toHaveLength(2);
        expect(keys[1]).toBe(keys[0]!);
        expect(defaults.size).toBe(0);
        if (output !== "text") expect(errors).toEqual([]);
        else {
          const reasons =
            locale === "en"
              ? {
                  network: "Waiting for the network",
                  stalled: "No response from the file server",
                  busy: "The file server is busy",
                  rate_limited: "Too many uploads in a short time",
                }
              : {
                  network: "Warte auf das Netzwerk",
                  stalled: "Keine Antwort vom Dateiserver",
                  busy: "Der Dateiserver ist ausgelastet",
                  rate_limited: "Zu viele Uploads in kurzer Zeit",
                };
          const pause =
            locale === "en"
              ? `, retrying in ${kind === "rate_limited" ? 0 : 1} s`
              : `, neuer Versuch in ${kind === "rate_limited" ? 0 : 1} s`;
          const index = errors.findIndex((line) => line.startsWith(reasons[kind]));
          expect(errors[index]).toBe(`${reasons[kind]}${pause}${kind === "rate_limited" ? "" : " (1/5)"}`);
          expect(errors[index + 1]).toBe(locale === "en" ? "Uploading file" : "Hochladen file");
        }
      }
    }
  },
);

test("CLI exhaustion rejects after five retries, keeps its key, and a rerun resumes", async () => {
  const local = await file("");
  const keys: string[] = [];
  let recovered = false;
  let aborts = 0;
  const api = {
    scope: "bounded-retry",
    open: async (_size: number, _signal: AbortSignal, key: string): Promise<UploadSession> => {
      keys.push(key);
      if (!recovered) throw new TypeError("network down");
      return { ...session("https://files.test/unused", 0), state: "committed" };
    },
    renew: async () => ({ url: "https://files.test/unused" }),
    commit: async () => result,
    abort: async () => {
      aborts++;
    },
  };
  await expect(uploadFile(ctx, local, api, { retryDelays: [0, 0, 0, 0, 0] })).rejects.toMatchObject({
    message: "No connection to Cloud.",
    cause: { kind: "network", origin: "cloud" },
  });
  expect(keys).toHaveLength(6);
  expect(new Set(keys).size).toBe(1);
  expect([...defaults.values()]).toEqual([keys[0]!]);
  expect(aborts).toBe(0);
  recovered = true;
  await expect(uploadFile(ctx, local, api)).resolves.toEqual(result);
  expect(keys[6]).toBe(keys[0]!);
  expect(defaults.size).toBe(0);
});

test.each(["timeout", "504"])("CLI recovers a %s commit through two unavailable reopens", async (failure) => {
  const local = await file("abc");
  const keys: string[] = [];
  const ids: string[] = [];
  const deadlines: number[] = [];
  let published = false;
  let puts = 0;
  let aborts = 0;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).includes("segments")) return Response.json({ items: [] });
      if (init?.method === "PUT") puts++;
      return Response.json({ id: "session", root: "cloud", size: 3, chunkSize: 4, state: "open", received: puts ? 3 : 0 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const nativeTimeout = AbortSignal.timeout;
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    deadlines.push(ms);
    return nativeTimeout(ms === UPLOAD_COMMIT_DEADLINE_MS ? 10 : ms);
  });
  try {
    await expect(
      uploadFile(
        ctx,
        local,
        {
          scope: "commit-recovery",
          open: async (_size, _signal, key) => {
            keys.push(key);
            expect([...defaults.values()]).toEqual([key]);
            if (keys.length === 2 || keys.length === 3) {
              const { code, status } = apiError(new DOMException("The operation timed out.", "TimeoutError"));
              throw await uploadResponseFailure(Response.json({ code }, { status }), "failed");
            }
            return { ...session("https://files.test/lease", 3), state: published ? "committed" : "open" };
          },
          renew: async () => {
            throw new Error("must not renew");
          },
          commit: async (id, signal) => {
            ids.push(id);
            if (published) return result;
            published = true;
            if (failure === "504") throw await uploadResponseFailure(Response.json({}, { status: 504 }), "failed");
            return new Promise<never>((_, reject) => {
              signal.throwIfAborted();
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          },
          abort: async () => {
            aborts++;
          },
        },
        { retryDelays: [0, 0, 0] },
      ),
    ).resolves.toEqual(result);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
    expect(ids).toEqual(["session", "session"]);
    expect(deadlines.filter((ms) => ms === UPLOAD_COMMIT_DEADLINE_MS)).toHaveLength(2);
    expect(puts).toBe(1);
    expect(aborts).toBe(0);
    expect(defaults.size).toBe(0);
  } finally {
    timeout.mockRestore();
  }
});

test("CLI rate-limit waits survive six consecutive 429s and leave the retry budget for a stalled commit", async () => {
  const local = await file("");
  let opens = 0,
    commits = 0;
  const keys: string[] = [];
  await uploadFile(
    ctx,
    local,
    {
      scope: "rate-limit",
      open: async (_size, _signal, key) => {
        keys.push(key);
        if (++opens <= 6) throw await uploadResponseFailure(Response.json({}, { status: 429, headers: { "Retry-After": "0" } }), "failed");
        return { ...session("https://files.test/unused", 0), state: "committed" };
      },
      renew: async () => {
        throw new Error("must not renew");
      },
      commit: async () => {
        if (++commits === 1) throw new DOMException("deadline", "TimeoutError");
        return result;
      },
      abort: async () => {
        throw new Error("must not abort");
      },
    },
    { retryDelays: [0] },
  );
  expect(opens).toBe(8);
  expect(commits).toBe(2);
  expect(new Set(keys).size).toBe(1);
  expect(defaults.size).toBe(0);
});

test.each(["SIGINT", "SIGTERM"] as const)("CLI %s wakes a retry wait immediately and removes its process listeners", async (event) => {
  const local = await file("");
  const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  let opens = 0;
  await expect(
    uploadFile(
      {
        ...ctx,
        options: { ...ctx.options, output: "text" },
        error: (line) => {
          if (line.startsWith("Waiting for the network")) queueMicrotask(() => process.emit(event));
        },
      },
      local,
      {
        scope: "cancel-retry",
        open: async () => {
          opens++;
          throw new TypeError("network down");
        },
        renew: async () => {
          throw new Error("must not renew");
        },
        commit: async () => {
          throw new Error("must not commit");
        },
        abort: async () => {
          throw new Error("must not abort without a session");
        },
      },
      { retryDelays: [30_000] },
    ),
  ).rejects.toThrow("Upload cancelled.");
  expect(opens).toBe(1);
  expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(before);
});

test.each(["en", "de"] as const)(
  "a Cloud deadline wait names Cloud and TTY progress overwrites the new phase line (%s)",
  async (locale) => {
    const local = await file("");
    const descriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
    Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });
    let opens = 0;
    try {
      await uploadFile(
        { ...ctx, options: { ...ctx.options, locale, output: "text" } },
        local,
        {
          scope: "cloud-deadline-retry",
          open: async () => {
            if (++opens === 1) throw new DOMException("deadline", "TimeoutError");
            return { ...session("https://files.test/unused", 0), state: "committed" };
          },
          renew: async () => {
            throw new Error("must not renew");
          },
          commit: async () => result,
          abort: async () => {
            throw new Error("must not abort");
          },
        },
        { retryDelays: [0] },
      );
      expect(opens).toBe(2);
      expect(errors[1]).toBe(
        locale === "en" ? "No response from Cloud, retrying in 0 s (1/1)" : "Keine Antwort von Cloud, neuer Versuch in 0 s (1/1)",
      );
      expect(errors[2]).toBe(locale === "en" ? "Uploading file" : "Hochladen file");
      expect(errors[3]).toStartWith("\x1b[1A\x1b[2K");
      expect(errors[3]).toEndWith("(100 %)");
    } finally {
      if (descriptor) Object.defineProperty(process.stderr, "isTTY", descriptor);
      else Reflect.deleteProperty(process.stderr, "isTTY");
    }
  },
);

test.each(["en", "de"])("a changed CLI upload keeps its reservation and explains a separate-copy recovery (%s)", async (locale) => {
  const local = await file("");
  const keys: string[] = [];
  let aborts = 0;
  const caller = { ...ctx, options: { ...ctx.options, locale } };
  const api = {
    scope: "base/original.jpg",
    open: async (_size: number, _signal: AbortSignal, key: string): Promise<UploadSession> => {
      keys.push(key);
      throw new UploadTransferError("Upload changed", "final", null, undefined, "cloud", "upload_changed");
    },
    renew: async () => {
      throw new Error("must not renew");
    },
    commit: async () => result,
    abort: async () => {
      aborts++;
    },
  };
  const hint = locale === "de" ? "Prüfe zuerst das Ziel" : "Check the destination first";
  await expect(uploadFile(caller, local, api)).rejects.toThrow(hint);
  await expect(uploadFile(caller, local, api)).rejects.toThrow(locale === "de" ? "anderen Zieldateinamen" : "different remote file name");
  expect(keys[1]).toBe(keys[0]!);
  // After inspecting the destination, choosing a different target creates a separate reservation.
  await uploadFile(caller, local, {
    ...api,
    scope: "base/separate-copy.jpg",
    open: async (_size, _signal, key) => {
      keys.push(key);
      return { ...session("", 0), state: "committed" };
    },
  });
  expect(keys[2]).not.toBe(keys[0]!);
  expect([...defaults.values()]).toEqual([keys[0]!]);
  expect(aborts).toBe(0);
});
