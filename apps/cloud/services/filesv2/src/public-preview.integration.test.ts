import { afterEach, expect, mock, test } from "bun:test";
import { redis } from "@k2b/cloud";
import * as cloudServer from "@k2b/cloud/server";
import { clientIpBucket } from "@k2b/cloud/server";
import { Hono, type MiddlewareHandler } from "hono";
import { valkeySuite } from "../../../../../scripts/fixtures/test-infra";
import { FilesError } from "./service/errors";

// The visitor's picture route of a download link answers every refusal exactly alike (status, body, headers), never
// redirects to a direct file address, and hands the link's access cookie to the service, which checks the link on
// every request (files.integration.test.ts covers those checks).
const pass: MiddlewareHandler = async (_c, next) => {
  await next();
};
mock.module("@k2b/cloud/server", () => ({
  ...cloudServer,
  auth: { ...cloudServer.auth, requireRole: () => pass },
}));
const calls: { token: string; path: string; size: string; access: string | undefined }[] = [];
mock.module("./service", () => ({
  FilesError,
  filesService: {
    publicSharePreview: async (token: string, path: string, size: string, access: string | undefined) => {
      calls.push({ token, path, size, access });
      if (path === "ready.jpg")
        return { result: { state: "ready", body: new Blob(["webp"]), type: "image/webp", bytes: 4 }, immutable: false };
      if (path === "pending.jpg") return { result: { state: "pending", retryAfter: 3 }, immutable: false };
      if (path === "failed.jpg") return { result: { state: "failed" }, immutable: false };
      if (path === "large.jpg") return { result: { state: "too_large" }, immutable: false };
      if (path === "odd.jpg") return { result: { state: "unsupported" }, immutable: false };
      throw new FilesError("not_found", 404);
    },
  },
}));

const { publicApi } = await import("./public");
const mounted = new Hono().route("/share/filesv2", publicApi);
const suite = valkeySuite();

suite("a download link's picture route", () => {
  const ips = new Set<string>();
  const request = (path: string, cookie?: string) => {
    // every request from its own address, so the per-IP budget's headers are alike too
    const ip = `2001:db8:${crypto.randomUUID().replaceAll("-", "").slice(0, 24).match(/.{4}/g)!.join(":")}`;
    ips.add(ip);
    return mounted.request(`/share/filesv2/s/tok_Example01/api/preview?${path}`, {
      headers: { "X-Forwarded-For": ip, ...(cookie ? { Cookie: cookie } : {}) },
    });
  };
  afterEach(async () => {
    calls.length = 0;
    for (const prefix of ["filesv2:rate-limit", "cloud:rate-limit"])
      for (const key of (await redis.send("KEYS", [`${prefix}:*`])) as string[])
        if ([...ips].some((ip) => key.includes(`:ip:${ip}:`) || key.includes(`:${clientIpBucket(ip)}:`))) await redis.del(key);
    ips.clear();
  });

  test("a picture comes from Cloud itself, private and never kept, with the link's cookie handed to its checks", async () => {
    const response = await request("path=ready.jpg&size=small", "filesv2-share-access=access-value");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("webp");
    expect(
      Object.fromEntries(
        ["content-type", "cache-control", "referrer-policy", "x-content-type-options", "cross-origin-resource-policy"].map((name) => [
          name,
          response.headers.get(name),
        ]),
      ),
    ).toEqual({
      "content-type": "image/webp",
      "cache-control": "no-store, no-transform",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    });
    expect(response.headers.get("location")).toBeNull();
    expect(calls).toEqual([{ token: "tok_Example01", path: "ready.jpg", size: "small", access: "access-value" }]);
    // the large picture by default; no other size is asked for
    await request("path=ready.jpg");
    expect(calls[1]?.size).toBe("large");
    expect((await request("path=ready.jpg&size=original")).status).toBe(400);
    expect(calls).toHaveLength(2);
  });

  test("a picture still being drawn says when to ask again", async () => {
    const response = await request("path=pending.jpg");
    expect(response.status).toBe(202);
    expect(response.headers.get("retry-after")).toBe("3");
  });

  test("every refusal answers exactly like a missing file: status, body and headers", async () => {
    const answers = await Promise.all(
      ["missing.jpg", "failed.jpg", "large.jpg", "odd.jpg"].map(async (path) => {
        const response = await request(`path=${path}`);
        const headers = Object.fromEntries([...response.headers.entries()].filter(([name]) => name !== "date"));
        return { status: response.status, body: await response.text(), headers };
      }),
    );
    expect(answers[0]!.status).toBe(404);
    expect(answers[0]!.headers["set-cookie"]).toBeUndefined();
    for (const answer of answers.slice(1)) expect(answer).toEqual(answers[0]!);
  });
});
