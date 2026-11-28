import { afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { Hono } from "hono";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { NDJSON_CONTENT_TYPE } from "../browser/ndjson";
import type { CapabilityCaller } from "../capabilities/server-invoke";
import type { WidgetStreamLine } from "../contracts/widgets";
import * as settings from "../services/settings";
import { loadWidgetsWithin, type WidgetLoadRequest } from "./widgets-within";
import { answer, core, never, prepareSigner, user } from "./widgets-within.test-fixture";

useUnitClients();

// The contract of a dashboard's server render with Core's real widget route: what answers within the page's budget is
// the line the browser's stream would get, what does not is pending (and the provider call ends), forbidden and empty
// pass through. Providers are invented; the budget is the test's.

const requests: WidgetLoadRequest[] = [
  { id: "a", key: "spaces/today", size: "medium" },
  { id: "b", key: "weather/current", size: "small" },
  { id: "c", key: "quotes/quote" },
  { id: "d", key: "notebooks/recent", size: "medium", settings: { limit: "5" } },
];
/** The lines of the browser's own stream for the same entries, read to the end. */
const streamed = async (api: Hono, entries: readonly WidgetLoadRequest[]) => {
  const response = await api.request("/api/widgets/v1", {
    method: "POST",
    headers: { authorization: "Bearer session", accept: NDJSON_CONTENT_TYPE, "content-type": "application/json" },
    body: JSON.stringify({ widgets: entries }),
  });
  const lines = (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((text): WidgetStreamLine => JSON.parse(text));
  return Object.fromEntries(lines.flatMap((line) => (line.type === "widget" && line.id ? [[line.id, line]] : [])));
};
const withoutTime = (lines: Record<string, WidgetStreamLine>) =>
  Object.fromEntries(Object.entries(lines).map(([id, line]) => [id, { ...line, ms: 0 }]));

const appUrl = spyOn(settings, "get").mockResolvedValue("https://cloud.test");
// the key is made once before any budget runs: a slow machine making it must not eat a test's budget
beforeAll(prepareSigner);
afterEach(() => appUrl.mockClear());

test("widgets that answer within the budget arrive as the same lines the browser's stream gets", async () => {
  const { api, caller } = core({
    spaces: answer("Heute"),
    weather: async () => new Response(null, { status: 204 }),
    quotes: async () => new Response(null, { status: 403 }),
    notebooks: answer("Zuletzt"),
  });
  const within = await loadWidgetsWithin(caller, requests, { budgetMs: 2_000 });
  expect(within.pending).toEqual([]);
  expect(withoutTime(within.answered)).toEqual(withoutTime(await streamed(api, requests)));
  // empty and forbidden pass through as they are: the frame shows what the widget said, not a failure
  expect(within.answered.b?.status).toBe("empty");
  expect(within.answered.c?.status).toBe("forbidden");
  expect(within.answered.a).toMatchObject({ status: "ok", key: "spaces/today", widget: { title: "Heute" } });
});

test("a widget that misses the budget is pending, not failed, and Core stops waiting for it", async () => {
  // the two that answer do so at once and the two that miss never answer, so the result does not depend on how fast
  // the machine is: the budget only ends the wait for the two that never come
  const { caller, aborted } = core({ spaces: answer("Heute"), weather: never, quotes: answer("Zitat"), notebooks: never });
  const within = await loadWidgetsWithin(caller, requests, { budgetMs: 1_000 });
  expect(Object.keys(within.answered).sort()).toEqual(["a", "c"]);
  // exactly the entries still owed, with their size and settings, for the browser to ask again
  expect(within.pending).toEqual([requests[1]!, requests[3]!]);
  for (let wait = 0; wait < 50 && aborted.length < 2; wait++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(aborted.sort()).toEqual(["notebooks", "weather"]);
});

test("a request Core refuses leaves every entry pending for the browser", async () => {
  const { caller } = core({ spaces: answer("Heute"), weather: answer("Wetter"), quotes: answer("Zitat"), notebooks: answer("Zuletzt") });
  const refusing: CapabilityCaller = {
    ...caller,
    transport: async () => Response.json({ message: "Widget registry is currently unavailable" }, { status: 503 }),
  };
  expect(await loadWidgetsWithin(refusing, requests, { budgetMs: 2_000 })).toEqual({ answered: {}, pending: requests });
  expect(await loadWidgetsWithin(caller, [], { budgetMs: 2_000 })).toEqual({ answered: {}, pending: [] });
});

test("the request carries the person's own credentials and locale to Core's widget stream", async () => {
  let seen: Request | undefined;
  const { caller } = core({});
  await loadWidgetsWithin(
    {
      ...caller,
      requestId: "req-1",
      transport: async (request) => {
        seen = request;
        return new Response(`${JSON.stringify({ type: "start", widgets: [] })}\n${JSON.stringify({ type: "done", status: "complete" })}\n`);
      },
    },
    requests.slice(0, 1),
    { budgetMs: 2_000 },
  );
  expect(seen?.method).toBe("POST");
  expect(new URL(seen!.url).pathname).toBe("/api/widgets/v1");
  expect(seen?.headers.get("authorization")).toBe("Bearer session");
  expect(seen?.headers.get("x-request-id")).toBe("req-1");
  expect(seen?.headers.get("accept")).toBe(NDJSON_CONTENT_TYPE);
  expect(await seen?.json()).toEqual({ widgets: requests.slice(0, 1) });
});

test("only a person's own credentials ask, and the budget is a positive number of milliseconds", async () => {
  const { caller } = core({ spaces: answer("Heute"), weather: answer("Wetter"), quotes: answer("Zitat"), notebooks: answer("Zuletzt") });
  const person = { authorization: caller.authorization, transport: caller.transport };
  // an app, a mandate, a workload or an in-process authority is not the person who sees the dashboard
  for (const other of [
    { app: { appId: "dashboard" } },
    { workload: { appId: "dashboard" } },
    { mandate: { id: "m", revision: 1, callingAppId: "dashboard" } },
    {
      authority: {
        actor: { kind: "user" as const, user },
        accessSubject: { type: "user" as const, userId: user.id },
        credentialKind: "session" as const,
        scopes: [],
      },
    },
  ])
    await expect(loadWidgetsWithin({ ...person, ...other }, requests, { budgetMs: 2_000 })).rejects.toThrow(
      "Use exactly one person authority source",
    );
  await expect(loadWidgetsWithin({ transport: caller.transport }, requests, { budgetMs: 2_000 })).rejects.toThrow(
    "Use exactly one person authority source",
  );
  for (const budgetMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    await expect(loadWidgetsWithin(person, requests, { budgetMs })).rejects.toThrow("budgetMs");
});
