import { afterAll, beforeAll, expect } from "bun:test";
import { bindProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import type { CapabilityExecutionContext, DashboardWidgetSize, User } from "@k2b/cloud/contracts";
import { createSync } from "@k2b/sync";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { connectTestNats, testFor, testInfra, testSyncNamespace } from "../../../../../scripts/fixtures/test-infra";
import { timingUser } from "../../../../../scripts/fixtures/widget-timing";
import { gatewayOpsCapabilities } from "./capabilities";

// What the platform health tile costs: the same few statements in every size and for every call (DATA-13).
const platformTest = testFor("database", "nats", "valkey");
let admin: User;
// the router snapshots come through the platform's sync, as in a running app
const syncNamespace = testSyncNamespace("health-tile");
let connection: Awaited<ReturnType<typeof connectTestNats>> | undefined;
let sync: ReturnType<typeof createSync> | undefined;

beforeAll(async () => {
  if (!testInfra.database || !testInfra.nats || !testInfra.valkey) return;
  admin = await timingUser({ admin: true });
  connection = await connectTestNats();
  sync = createSync({ connection, namespace: syncNamespace, application: "gateway-ops", defaults: { replicas: 1 } });
  bindProcessSync(sync);
  await sync.ready();
});
afterAll(async () => {
  if (admin) await sql`DELETE FROM auth.users WHERE id = ${admin.id}::uuid`;
  if (!connection) return;
  await sync?.drain({ timeoutMs: 5_000 });
  unbindProcessSync();
  // the runner's NATS housekeeping removes this test namespace's streams
  await connection.drain();
});

const read = async (size?: DashboardWidgetSize) => {
  const accessSubject = { type: "user" as const, userId: admin.id };
  const context: CapabilityExecutionContext = {
    actor: { kind: "user", user: admin },
    accessSubject,
    authority: { actor: { kind: "user", user: admin }, accessSubject, credentialKind: "session", scopes: [] },
    user: admin,
    locale: "de",
    requestId: "health-tile",
    origin: "http",
    signal: new AbortController().signal,
    ...(size ? { widget: { size } } : {}),
  };
  const result = await gatewayOpsCapabilities.queries.health.run({}, context);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

platformTest("the tile reads the same few statements in every size and for every call", async () => {
  const meter = await meterSql();
  try {
    await read("medium");
    const counts = [];
    for (const size of ["small", "medium", undefined] as const) counts.push(await meter.during(() => read(size)));
    expect(counts.map((statements) => statements.length)).toEqual(Array(3).fill(HEALTH_STATEMENTS));
  } finally {
    await meter.close();
  }
});

/**
 * The registered apps, the last 24 hours of rollups, the Grids SLO windows and the AI signal: four statements.
 */
const HEALTH_STATEMENTS = 4;
