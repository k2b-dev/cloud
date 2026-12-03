import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { testFor } from "../../../scripts/fixtures/test-infra";
import { timeWidgetHandler, timingUser } from "../../../scripts/fixtures/widget-timing";
import { gatewayOpsCapabilities } from "./capabilities";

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
  await timeWidgetHandler({
    key: "gateway-ops/health",
    user,
    size: "medium",
    handler: async () => {
      const result = await gatewayOpsCapabilities.queries.health.run({}, context);
      return Response.json(result.ok ? result.data : { error: result.error }, { status: result.ok ? 200 : 500 });
    },
  });
});
