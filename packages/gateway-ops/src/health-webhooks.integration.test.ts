import { afterEach, beforeEach, expect, spyOn } from "bun:test";
import * as settingsStore from "@k2b/cloud/services/settings/store";
import { connectTestNats, testFor, testSyncNamespace } from "../../../scripts/fixtures/test-infra";
import type { GatewayHealth } from "./health";

let targets: string[];
let policy: ReturnType<typeof spyOn<typeof settingsStore, "readKey">>;
const readSetting = settingsStore.readKey;
beforeEach(() => {
  targets = ["127.0.0.1"];
  policy = spyOn(settingsStore, "readKey").mockImplementation((key) =>
    key === "gateway.webhook_allowed_targets" ? Promise.resolve(targets) : readSetting(key),
  );
});
afterEach(() => policy.mockRestore());
const dbTest = testFor("database");

const health: GatewayHealth = {
  status: "error",
  checkedAt: "2026-10-16T12:00:00.000Z",
  sync: { status: "error", signals: ["Sync topic telemetry has 1 dead letters"], checkedAt: "2026-10-16T12:00:00.000Z", complete: true },
  summary: { apps: 0, healthy: 0, degraded: 0, offline: 0, routes: 0, requests: 0, errors: 0, unmatchedRequests: 0, gatewayInstances: 0 },
  apps: [],
};

dbTest("a rejecting endpoint is recorded on the webhook and surfaces as HealthWebhookDeliveryError", async () => {
  const { createHealthWebhook, deleteHealthWebhook, deliverHealthWebhook, getHealthWebhook, HealthWebhookDeliveryError } = await import(
    "./health-webhooks"
  );
  const received: unknown[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      received.push(await request.json());
      return new Response("busy", { status: 503 });
    },
  });
  const webhook = await createHealthWebhook({
    name: `test-${crypto.randomUUID()}`,
    url: `http://127.0.0.1:${server.port}/hook`,
    method: "POST",
    enabled: true,
    scopeKind: "all",
    scopeAppIds: [],
    sendOn: ["error"],
    minStatus: "error",
    repeatIntervalMs: 60_000,
    timeoutMs: 1_000,
  });
  try {
    await expect(deliverHealthWebhook(webhook, health, "test", "msg_test")).rejects.toBeInstanceOf(HealthWebhookDeliveryError);
    const after = await getHealthWebhook(webhook.id);
    expect(after?.failureCount).toBe(1);
    expect(after?.deliveryCount).toBe(1);
    expect(after?.lastError).toBe("Webhook returned HTTP 503");
    expect(after?.lastStatus).toBe("error");
    expect(received).toEqual([{ mode: "test", health }]);
  } finally {
    await deleteHealthWebhook(webhook.id);
    await server.stop(true);
  }
});

dbTest("internal health webhook refusal is recorded and an operator allowlist enables delivery", async () => {
  const { createHealthWebhook, deleteHealthWebhook, deliverHealthWebhook, getHealthWebhook } = await import("./health-webhooks");
  let received = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      received++;
      return new Response(null, { status: 204 });
    },
  });
  let webhook: Awaited<ReturnType<typeof createHealthWebhook>> | undefined;
  try {
    webhook = await createHealthWebhook({
      name: "Internal webhook guard",
      url: `http://127.0.0.1:${server.port}/hook`,
      method: "GET",
      enabled: true,
      scopeKind: "all",
      scopeAppIds: [],
      sendOn: ["error"],
      minStatus: "error",
      repeatIntervalMs: 60_000,
      timeoutMs: 1000,
    });
    targets = [];
    await expect(deliverHealthWebhook(webhook, health, "test", "msg_test")).rejects.toMatchObject({
      name: "HealthWebhookDeliveryError",
      message: expect.stringContaining("gateway.webhook_allowed_targets"),
    });
    expect(received).toBe(0);
    expect(await getHealthWebhook(webhook.id)).toMatchObject({
      failureCount: 1,
      deliveryCount: 1,
      lastError: expect.stringContaining("gateway.webhook_allowed_targets"),
    });
    targets = ["127.0.0.1"];
    await deliverHealthWebhook(webhook, health, "test", "msg_test");
    expect(received).toBe(1);
    expect(await getHealthWebhook(webhook.id)).toMatchObject({ failureCount: 0, deliveryCount: 2, lastError: null });
  } finally {
    if (webhook) await deleteHealthWebhook(webhook.id);
    await server.stop(true);
  }
});

type Received = { method: string; id: string | null; timestamp: string | null; signature: string | null; body: string };

/** The administrator a renewal is audited for. */
const admin = { userId: crypto.randomUUID() };

/** A receiver on 127.0.0.1 that keeps every request's Standard Webhooks headers and raw body. */
const receiver = () => {
  const received: Received[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      received.push({
        method: request.method,
        id: request.headers.get("webhook-id"),
        timestamp: request.headers.get("webhook-timestamp"),
        signature: request.headers.get("webhook-signature"),
        body: await request.text(),
      });
      return new Response(null, { status: 204 });
    },
  });
  return { received, server, url: `http://127.0.0.1:${server.port}/hook` };
};

const input = (url: string, method: "GET" | "POST" = "POST") => ({
  name: `signed-${crypto.randomUUID()}`,
  url,
  method,
  enabled: true,
  scopeKind: "all" as const,
  scopeAppIds: [],
  sendOn: ["error" as const],
  minStatus: "error" as const,
  repeatIntervalMs: 60_000,
  timeoutMs: 1_000,
});

/** The signatures a receiver with `secret` accepts: the `v1` entries that match the attempt's id, timestamp and body. */
const accepts = async (secret: string, request: Received) => {
  const { signWebhook } = await import("./webhook-signing");
  const expected = signWebhook(secret, request.id ?? "", Number(request.timestamp), request.body);
  return (request.signature ?? "").split(" ").includes(expected);
};

dbTest("a delivery is signed per Standard Webhooks and every attempt of one message keeps its webhook-id", async () => {
  const { createHealthWebhook, deleteHealthWebhook, deliverHealthWebhook } = await import("./health-webhooks");
  const { received, server, url } = receiver();
  const webhook = await createHealthWebhook(input(url));
  try {
    expect(webhook.secret).toMatch(/^whsec_[A-Za-z0-9+/]+=*$/);
    await deliverHealthWebhook(webhook, health, "scheduled", "msg_job-1");
    await deliverHealthWebhook(webhook, health, "scheduled", "msg_job-1");
    expect(received.map((request) => request.id)).toEqual(["msg_job-1", "msg_job-1"]);
    for (const request of received) {
      expect(request.body).toBe(JSON.stringify({ mode: "scheduled", health }));
      expect(Math.abs(Number(request.timestamp) - Date.now() / 1000)).toBeLessThan(60);
      expect(request.signature).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
      expect(await accepts(webhook.secret, request)).toBe(true);
    }
  } finally {
    await deleteHealthWebhook(webhook.id);
    await server.stop(true);
  }
});

dbTest("a renewal signs with the new and the previous secret until the overlap ends", async () => {
  const { sql } = await import("@k2b/cloud");
  const { createHealthWebhook, deleteHealthWebhook, deliverHealthWebhook, getHealthWebhook, rotateHealthWebhookSecret } = await import(
    "./health-webhooks"
  );
  const { received, server, url } = receiver();
  const webhook = await createHealthWebhook(input(url));
  try {
    const renewed = await rotateHealthWebhookSecret(webhook.id, admin);
    if (!renewed) throw new Error("renewal found no alert");
    expect(renewed.secret).not.toBe(webhook.secret);
    const overlap = new Date(renewed.previousSecretValidUntil ?? 0).getTime() - Date.now();
    expect(overlap).toBeGreaterThan(23 * 3_600_000);
    expect(overlap).toBeLessThanOrEqual(24 * 3_600_000);
    expect((await getHealthWebhook(webhook.id))?.previousSecretValidUntil).toBe(renewed.previousSecretValidUntil);

    await deliverHealthWebhook(webhook, health, "test", "msg_overlap");
    const [during] = received;
    expect(during?.signature?.split(" ")).toHaveLength(2);
    expect(await accepts(renewed.secret, during!)).toBe(true);
    expect(await accepts(webhook.secret, during!)).toBe(true);
    // the new secret signs first
    expect(during?.signature?.split(" ")[0]).toBe(
      (await import("./webhook-signing")).signWebhook(renewed.secret, during!.id!, Number(during!.timestamp), during!.body),
    );

    await sql`UPDATE gateway.health_webhooks SET previous_signing_secret_expires_at = now() - interval '1 second' WHERE id = ${webhook.id}::uuid`;
    expect((await getHealthWebhook(webhook.id))?.previousSecretValidUntil).toBeNull();
    await deliverHealthWebhook(webhook, health, "test", "msg_after");
    const after = received[1]!;
    expect(after.signature?.split(" ")).toHaveLength(1);
    expect(await accepts(renewed.secret, after)).toBe(true);
    expect(await accepts(webhook.secret, after)).toBe(false);
    expect(await rotateHealthWebhookSecret("00000000-0000-4000-8000-000000000000", admin)).toBeNull();
  } finally {
    await deleteHealthWebhook(webhook.id);
    await server.stop(true);
  }
});

dbTest("an alert from before signing receives its secret at its next delivery and keeps it", async () => {
  const { sql } = await import("@k2b/cloud");
  const { secrets } = await import("@k2b/cloud/services");
  const { createHealthWebhook, deleteHealthWebhook, deliverHealthWebhook } = await import("./health-webhooks");
  const { received, server, url } = receiver();
  const webhook = await createHealthWebhook(input(url, "GET"));
  try {
    await sql`UPDATE gateway.health_webhooks SET signing_secret_encrypted = NULL WHERE id = ${webhook.id}::uuid`;
    await deliverHealthWebhook(webhook, health, "scheduled", "msg_first");
    await deliverHealthWebhook(webhook, health, "scheduled", "msg_second");
    const [row] = await sql<{ signing_secret_encrypted: string | null }[]>`
      SELECT signing_secret_encrypted FROM gateway.health_webhooks WHERE id = ${webhook.id}::uuid
    `;
    const stored = await secrets.decrypt<string>(row?.signing_secret_encrypted ?? "");
    expect(stored).not.toBe(webhook.secret);
    // a GET ping signs its empty body
    expect(received.map((request) => [request.method, request.body])).toEqual([
      ["GET", ""],
      ["GET", ""],
    ]);
    for (const request of received) expect(await accepts(stored, request)).toBe(true);
  } finally {
    await deleteHealthWebhook(webhook.id);
    await server.stop(true);
  }
});

dbTest("a signing secret leaves the server only in the answer that creates or renews it", async () => {
  const { sql } = await import("@k2b/cloud");
  const {
    createHealthWebhook,
    deleteHealthWebhook,
    deliverHealthWebhook,
    getHealthWebhook,
    listHealthWebhooks,
    rotateHealthWebhookSecret,
  } = await import("./health-webhooks");
  const { server, url } = receiver();
  const output: string[] = [];
  const keep = (...parts: unknown[]) => {
    output.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "));
  };
  const spies = [spyOn(console, "log"), spyOn(console, "info"), spyOn(console, "warn"), spyOn(console, "error"), spyOn(console, "debug")];
  for (const spy of spies) spy.mockImplementation(keep);
  let id: string | undefined;
  try {
    const created = await createHealthWebhook(input(url));
    id = created.id;
    const renewed = await rotateHealthWebhookSecret(created.id, admin);
    await deliverHealthWebhook(created, health, "test", "msg_quiet");
    const [row] = await sql<{ current: string; previous: string }[]>`
      SELECT signing_secret_encrypted AS current, previous_signing_secret_encrypted AS previous
      FROM gateway.health_webhooks WHERE id = ${created.id}::uuid
    `;
    const hidden = [created.secret, renewed?.secret ?? "", row?.current ?? "", row?.previous ?? ""];
    expect(hidden.every(Boolean)).toBe(true);
    const reads = JSON.stringify([
      await getHealthWebhook(created.id),
      (await listHealthWebhooks()).find((webhook) => webhook.id === created.id),
    ]);
    expect(reads).toContain(created.id);
    for (const value of hidden) {
      expect(reads).not.toContain(value);
      expect(output.join("\n")).not.toContain(value);
    }
    // The logger mirrors every entry it stores to the console, so this output is what the log keeps.
    expect(output.join("\n")).toContain("msg_quiet");
  } finally {
    for (const spy of spies) spy.mockRestore();
    if (id) await deleteHealthWebhook(id);
    await server.stop(true);
  }
});

dbTest("a renewal whose audit entry fails changes nothing and returns no secret", async () => {
  const { sql } = await import("@k2b/cloud");
  const { audit } = await import("@k2b/cloud/services");
  const { createHealthWebhook, deleteHealthWebhook, rotateHealthWebhookSecret } = await import("./health-webhooks");
  const webhook = await createHealthWebhook(input("https://alerts.example.test/hook"));
  const stored = async () =>
    (
      await sql<{ current: string | null; previous: string | null; until: Date | null }[]>`
        SELECT signing_secret_encrypted AS current, previous_signing_secret_encrypted AS previous,
          previous_signing_secret_expires_at AS until
        FROM gateway.health_webhooks WHERE id = ${webhook.id}::uuid
      `
    )[0];
  const record = spyOn(audit, "record");
  try {
    const before = await stored();
    record.mockRejectedValueOnce(new Error("audit store unavailable"));
    await expect(rotateHealthWebhookSecret(webhook.id, admin)).rejects.toThrow("audit store unavailable");
    expect(await stored()).toEqual(before);
    // The retry that follows still finds the original secret and moves it into the overlap.
    const renewed = await rotateHealthWebhookSecret(webhook.id, admin);
    const after = await stored();
    expect(renewed?.secret).toMatch(/^whsec_/);
    expect(after?.previous).toBe(before?.current ?? "missing");
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "gateway.webhook.secret_rotate",
        actor: admin,
        target: { type: "health_webhook", id: webhook.id },
      }),
      expect.anything(),
    );
  } finally {
    record.mockRestore();
    await deleteHealthWebhook(webhook.id);
  }
});

const natsTest = testFor("database", "nats");

natsTest(
  "a redelivered job sends the snapshot it was submitted with, under the same webhook-id",
  async () => {
    const { bindProcessSync, unbindProcessSync } = await import("@k2b/cloud");
    const { trace } = await import("@k2b/cloud/services");
    const { createSync } = await import("@k2b/sync");
    const { createHealthWebhook, deleteHealthWebhook, healthWebhookDeliveryJob, startHealthWebhookDelivery, stopHealthWebhookDelivery } =
      await import("./health-webhooks");
    const received: Received[] = [];
    const both = Promise.withResolvers<void>();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        received.push({
          method: request.method,
          id: request.headers.get("webhook-id"),
          timestamp: request.headers.get("webhook-timestamp"),
          signature: request.headers.get("webhook-signature"),
          body: await request.text(),
        });
        if (received.length === 2) both.resolve();
        return new Response(null, { status: 204 });
      },
    });
    const connection = await connectTestNats();
    const sync = createSync({
      connection,
      namespace: testSyncNamespace("alert-webhooks"),
      application: "gateway-ops",
      defaults: { replicas: 1 },
    });
    bindProcessSync(sync, connection);
    const webhook = await createHealthWebhook(input(`http://127.0.0.1:${server.port}/hook`));
    // The first attempt delivers and then fails inside Cloud, so the job is redelivered.
    const withSpan = trace.withSpan;
    const span = spyOn(trace, "withSpan").mockImplementationOnce(async (params, run) => {
      await withSpan(params, run);
      throw new Error("worker lost after delivery");
    });
    try {
      await startHealthWebhookDelivery();
      await healthWebhookDeliveryJob().submit({ key: `redelivery:${webhook.id}`, input: { webhookId: webhook.id, health } });
      const timer = setTimeout(() => both.reject(new Error("the job was not delivered twice")), 15_000);
      await both.promise.finally(() => clearTimeout(timer));
      const [first, second] = received;
      expect(first?.id).toMatch(/^msg_/);
      expect(second?.id).toBe(first?.id ?? "missing");
      // The health of this Cloud differs from the fixture, so a snapshot taken anew would change the body.
      expect([first?.body, second?.body]).toEqual([
        JSON.stringify({ mode: "scheduled", health }),
        JSON.stringify({ mode: "scheduled", health }),
      ]);
      for (const request of received) expect(await accepts(webhook.secret, request)).toBe(true);
    } finally {
      span.mockRestore();
      await stopHealthWebhookDelivery();
      unbindProcessSync();
      await sync.drain({ timeoutMs: 5_000 });
      await connection.drain();
      await deleteHealthWebhook(webhook.id);
      await server.stop(true);
    }
  },
  30_000,
);
