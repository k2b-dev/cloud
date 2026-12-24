import { expect, spyOn, test } from "bun:test";
import { type AuthContext, err, fail, ok } from "@k2b/cloud/server";
import { Hono } from "hono";
import { pulseService } from "../service";
import type { IngestResult } from "../service/ingest-writer";
import * as resources from "../service/public-resources";
import { adminFixtureIdentity } from "../store/admin-identity.test-fixture";
import sourceRoutes from "./routes/sources";

const baseId = "11111111-1111-4111-8111-111111111111";
const sourceId = "22222222-2222-4222-8222-222222222222";
const userId = "33333333-3333-4333-8333-333333333333";
const identity = adminFixtureIdentity(userId);
const app = new Hono<AuthContext>()
  .use("*", async (c, next) => {
    c.set("actor", identity.actor);
    c.set("accessSubject", identity.accessSubject);
    c.set("credentialKind", "session");
    await next();
  })
  .route("/api/pulse", sourceRoutes);
const path = "/api/pulse/bases/Base01/sources/Src001/ingest";
const outcomes: IngestResult[] = [
  ok({ metrics: 1, events: 0, states: 0 }),
  fail(err.badInput("Invalid batch")),
  fail(err.notFound("Pulse source")),
  fail(err.conflict("Base is not writable")),
  { ok: false, error: { code: "PULSE_BASE_THROTTLED", status: 429, message: "Throttled", retryAfter: 17 } },
  { ok: false, error: { code: "PULSE_QUOTA_UNAVAILABLE", status: 503, message: "Quota unavailable", retryAfter: 30 } },
  { ok: false, error: { code: "PULSE_STORE_UNAVAILABLE", status: 503, message: "Store unavailable", retryAfter: 30 } },
  { ok: false, error: { code: "PULSE_STORE_DISK_LOW", status: 503, message: "Disk low", retryAfter: 300 } },
];
for (const outcome of outcomes) {
  const status = outcome.ok ? 200 : outcome.error.status;
  test(`CLI source ingest route answers ${status} with the writer's headers and HTTP quota bytes`, async () => {
    const base = spyOn(resources, "resolvePublicId").mockResolvedValue(baseId);
    const source = spyOn(resources, "resolveBasePublicId").mockResolvedValue(sourceId);
    const access = spyOn(pulseService.base.access, "ingest").mockResolvedValue(ok(baseId));
    const ingest = spyOn(pulseService.ingest, "batch").mockResolvedValue(outcome);
    try {
      const body = ' { "metrics": [{"name":"ä", "value":1}] } ';
      const response = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": "retry-this-batch" },
        body,
      });
      expect(response.status).toBe(status);
      expect(base).toHaveBeenCalledWith("bases", "Base01");
      expect(access).toHaveBeenCalledWith(baseId, expect.objectContaining({ id: userId }));
      expect(source).toHaveBeenCalledWith("sources", baseId, "Src001");
      expect(ingest).toHaveBeenCalledWith({
        baseId,
        scope: access.mock.calls[0]![1],
        sourceId,
        batch: { metrics: [{ name: "ä", value: 1 }] },
        idempotencyKey: "retry-this-batch",
        requestBytes: new TextEncoder().encode(body).byteLength,
        locale: "en",
      });
      expect(await response.json()).toEqual(outcome.ok ? outcome.data : { code: outcome.error.code, message: outcome.error.message });
      expect(response.headers.get("Retry-After")).toBe(
        !outcome.ok && "retryAfter" in outcome.error ? String(outcome.error.retryAfter) : null,
      );
    } finally {
      base.mockRestore();
      source.mockRestore();
      access.mockRestore();
      ingest.mockRestore();
    }
  });
}

test("source ingest refuses missing write access before resolving the source or calling the writer", async () => {
  const base = spyOn(resources, "resolvePublicId").mockResolvedValue(baseId);
  const source = spyOn(resources, "resolveBasePublicId").mockResolvedValue(sourceId);
  const access = spyOn(pulseService.base.access, "ingest").mockResolvedValue(fail(err.forbidden("Access denied")));
  const ingest = spyOn(pulseService.ingest, "batch");
  try {
    const response = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [{ kind: "refused" }] }),
    });
    expect(response.status).toBe(403);
    expect(source).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  } finally {
    base.mockRestore();
    source.mockRestore();
    access.mockRestore();
    ingest.mockRestore();
  }
});

test("source ingest parses public IDs and refuses a source outside the base", async () => {
  const base = spyOn(resources, "resolvePublicId").mockResolvedValue(baseId);
  const source = spyOn(resources, "resolveBasePublicId").mockResolvedValue(null);
  const access = spyOn(pulseService.base.access, "ingest").mockResolvedValue(ok(baseId));
  const ingest = spyOn(pulseService.ingest, "batch");
  const request = { method: "POST", headers: { "content-type": "application/json" }, body: '{"events":[{"kind":"refused"}]}' };
  try {
    expect((await app.request(path.replace("Base01", baseId), request)).status).toBe(400);
    expect(base).not.toHaveBeenCalled();
    expect((await app.request(path.replace("Src001", sourceId), request)).status).toBe(400);
    expect(source).not.toHaveBeenCalled();
    expect((await app.request(path, request)).status).toBe(404);
    expect(source).toHaveBeenCalledWith("sources", baseId, "Src001");
    expect(ingest).not.toHaveBeenCalled();
  } finally {
    base.mockRestore();
    source.mockRestore();
    access.mockRestore();
    ingest.mockRestore();
  }
});

test("a manual scrape raises the idle timeout for its synchronous ClickHouse write and restores it", async () => {
  const base = spyOn(resources, "resolvePublicId").mockResolvedValue(baseId);
  const source = spyOn(resources, "resolveBasePublicId").mockResolvedValue(sourceId);
  const scrape = spyOn(pulseService.source, "scrape").mockResolvedValue(ok({ metrics: 1, events: 0, states: 0 }));
  const timeouts: number[] = [];
  try {
    const response = await app.request(
      "/api/pulse/bases/Base01/sources/Src001/scrape",
      { method: "POST" },
      { timeout: (_request: Request, seconds: number) => timeouts.push(seconds) },
    );
    expect(response.status).toBe(200);
    expect(timeouts[0]).toBe(240);
    expect(timeouts.at(-1)).not.toBe(240);
  } finally {
    base.mockRestore();
    source.mockRestore();
    scrape.mockRestore();
  }
});

test("source counts keep the extended timeout until their response resolves", async () => {
  const base = spyOn(resources, "resolvePublicId").mockResolvedValue(baseId);
  const timeouts: number[] = [];
  const list = spyOn(pulseService.source, "list").mockImplementation(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(timeouts).toEqual([40]);
    return ok([]);
  });
  try {
    const response = await app.request(
      "/api/pulse/bases/Base01/sources",
      {},
      { timeout: (_request: Request, seconds: number) => timeouts.push(seconds) },
    );
    expect(response.status).toBe(200);
    expect(timeouts).toEqual([40, 10]);
  } finally {
    base.mockRestore();
    list.mockRestore();
  }
});

for (const batch of ["{", { events: [{ kind: "invalid", unknown: true }] }, { metrics: [{ name: "invalid", value: "text" }] }]) {
  test("source ingest schema errors carry BAD_INPUT without calling the writer", async () => {
    const ingest = spyOn(pulseService.ingest, "batch");
    try {
      const response = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof batch === "string" ? batch : JSON.stringify(batch),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "BAD_INPUT" });
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      ingest.mockRestore();
    }
  });
}
