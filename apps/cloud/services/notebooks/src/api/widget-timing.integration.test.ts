import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { testFor } from "../../../../../../scripts/fixtures/test-infra";
import { timeWidgetHandler, timingUser } from "../../../../../../scripts/fixtures/widget-timing";
import { notebooksCapabilities } from "../capabilities";
import { withAuthority } from "../permissions.test-fixture";

// The time of the dashboard widget for the recent notes, against the test Postgres: data for the dashboard's server-render
// budget (scripts/fixtures/widget-timing.ts prints p50 and p95 into the CI log).
testFor("database")("notebooks/recent is timed over 20 calls in its largest size", async () => {
  const user = await timingUser({ admin: false });
  const context: CapabilityExecutionContext = withAuthority({
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: user.id },
    user,
    locale: "de",
    requestId: "widget-timing",
    origin: "http",
    signal: new AbortController().signal,
    widget: { size: "large" },
  });
  await timeWidgetHandler({
    key: "notebooks/recent",
    user,
    size: "large",
    handler: async () => {
      const result = await notebooksCapabilities.queries.recent.run({}, context);
      return Response.json(result.ok ? result.data : { error: result.error }, { status: result.ok ? 200 : 500 });
    },
  });
});
