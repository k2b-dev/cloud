import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { person } from "../_internal/define-app.test-fixture";
import type { CloudResourceRef } from "../contracts";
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
  expect(await response.json()).toEqual({
    items: [
      { ref: { type: "demo.item", id: "b" }, title: "Title of b", href: "/app/demo/b", openedAt: rows[0]!.openedAt },
      { ref: { type: "demo.item", id: "a" }, title: "Title of a", href: "/app/demo/a", openedAt: rows[1]!.openedAt },
    ],
  });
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
      read: async (params) =>
        params.ref.id === "slow" ? new Promise(() => {}) : { ref: params.ref, title: "Fast", href: "/app/demo/fast" },
    },
    50,
  );
  const body = (await (await api.request("/search/recent")).json()) as { items: { title: string }[] };
  expect(body.items.map((item) => item.title)).toEqual(["Fast"]);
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
