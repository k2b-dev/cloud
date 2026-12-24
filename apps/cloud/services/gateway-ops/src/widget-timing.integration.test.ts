import { afterAll, beforeAll } from "bun:test";
import { bindProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { createSync } from "@k2b/sync";
import { connectTestNats, testFor, testInfra, testSyncNamespace } from "../../../../../scripts/fixtures/test-infra";
import { timeWidgetHandler, timingUser } from "../../../../../scripts/fixtures/widget-timing";
import { gatewayOpsCapabilities } from "./capabilities";

let connection: Awaited<ReturnType<typeof connectTestNats>> | undefined;
let sync: ReturnType<typeof createSync> | undefined;
beforeAll(async () => {
  if (!testInfra.database || !testInfra.nats || !testInfra.valkey) return;
  connection = await connectTestNats();
  sync = createSync({ connection, namespace: testSyncNamespace("widget-timing"), application: "gateway-ops", defaults: { replicas: 1 } });
  bindProcessSync(sync);
  await sync.ready();
});
afterAll(async () => {
  try {
    await sync?.drain({ timeoutMs: 5_000 });
  } finally {
    unbindProcessSync();
    await connection?.drain();
  }
});

// The time of the dashboard widget for the platform health, against the test Postgres: data for the dashboard's server-render
// budget (scripts/fixtures/widget-timing.ts prints p50 and p95 into the CI log).
testFor(
  "database",
  "nats",
  "valkey",
)("gateway-ops/health is timed over 20 calls in its largest size", async () => {
  const user = await timingUser({ admin: true });
  const accessSubject = { type: "user" as const, userId: user.id };
  const context: CapabilityExecutionContext = {
    actor: { kind: "user", user },
    accessSubject,
    authority: { actor: { kind: "user", user }, accessSubject, credentialKind: "session", scopes: [] },
    user,
    locale: "de",
    requestId: "widget-timing",
    origin: "http",
    signal: new AbortController().signal,
    widget: { size: "medium" },
  };
  try {
    await timeWidgetHandler({
      key: "gateway-ops/health",
      user,
      size: "medium",
      handler: async () => {
        const result = await gatewayOpsCapabilities.queries.health.run({}, context);
        return Response.json(result.ok ? result.data : { error: result.error }, { status: result.ok ? 200 : 500 });
      },
    });
  } finally {
    await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  }
});
