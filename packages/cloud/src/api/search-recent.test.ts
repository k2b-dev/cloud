import { expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { compileCapabilities } from "../_internal/capabilities";
import { person } from "../_internal/define-app.test-fixture";
import type { CapabilityRegistryEntry, CloudResourceRef, CloudResourceView } from "../contracts";
import { defineCapabilities, UniversalSearchDataSchema, UniversalSearchInputSchema } from "../contracts/capabilities";
import type { AuthContext } from "../server";
import { SEARCH_RECENT_SHOWN } from "./search/recent-schemas";
import { createSearchRecentRoutes } from "./search-recent";

useUnitClients();

const signedIn: MiddlewareHandler<AuthContext> = async (c, next) => {
  c.set("actor", { kind: "user", user: person });
  c.set("accessSubject", { type: "user", userId: person.id });
  c.set("user", person);
  c.set("credentialKind", "session");
  c.set("credentialScopes", []);
  await next();
};
const signedOut: MiddlewareHandler<AuthContext> = async (c) => c.json({ message: "Authentication required" }, 401);

/** An app whose search declares lookups or not, with one Action on its items that asks because it cannot be undone. */
const demoApp = (lookup: boolean): CapabilityRegistryEntry => ({
  appId: "demo",
  appName: "Demo",
  appIcon: "ti ti-box",
  appDescription: "",
  endpoint: "http://demo:3000/api/_internal/capabilities/v1",
  manifest: compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "A test item." } },
      queries: {
        search: {
          title: "Search items",
          description: "Find test items.",
          input: UniversalSearchInputSchema,
          data: UniversalSearchDataSchema,
          openWorld: false,
          universalSearch: {
            tags: [
              ...(lookup ? [{ tag: "lookup", title: "Lookups", description: "Mixed lookups." }] : []),
              { tag: "item", title: "Items", description: "Test items." },
            ],
            ...(lookup ? { lookup: true } : {}),
          },
          run: async () => ok({ data: [] }),
        },
      },
      actions: {
        "item.close": {
          title: "Close",
          description: "Close an item.",
          target: "item",
          input: z.object({}).strict(),
          data: z.object({}).strict(),
          destructive: true,
          openWorld: false,
          idempotency: "required",
          review: async () =>
            ok({
              locale: "en",
              sentence: { action: "Close", running: "Closing", done: "Closed", confirm: "Close", decline: "Cancel" },
              slots: {},
            }),
          run: async () => ok({ data: {} }),
        },
      },
    }),
  ).manifest,
});

type Stored = { userId: string; ref: CloudResourceRef; openedAt: string };
const fixture = (options: { read?: (ref: CloudResourceRef) => Promise<{ title: string; href: string; context?: string } | null> } = {}) => {
  const rows: Stored[] = [];
  const reads: { ref: CloudResourceRef; userId?: string; locale?: string }[] = [];
  const store = {
    remember: async (userId: string, ref: CloudResourceRef) => {
      rows.unshift({ userId, ref, openedAt: new Date(Date.UTC(2026, 10, 29, 12, rows.length)).toISOString() });
    },
    list: async (userId: string, limit: number) => rows.filter((row) => row.userId === userId).slice(0, limit),
    clear: async (userId: string) => {
      for (let index = rows.length - 1; index >= 0; index--) if (rows[index]!.userId === userId) rows.splice(index, 1);
    },
  };
  const routes = (authenticate = signedIn) =>
    createSearchRecentRoutes(
      {
        authenticate,
        store,
        getCapability: async (appId) => (appId === "demo" ? demoApp(false) : null),
        read: async (params) => {
          const authority = params.authority as { accessSubject?: { userId?: string } };
          reads.push({ ref: params.ref, userId: authority.accessSubject?.userId, locale: params.locale });
          const found = await (options.read ?? (async (ref) => ({ title: `Title of ${ref.id}`, href: `/app/demo/${ref.id}` })))(params.ref);
          return found ? { ref: params.ref, ...found } : null;
        },
      },
      1_000,
    );
  return { rows, reads, store, routes };
};
const open = (routes: ReturnType<ReturnType<typeof fixture>["routes"]>, ref: unknown) =>
  routes.request("/search/recent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref }) });

test("an opened hit is remembered as a reference only and listed newest first under the title its reader names now", async () => {
  const { rows, reads, routes } = fixture();
  const api = routes();
  for (const id of ["a", "b"]) expect((await open(api, { type: "demo.item", id })).status).toBe(204);
  // Core keeps no title or link a reader could later contradict.
  expect(rows.map((row) => Object.keys(row).sort())).toEqual([
    ["openedAt", "ref", "userId"],
    ["openedAt", "ref", "userId"],
  ]);
  const response = await api.request("/search/recent", { headers: { "accept-language": "de" } });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("private, no-store");
  // an app without search lookups names its rows through its reader: no place, no Actions
  const row = (id: string, openedAt: string) => ({
    appId: "demo",
    appName: "Demo",
    appIcon: "ti ti-box",
    typeName: "Item",
    readable: false,
    ref: { type: "demo.item", id },
    title: `Title of ${id}`,
    href: `/app/demo/${id}`,
    openedAt,
  });
  expect(await response.json()).toEqual({ items: [row("b", rows[0]!.openedAt), row("a", rows[1]!.openedAt)] });
  // Each reference is read as the person who asks, in their language.
  expect(reads).toEqual([
    { ref: { type: "demo.item", id: "b" }, userId: person.id, locale: "de" },
    { ref: { type: "demo.item", id: "a" }, userId: person.id, locale: "de" },
  ]);
});

test("a hit the person can no longer read, one that is gone, and a reader that fails are left out; the rest still shows", async () => {
  const { routes } = fixture({
    read: async (ref) => {
      if (ref.id === "revoked" || ref.id === "deleted") return null;
      if (ref.id === "broken") throw new Error("reader failed");
      return { title: "Still readable", href: "/app/demo/ok", context: "Item in Demo" };
    },
  });
  const api = routes();
  for (const id of ["ok", "revoked", "broken", "deleted"]) await open(api, { type: "demo.item", id });
  const body = (await (await api.request("/search/recent")).json()) as {
    items: { ref: CloudResourceRef; title: string; context?: string }[];
  };
  expect(body.items).toEqual([
    expect.objectContaining({ ref: { type: "demo.item", id: "ok" }, title: "Still readable", context: "Item in Demo" }),
  ]);
});

test("a reader that does not answer in time reads like a missing hit instead of holding the list", async () => {
  const { store } = fixture();
  await store.remember(person.id, { type: "demo.item", id: "slow" });
  await store.remember(person.id, { type: "demo.item", id: "fast" });
  const api = createSearchRecentRoutes(
    {
      authenticate: signedIn,
      store,
      getCapability: async () => demoApp(false),
      read: async (params) =>
        params.ref.id === "slow" ? new Promise(() => {}) : { ref: params.ref, title: "Fast", href: "/app/demo/fast" },
    },
    50,
  );
  const body = (await (await api.request("/search/recent")).json()) as { items: { title: string }[] };
  expect(body.items.map((item) => item.title)).toEqual(["Fast"]);
});

test("an app with search lookups describes all of its references in one call, as its search rows, as the person", async () => {
  const { store } = fixture();
  for (const id of ["gone", "a", "b"]) await store.remember(person.id, { type: "demo.item", id });
  await store.remember(person.id, { type: "other.thing", id: "x" });
  const calls: { appId: string; capabilityId: string; input: unknown; userId?: string }[] = [];
  const view = (id: string): CloudResourceView => ({
    ref: { type: "demo.item", id },
    tag: "item",
    title: `Item ${id}`,
    context: "Alice",
    location: "Inbox",
    preview: `About ${id}`,
    metadata: [{ label: "Date", value: "2026-11-12", format: "date" }],
    links: [{ rel: "open", href: `/app/demo/${id}` }],
    actions: [{ action: "item.close", input: {}, primary: true }],
  });
  const api = createSearchRecentRoutes(
    {
      authenticate: signedIn,
      store,
      getCapability: async (appId) => (appId === "demo" ? demoApp(true) : null),
      dispatch: async (params) => {
        const authority = params.authority as { accessSubject?: { userId?: string } };
        calls.push({
          appId: params.appId,
          capabilityId: params.capabilityId,
          input: params.input,
          userId: authority.accessSubject?.userId,
        });
        // "gone" is deleted or no longer readable; a row nobody asked for cannot enter the person's list
        return Response.json({
          data: [
            view("a"),
            view("b"),
            view("stranger"),
            { ...view("a"), ref: { type: "other.item", id: "a" } },
            { ...view("b"), ref: { type: "demo.foreign", id: "b" } },
          ],
        });
      },
      read: async () => {
        throw new Error("an app with lookups is not read through its reader");
      },
    },
    1_000,
  );
  const body = (await (await api.request("/search/recent", { headers: { "accept-language": "en" } })).json()) as {
    items: Record<string, unknown>[];
  };
  expect(calls).toEqual([
    {
      appId: "demo",
      capabilityId: "search",
      input: {
        query: "",
        tags: [],
        refs: [
          { type: "demo.item", id: "b" },
          { type: "demo.item", id: "a" },
          { type: "demo.item", id: "gone" },
        ],
        limit: 3,
      },
      userId: person.id,
    },
  ]);
  // newest first, each the row the search shows: what and where it is, its own date and its Actions with Cloud's reason
  expect(body.items.map((item) => (item.ref as CloudResourceRef).id)).toEqual(["b", "a"]);
  expect(body.items[0]).toMatchObject({
    appName: "Demo",
    tag: "item",
    typeName: "Item",
    location: "Inbox",
    context: "Alice",
    preview: "About b",
    metadata: [{ label: "Date", value: "2026-11-12", format: "date" }],
    actions: [{ action: "item.close", label: "Close", primary: true, ask: "cannot_undo" }],
  });
});

test("lookup apps without per-row tags keep their Query's first tag on recent rows", async () => {
  const { store } = fixture();
  const view: CloudResourceView = {
    ref: { type: "demo.item", id: "legacy" },
    title: "Legacy lookup item",
    links: [{ rel: "open", href: "/app/demo/legacy" }],
  };
  await store.remember(person.id, view.ref);
  const api = createSearchRecentRoutes(
    {
      authenticate: signedIn,
      store,
      getCapability: async () => demoApp(true),
      dispatch: async () => Response.json({ data: [view] }),
    },
    1_000,
  );
  expect(await (await api.request("/search/recent")).json()).toMatchObject({
    items: [{ ref: view.ref, title: view.title, tag: "lookup" }],
  });
});

test("the list asks at most the shown number of readers", async () => {
  const { reads, store, routes } = fixture();
  for (let index = 0; index < 20; index++) await store.remember(person.id, { type: "demo.item", id: `i${index}` });
  const body = (await (await routes().request("/search/recent")).json()) as { items: unknown[] };
  expect(body.items).toHaveLength(SEARCH_RECENT_SHOWN);
  expect(reads).toHaveLength(SEARCH_RECENT_SHOWN);
});

test("clearing forgets only the person's own entries", async () => {
  const { rows, store, routes } = fixture();
  await store.remember("someone-else", { type: "demo.item", id: "theirs" });
  await store.remember(person.id, { type: "demo.item", id: "mine" });
  expect((await routes().request("/search/recent", { method: "DELETE" })).status).toBe(204);
  expect(rows.map((row) => row.ref.id)).toEqual(["theirs"]);
  expect(await (await routes().request("/search/recent")).json()).toEqual({ items: [] });
});

test("an invalid reference is refused, and a signed-out caller reaches none of the routes", async () => {
  const { rows, routes } = fixture();
  for (const ref of [{ type: "not a type", id: "x" }, { type: "demo.item", id: "" }, { type: "demo.item", id: "x".repeat(513) }, null])
    expect((await open(routes(), ref)).status).toBe(400);
  const api = routes(signedOut);
  expect((await open(api, { type: "demo.item", id: "a" })).status).toBe(401);
  expect((await api.request("/search/recent")).status).toBe(401);
  expect((await api.request("/search/recent", { method: "DELETE" })).status).toBe(401);
  expect(rows).toEqual([]);
});
