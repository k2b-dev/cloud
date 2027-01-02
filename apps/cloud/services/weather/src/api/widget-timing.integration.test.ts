import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { testFor } from "../../../../../../scripts/fixtures/test-infra";
import { timeWidgetHandler, timingUser } from "../../../../../../scripts/fixtures/widget-timing";
import { weatherCapabilities } from "../capabilities";

// The time of the dashboard widget for the current weather (no saved place, so no forecast request), against the test Postgres: data for the dashboard's server-render
// budget (scripts/fixtures/widget-timing.ts prints p50 and p95 into the CI log).
testFor("database")("weather/current is timed over 20 calls in its largest size", async () => {
  const user = await timingUser({ admin: false });
  const signIn = { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } };
  const context: CapabilityExecutionContext = {
    ...signIn,
    authority: { ...signIn, credentialKind: "session", scopes: [] },
    user,
    locale: "de",
    requestId: "widget-timing",
    origin: "http",
    signal: new AbortController().signal,
    widget: { size: "large" },
  };
  await timeWidgetHandler({
    key: "weather/current",
    user,
    size: "large",
    handler: async () => {
      const result = await weatherCapabilities.queries.current.run({}, context);
      return Response.json(result.ok ? result.data : { error: result.error }, { status: result.ok ? 200 : 500 });
    },
  });
});
