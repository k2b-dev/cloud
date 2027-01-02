import { expect, spyOn, test } from "bun:test";
import { err, unwrap } from "@k2b/stdlib";
import { factsOfSort } from "../../../../../scripts/fixtures/service-account-facts";
import { person } from "../../_internal/define-app.test-fixture";
import * as server from "../index";
import {
  type Authorized,
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineFamily,
  defineRule,
  grantRule,
  type PermissionRule,
  type RequestAuthority,
} from "../index";
import * as access from "./access";

// @ts-expect-error The public snapshot type was removed alongside its runtime exports.
export type RemovedSnapshot = import("../index").PermissionSet<"item">;
test("the server exposes only the context contract for resource decisions", () => {
  expect(server).not.toHaveProperty("resolvePermissionSet");
  expect(server).not.toHaveProperty("requirePermission");
});

const authority = (): RequestAuthority => ({
  actor: { kind: "user", user: person },
  accessSubject: { type: "user", userId: person.id },
  credentialKind: "session",
  scopes: [],
});
const facts = defineFactLoader({ name: "test.facts", load: async (_scope, ids) => new Map(ids.map((id) => [id, "admin" as const])) });
const book = defineRule({ name: "test.book", loader: facts, decide: (level) => level });
const other = defineRule({ name: "test.other", loader: facts, decide: () => "read" });

const scopedAuthority = (scopes: string[]): RequestAuthority => ({
  actor: {
    kind: "service_account",
    delegatedUser: null,
    scopes,
    serviceAccount: {
      id: person.id,
      name: "Context account",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  },
  accessSubject: { type: "service_account", serviceAccountId: person.id },
  credentialKind: "api_key",
  scopes,
});

test("application scopes raise the ceiling only for the application that opts in", async () => {
  for (const [scopes, expected] of [
    [["mail:read"], "read"],
    [["mail:write"], "write"],
    [["mail:admin"], "admin"],
    [["mail:*"], "admin"],
    [["read", "mail:write"], "write"],
    [["write", "mail:read"], "write"],
    [["other:admin", "other:*"], "none"],
  ] as const) {
    const caller = scopedAuthority([...scopes]);
    expect(await createPermissionContext(caller, { app: "mail" }).level(book, "A")).toBe(expected);
  }
  const caller = scopedAuthority(["mail:admin"]);
  expect(await createPermissionContext(caller).level(book, "A")).toBe("none");
  expect(await createPermissionContext(caller, { app: "chat" }).level(book, "A")).toBe("none");
  expect(await createPermissionContext(caller, { app: "mail", entry: {} }).level(book, "A")).toBe("admin");
  for (const app of ["", " ", "mail:admin"]) expect(() => createPermissionContext(authority(), { app })).toThrow();
});

test("the context applies the credential ceiling to facts, floors and grants while terminal denial ignores grants", async () => {
  const grants = spyOn(access, "getEffectivePermissions").mockResolvedValue(["admin", "admin", "none"]);
  const ids = [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000003",
    "00000000-0000-4000-8000-000000000004",
  ];
  const rule = grantRule({
    name: "ceilings",
    accessIds: () => [],
    pre: (_scope, id) => (id === ids[0] ? { deny: true } : id === ids[1] ? { floor: "write" } : undefined),
  });
  try {
    const context = createPermissionContext(scopedAuthority(["read"]));
    expect((await context.require(rule, ids[0]!, "read")).ok).toBe(false);
    grants.mockClear();
    expect((await context.requireMany(rule, ids.slice(1), "read")).ok).toBe(false);
    expect(await Promise.all(ids.map((id) => context.level(rule, id)))).toEqual(["none", "read", "read", "none"]);
    expect(grants).toHaveBeenCalledTimes(1);
    const input = grants.mock.calls[0]?.[0];
    expect(input && "resources" in input && input.resources[0]?.atLeast).toBe("write");
    expect(await context.level(book, "A")).toBe("read");
    expect(await createPermissionContext(scopedAuthority([])).level(book, "A")).toBe("none");
  } finally {
    grants.mockRestore();
  }
});

test("family decisions derive access from uncapped grants before each member is capped", async () => {
  const grants = spyOn(access, "getEffectivePermissions").mockResolvedValueOnce(["write"]).mockResolvedValueOnce(["read"]);
  const areas = defineFamily({
    name: "inventory.areas",
    members: ["report", "customers"],
    load: async (scope, db) => {
      const [raw] = await access.getEffectivePermissions({ resources: [{ subject: scope.accessSubject, accessIds: [person.id] }] }, db);
      const report = raw && access.hasPermission(raw, "write") ? raw : "none";
      return { report, customers: report === "none" ? "none" : "read" };
    },
  });
  try {
    const allowed = createPermissionContext(scopedAuthority(["read"]));
    expect((await allowed.require(areas, "customers", "read")).ok).toBe(true);
    expect(await allowed.level(areas, "report")).toBe("read");
    expect((await allowed.require(areas, "report", "write")).ok).toBe(false);
    const denied = createPermissionContext(scopedAuthority(["read"]));
    expect(await denied.level(areas, "report")).toBe("none");
    expect((await denied.require(areas, "customers", "read")).ok).toBe(false);
    expect(grants).toHaveBeenCalledTimes(2);
  } finally {
    grants.mockRestore();
  }
});

test("a settings write proof can guard grant changes without object administration", async () => {
  const settings = grantRule({ name: "inventory.settings", accessIds: () => [person.id] });
  const register = grantRule({ name: "inventory.register", accessIds: () => [] });
  const grants = spyOn(access, "getEffectivePermissions").mockImplementation(async (input) =>
    "resources" in input ? input.resources.map(({ accessIds }) => (Array.isArray(accessIds) && accessIds.length ? "write" : "none")) : [],
  );
  const changes: string[] = [];
  const change = (proof: Authorized<typeof settings, "write">, action: "add" | "remove") =>
    changes.push(`${action}:${authorizedId(proof, settings, "write")}`);
  const manage = async (scopes: string[], action: "add" | "remove") => {
    const context = createPermissionContext(scopedAuthority(scopes));
    expect((await context.require(register, person.id, "admin")).ok).toBe(false);
    const allowed = await context.require(settings, person.id, "write");
    if (allowed.ok) change(allowed.data, action);
    return allowed.ok;
  };
  try {
    for (const action of ["add", "remove"] as const) {
      expect(await manage(["read"], action)).toBe(false);
      expect(await manage(["write"], action)).toBe(true);
    }
    expect(changes).toEqual([`add:${person.id}`, `remove:${person.id}`]);
  } finally {
    grants.mockRestore();
  }
});

test("facts are shared across operation rules while decisions, minimums and errors stay separate", async () => {
  const observed: string[][] = [];
  const loader = defineFactLoader({
    name: "shared",
    load: async (_scope, ids) => {
      observed.push([...ids]);
      return new Map(ids.map((id) => [id, true]));
    },
  });
  const run = defineRule({ name: "run", loader, decide: () => "write" });
  const edit = defineRule({ name: "edit", loader, decide: () => "none" });
  const context = createPermissionContext(authority());
  expect((await context.require(run, "A", "write")).ok).toBe(true);
  expect(await context.require(edit, "A", "read", err.notFound("Book"))).toEqual({ ok: false, error: err.notFound("Book") });
  expect(await context.require(edit, "A", "admin")).toEqual({ ok: false, error: err.forbidden() });
  expect(await context.level(run, "A")).toBe("write");
  expect(observed).toEqual([["A"]]);
});

test("parallel and overlapping requests install pending entries before loader work", async () => {
  const batches: string[][] = [];
  const gate = Promise.withResolvers<void>();
  const loader = defineFactLoader({
    name: "overlap",
    load: async (_scope, ids) => {
      batches.push([...ids]);
      await gate.promise;
      return new Map(ids.map((id) => [id, true]));
    },
  });
  const rule = defineRule({ name: "overlap", loader, decide: () => "read" });
  const context = createPermissionContext(authority());
  const first = context.requireMany(rule, ["A", "B"], "read");
  const second = context.requireMany(rule, ["B", "C"], "read");
  const third = context.require(rule, "B", "read");
  gate.resolve();
  expect((await Promise.all([first, second, third])).every((result) => result.ok)).toBe(true);
  expect(batches).toEqual([["A", "B"], ["C"]]);
  expect(unwrap(await context.requireMany(rule, ["C", "A", "C"], "read")).map((value) => authorizedId(value, rule, "read"))).toEqual([
    "C",
    "A",
    "C",
  ]);
});

test("failed loads reject every waiter, evict their entries and permit a later retry", async () => {
  let calls = 0;
  const gate = Promise.withResolvers<void>();
  const failure = new Error("SQL failed");
  const loader = defineFactLoader({
    name: "retry",
    load: async (_scope, ids) => {
      calls++;
      if (calls === 1) {
        await gate.promise;
        throw failure;
      }
      return new Map(ids.map((id) => [id, true]));
    },
  });
  const rule = defineRule({ name: "retry", loader, decide: () => "read" });
  const context = createPermissionContext(authority());
  const pending = [context.require(rule, "A", "read"), context.require(rule, "A", "admin")];
  gate.resolve();
  expect(await Promise.allSettled(pending)).toEqual([
    { status: "rejected", reason: failure },
    { status: "rejected", reason: failure },
  ]);
  expect((await context.require(rule, "A", "read")).ok).toBe(true);
  expect(calls).toBe(2);
});

test("abort rejects all pending waiters and prevents later SQL even after loader completion", async () => {
  let calls = 0;
  const gate = Promise.withResolvers<void>();
  const loader = defineFactLoader({
    name: "abort",
    load: async (_scope, ids) => {
      calls++;
      await gate.promise;
      return new Map(ids.map((id) => [id, true]));
    },
  });
  const rule = defineRule({ name: "abort", loader, decide: () => "read" });
  const controller = new AbortController();
  const context = createPermissionContext(authority(), { signal: controller.signal });
  const pending = [context.require(rule, "A", "read"), context.require(rule, "A", "read")];
  const reason = new Error("Request ended");
  controller.abort(reason);
  expect((await Promise.allSettled(pending)).every((result) => result.status === "rejected" && result.reason === reason)).toBe(true);
  gate.resolve();
  await expect(context.require(rule, "B", "read")).rejects.toBe(reason);
  expect(calls).toBe(1);
});

test("missing facts deny, invalid IDs never load and canonical IDs share decisions", async () => {
  const seen: string[][] = [];
  const loader = defineFactLoader({
    name: "canonical",
    canonicalize: (id) => (id.startsWith("!") ? null : id.toLowerCase()),
    load: async (_scope, ids) => {
      seen.push([...ids]);
      return new Map(ids.filter((id) => id !== "missing").map((id) => [id, true]));
    },
  });
  const rule = defineRule({ name: "canonical", loader, decide: (value) => (value ? "read" : "admin") });
  const context = createPermissionContext(authority());
  expect((await context.require(rule, "!invalid", "read")).ok).toBe(false);
  expect((await context.require(rule, "missing", "read")).ok).toBe(false);
  const value = unwrap(await context.require(rule, "ABC", "read"));
  expect(authorizedId(value, rule, "read")).toBe("abc");
  const spread = { ...value, id: "other", level: "admin" };
  expect(() => authorizedId(spread, rule, "read")).toThrow("original authorization proof");
  expect(Object.isFrozen(value)).toBe(true);
  expect((await context.require(rule, "abc", "admin")).ok).toBe(false);
  expect(seen).toEqual([["missing"], ["abc"]]);
});

test("closed families load all members once, reject omissions, and retry a failed family", async () => {
  let calls = 0;
  const family = defineFamily({
    name: "areas",
    members: ["billing", "receipts"],
    load: async () => {
      calls++;
      return { billing: "write", receipts: "read" };
    },
  });
  const context = createPermissionContext(authority());
  expect(
    (await Promise.all([context.require(family, "billing", "write"), context.require(family, "receipts", "read")])).every(
      (result) => result.ok,
    ),
  ).toBe(true);
  expect(calls).toBe(1);
  let complete = false;
  const broken = defineFamily({
    name: "broken",
    members: ["one", "two"],
    // @ts-expect-error Every family member must be returned, including explicit denials.
    load: async () => {
      if (complete) return { one: "read", two: "read" };
      return { one: "read" };
    },
  });
  await expect(context.require(broken, "one", "read")).rejects.toThrow("Incomplete permission family");
  complete = true;
  expect((await context.require(broken, "two", "read")).ok).toBe(true);
});

test("authority is a frozen snapshot and executor and object cache identities are isolated", async () => {
  const input = authority();
  const original = input.accessSubject;
  let observed: RequestAuthority | undefined;
  const loader = defineFactLoader({
    name: "same name",
    load: async (scope, ids) => {
      observed = scope;
      return new Map(ids.map((id) => [id, scope.accessSubject === original ? ("none" as const) : ("read" as const)]));
    },
  });
  const rule = defineRule({ name: "same name", loader, decide: (level) => level });
  const context = createPermissionContext(input);
  input.accessSubject = { type: "user", userId: "changed" };
  expect(await context.level(rule, "A")).toBe("read");
  expect(observed?.accessSubject).toEqual(original);
  expect(Object.isFrozen(observed?.actor)).toBe(true);
  const different = defineRule({ name: "same name", loader, decide: () => "none" });
  expect(await context.level(different, "A")).toBe("none");
  const proof = unwrap(await context.require(rule, "A", "read"));
  expect(() => authorizedId(proof, different, "read")).toThrow("another rule");
  expect(await createPermissionContext(input).level(rule, "A")).toBe("read");
});

test("facts reuse the permission batch and receive typed entry metadata and the context signal", async () => {
  let calls = 0;
  const controller = new AbortController();
  const entry = { locale: "de", query: () => "answer" };
  const loader = defineFactLoader<string, { title: string }, typeof entry>({
    name: "entry",
    load: async (_scope, ids, _db, actual, signal) => {
      calls++;
      expect(actual).toBe(entry);
      expect(signal).toBe(controller.signal);
      return new Map(ids.map((id) => [id, { title: `${actual.locale}:${actual.query()}` }]));
    },
  });
  const rule = defineRule({ name: "entry.read", loader, decide: () => "read" });
  const options = { entry, signal: controller.signal };
  const context = createPermissionContext(authority(), options);
  expect((await context.requireMany(rule, ["A", "B"], "read")).ok).toBe(true);
  expect((await context.facts(loader, "A"))?.title).toBe("de:answer");
  expect((await context.factsMany(loader, ["A", "B"])).size).toBe(2);
  expect(calls).toBe(1);
});

test("synchronous loader failures reach waiters and may be retried", async () => {
  let calls = 0;
  const loader = defineFactLoader({
    name: "sync failure",
    load: () => {
      calls++;
      throw new Error("loader failed");
    },
  });
  const context = createPermissionContext(authority());
  await expect(context.facts(loader, "A")).rejects.toThrow("loader failed");
  await expect(context.facts(loader, "A")).rejects.toThrow("loader failed");
  expect(calls).toBe(2);
});

test("only the original proof covers its requested minimum, even when the grant is stronger", async () => {
  const context = createPermissionContext(authority());
  const read = unwrap(await context.require(book, "A", "read"));
  const write = unwrap(await context.require(book, "B", "write"));
  expect(authorizedId(write, book, "read")).toBe("B");
  expect(() => authorizedId(Object.assign({}, write, read), book, "write")).toThrow("original authorization proof");
  const writer = (proof: Authorized<typeof book, "write">) => authorizedId(proof, book, "write");
  expect(() => writer(Object.assign(read, write))).toThrow("Insufficient");
  // @ts-expect-error The runtime check also protects untyped consumers.
  expect(() => authorizedId(read, book, "write")).toThrow("Insufficient");
});

test("a caller's Array subclass cannot skip checks on denied IDs", async () => {
  class Ids extends Array<string> {
    override some() {
      return false;
    }
  }
  const context = createPermissionContext(authority());
  const ids = new Ids("A", "B");
  expect((await context.requireMany(other, ids, "write")).ok).toBe(false);
  expect([...(await context.factsMany(facts, ids)).keys()]).toEqual(["A", "B"]);
});

test("batch checks and fact lookups use indexed IDs even when the iterator omits a denial", async () => {
  const loader = defineFactLoader({
    name: "indexed",
    load: async () =>
      new Map([
        ["A", true],
        ["B", false],
      ]),
  });
  const rule = defineRule({ name: "indexed", loader, decide: (allowed) => (allowed ? "write" : "none") });
  const context = createPermissionContext(authority());
  const ids = ["A", "B"];
  for (const yielded of [["A", "A"], []]) {
    ids[Symbol.iterator] = () => yielded.values();
    expect((await context.requireMany(rule, ids, "write")).ok).toBe(false);
    expect([...(await context.factsMany(loader, ids)).keys()]).toEqual(["A", "B"]);
  }
});

test("plain facts are frozen in place before accessors and decisions", async () => {
  const raw: { grants: { level: access.PermissionLevel }[] } = { grants: [{ level: "read" }] };
  const loader = defineFactLoader({ name: "snapshot", load: async () => new Map([["A", raw]]) });
  const first = defineRule({ name: "first", loader, decide: (value) => value.grants[0]!.level });
  const second = defineRule({ name: "second", loader, decide: (value) => value.grants[0]!.level });
  const context = createPermissionContext(authority());
  expect(await context.level(first, "A")).toBe("read");
  expect(() => {
    raw.grants[0]!.level = "admin";
  }).toThrow();
  const single = await context.facts(loader, "A");
  const many = await context.factsMany(loader, ["A"]);
  expect(single).toBe(raw);
  expect(() => {
    // @ts-expect-error Single facts expose deeply readonly fields.
    single!.grants[0]!.level = "admin";
  }).toThrow();
  expect(() => {
    // @ts-expect-error Batch facts expose deeply readonly arrays.
    many.get("A")!.grants.push({ level: "admin" });
  }).toThrow();
  expect(await context.level(second, "A")).toBe("read");
});

test("unsupported denial fields reject before a decision and never invoke getters", async () => {
  class Blocked {
    blocked = true;
  }
  let reads = 0;
  let decisions = 0;
  for (const denial of [
    { [Symbol("blocked")]: true },
    {
      get blocked() {
        reads++;
        return true;
      },
    },
    Object.defineProperty({}, "blocked", { value: true }),
    new Blocked(),
    new Date(0),
  ]) {
    const loader = defineFactLoader({ name: "blocked", load: async () => new Map([["A", { nested: [denial] }]]) });
    const rule = defineRule({
      name: "blocked",
      loader,
      decide: () => {
        decisions++;
        return "admin";
      },
    });
    await expect(createPermissionContext(authority()).require(rule, "A", "admin")).rejects.toThrow("plain permission facts");
  }
  expect(reads).toBe(0);
  expect(decisions).toBe(0);
});

test("nested proxies and virtual thenables reject without running traps or decisions", async () => {
  let reads = 0;
  let decisions = 0;
  const target = {};
  const nested = new Proxy(target, {
    get() {
      reads++;
      return !Object.isFrozen(target);
    },
  });
  const virtual = new Proxy(
    { blocked: true },
    {
      get(value, key) {
        reads++;
        return key === "then" ? (resolve: (answer: object) => void) => resolve({ blocked: false }) : value.blocked;
      },
    },
  );
  for (const value of [{ nested }, virtual]) {
    const loader = defineFactLoader({ name: "blocked", load: async () => new Map([["A", value]]) });
    const rule = defineRule({
      name: "blocked",
      loader,
      decide: () => {
        decisions++;
        return "admin";
      },
    });
    await expect(createPermissionContext(authority()).require(rule, "A", "admin")).rejects.toThrow("plain permission facts");
  }
  expect(reads).toBe(0);
  expect(decisions).toBe(0);
});

test("load keeps its receiver and preserves null-prototype records", async () => {
  const loader = defineFactLoader({
    name: "Inventory",
    async load() {
      const record = { name: this.name.toLowerCase() };
      Object.setPrototypeOf(record, null);
      return new Map([["A", record]]);
    },
  });
  const result = await createPermissionContext(authority()).facts(loader, "A");
  expect(result?.name).toBe("inventory");
  expect(Object.getPrototypeOf(result!)).toBeNull();
});

test("a rejected promise fact is observed, evicted and retried without an unhandled rejection", async () => {
  let calls = 0;
  const loader = defineFactLoader<string, object>({
    name: "synchronous facts",
    load: async () => new Map([["A", ++calls === 1 ? Promise.reject(new Error("malformed fact")) : { level: "read" }]]),
  });
  const context = createPermissionContext(authority());
  await expect(context.facts(loader, "A")).rejects.toThrow("thenables");
  expect(await context.facts(loader, "A")).toEqual({ level: "read" });
  expect(calls).toBe(2);
  // Bun reports any unhandled rejection when the event loop advances.
  await Bun.sleep(0);
});

test("mixed malformed batches observe all native promises without calling overrides", async () => {
  let calls = 0;
  const loader = defineFactLoader<string, object>({
    name: "mixed",
    async load() {
      const rejected = () => Promise.reject(new Error("malformed fact"));
      const override = () => {
        calls++;
      };
      return new Map<string, object>([
        ["bad", () => false],
        ["one", Object.assign(rejected(), { then: override })],
        ["two", Object.assign(rejected(), { catch: override })],
      ]);
    },
  });
  await expect(createPermissionContext(authority()).factsMany(loader, ["bad", "one", "two"])).rejects.toThrow();
  await Bun.sleep(0);
  expect(calls).toBe(0);
});

test("a throwing promise species cannot leave a rejected sibling unobserved", async () => {
  class Broken extends Promise<void> {
    static override get [Symbol.species](): never {
      throw new Error("broken species");
    }
  }
  const loader = defineFactLoader<string, object>({
    name: "siblings",
    load: async () =>
      new Map<string, object>([
        ["A", new Broken((resolve) => resolve())],
        ["B", Promise.reject(new Error("rejected sibling"))],
      ]),
  });
  await expect(createPermissionContext(authority()).factsMany(loader, ["A", "B"])).rejects.toThrow("thenables");
  await Bun.sleep(0);
});

test("cancellation during warm cache resolution rejects every pending method", async () => {
  const controller = new AbortController();
  const context = createPermissionContext(authority(), { signal: controller.signal });
  await context.level(book, "A");
  const pending = [
    context.require(book, "A", "read"),
    context.requireMany(book, ["A"], "read"),
    context.level(book, "A"),
    context.facts(facts, "A"),
    context.factsMany(facts, ["A"]),
  ];
  const reason = new Error("cancelled");
  // Let the already resolved cache promises win the initial race.
  for (let turn = 0; turn < 6; turn++) await Promise.resolve();
  controller.abort(reason);
  for (const result of await Promise.allSettled(pending)) expect(result).toEqual({ status: "rejected", reason });
});

test("the context applies the credential ceiling for each actor and forwarded invocation", async () => {
  const level = (scope: RequestAuthority) => createPermissionContext(scope).level(book, "A");
  expect(await level(authority())).toBe("admin");
  const oauth = { ...authority(), credentialKind: "oauth", scopes: ["read"] } satisfies RequestAuthority;
  for (const scope of [
    oauth,
    {
      ...oauth,
      credentialKind: "invocation",
      actor: {
        ...oauth.actor,
        delegation: { kind: "invocation", callingAppId: "inventory", invocationId: "call", credentialKind: "oauth" },
      },
    },
  ] satisfies RequestAuthority[]) {
    const permissions = createPermissionContext(scope);
    expect(await permissions.level(book, "A")).toBe("read");
    expect((await permissions.require(book, "A", "write")).ok).toBe(false);
    expect((await permissions.require(book, "A", "admin")).ok).toBe(false);
    expect(await level({ ...scope, scopes: [] })).toBe("none");
    expect(await level({ ...scope, scopes: ["write"] })).toBe("write");
  }
  const account = scopedAuthority(["read"]);
  if (account.actor.kind !== "service_account") throw new Error("Expected account");
  const delegated = {
    ...account.actor,
    delegatedUser: person,
    serviceAccount: { ...account.actor.serviceAccount, owner: { kind: "person", userId: person.id }, access: "owner", managedBy: null },
  };
  const inherited = { ...account, accessSubject: authority().accessSubject, actor: delegated };
  for (const credentialKind of ["api_key", "oauth"] as const) {
    expect(await level({ ...inherited, credentialKind })).toBe("read");
    const forwarded = {
      ...inherited,
      credentialKind: "invocation",
      scopes: [],
      actor: { ...delegated, delegation: { kind: "invocation", callingAppId: "inventory", invocationId: "call", credentialKind } },
    } satisfies RequestAuthority;
    expect((await createPermissionContext(forwarded).require(book, "A", "write")).ok).toBe(false);
    expect(await level({ ...forwarded, actor: { ...forwarded.actor, scopes: [] } })).toBe("none");
    const unscoped = { ...forwarded.actor, scopes: [], unscoped: true as const };
    expect(await level({ ...forwarded, actor: unscoped })).toBe(credentialKind === "api_key" ? "admin" : "none");
  }
  const personalKey = { ...delegated, scopes: [], credentialId: "personal-key" };
  expect(await level({ ...inherited, scopes: [], actor: { ...personalKey, unscoped: true } })).toBe("admin");
  expect(await level({ ...inherited, scopes: [], actor: personalKey })).toBe("none");
  for (const kind of ["agent", "standalone", "resource_bound", "code"] as const) {
    const actor = { ...account.actor, serviceAccount: { ...account.actor.serviceAccount, ...factsOfSort(kind) } };
    expect(await level({ ...account, actor })).toBe("read");
    expect(
      await level({
        ...account,
        credentialKind: "invocation",
        scopes: [],
        actor: {
          ...actor,
          scopes: ["write"],
          delegation: {
            kind: "invocation",
            callingAppId: "inventory",
            invocationId: "call",
            credentialKind: kind === "code" ? "mandate" : "api_key",
          },
        },
      }),
    ).toBe("write");
  }
});

// Type contracts compile with the package and never execute.
const types = async () => {
  const context = createPermissionContext(authority());
  const read = unwrap(await context.require(book, "A", "read"));
  const write = unwrap(await context.require(book, "A", "write"));
  const admin = unwrap(await context.require(book, "A", "admin"));
  const reads = (_value: Authorized<typeof book, "read">) => undefined;
  const writes = (_value: Authorized<typeof book, "write">) => undefined;
  reads(write);
  reads(admin);
  writes(admin);
  enum Level {
    Read = "read",
  }
  type BrandedRead = "read" & { readonly brand: "permission" };
  const checkMinimum = async (minimum: BrandedRead, union: "write" | "read") => {
    const enumProof = unwrap(await context.require(book, "A", Level.Read));
    const enumBatch = unwrap(await context.requireMany(book, ["A"], Level.Read));
    const brandedProof = unwrap(await context.require(book, "A", minimum));
    const brandedBatch = unwrap(await context.requireMany(book, ["A"], minimum));
    const unionProof = unwrap(await context.require(book, "A", union));
    const unionBatch = unwrap(await context.requireMany(book, ["A"], union));
    // @ts-expect-error An enum Read member cannot prove Write.
    writes(enumProof);
    // @ts-expect-error Batch minima obey the same enum rule.
    writes(enumBatch[0]);
    // @ts-expect-error A branded Read minimum cannot prove Write.
    writes(brandedProof);
    // @ts-expect-error Batch minima obey the same branded rule.
    writes(brandedBatch[0]);
    // @ts-expect-error A union guarantees only its lowest minimum.
    writes(unionProof);
    // @ts-expect-error Batch unions guarantee only their lowest minimum.
    writes(unionBatch[0]);
  };
  void checkMinimum;
  // @ts-expect-error The expected rule is required.
  authorizedId(read);
  // @ts-expect-error The consumer must state its minimum.
  authorizedId(read, book);
  // @ts-expect-error A loader resolves a batch of synchronous facts.
  defineFactLoader<string, Promise<string>>({ name: "promise", load: async () => new Map() });
  // @ts-expect-error Inferred thenables are invalid facts.
  defineFactLoader({ name: "thenable", load: async () => new Map([["A", { then: () => undefined }]]) });
  defineRule({
    name: "readonly",
    loader: defineFactLoader({ name: "readonly", load: async () => new Map([["A", { nested: { blocked: true } }]]) }),
    decide(value) {
      // @ts-expect-error Decisions receive deeply readonly facts.
      value.nested.blocked = false;
      return "none";
    },
  });
  const dynamicMinimum = (level: "read" | "write") => context.require(book, "A", level);
  // @ts-expect-error A dynamic minimum only establishes the weakest guaranteed level.
  writes(unwrap(await dynamicMinimum("read")));
  const dynamicRule: PermissionRule = book;
  // @ts-expect-error Widening a rule must not mint a proof assignable to every operation.
  reads(unwrap(await context.require(dynamicRule, "A", "read")));
  // @ts-expect-error Narrow ID types require a canonicalizer that validates them.
  defineFactLoader<"A", boolean>({ name: "narrow", load: async () => new Map() });
  // @ts-expect-error A missing map entry is the only representation of absent facts.
  defineFactLoader<string, boolean | undefined>({ name: "undefined", load: async () => new Map() });
  // @ts-expect-error A read proof cannot authorize writing.
  writes(read);
  // @ts-expect-error A proof for another rule cannot authorize this operation.
  reads(unwrap(await context.require(other, "A", "read")));
  // @ts-expect-error A dynamic rule type erases the operation identity.
  const widened: Authorized<PermissionRule, "read"> = read;
  // @ts-expect-error None cannot produce an authorization proof.
  await context.require(book, "A", "none");
  // @ts-expect-error No mutable public decision exists.
  read.level = "admin";
  const family = defineFamily({ name: "typed family", members: ["one", "two"], load: async () => ({ one: "read", two: "none" }) });
  // @ts-expect-error Only the exact closed member union is accepted.
  await context.require(family, "three", "read");
  const pair = unwrap(await context.requireMany(book, ["A", "B"] as const, "read"));
  const tuple: readonly [Authorized<typeof book, "read">, Authorized<typeof book, "read">] = pair;
  // @ts-expect-error The tuple keeps its length.
  const wrong: readonly [Authorized<typeof book, "read">] = pair;
  // @ts-expect-error Grant rules require a literal identity.
  grantRule({ name: "dynamic" as string, accessIds: () => [] });
  void [widened, tuple, wrong];
  const needsEntry = defineFactLoader<string, boolean, { locale: string }>({
    name: "typed entry",
    load: async (_scope, ids, _db, entry) => new Map(ids.map((id) => [id, entry.locale.length > 0])),
  });
  const entryRule = defineRule({ name: "typed entry rule", loader: needsEntry, decide: () => "read" });
  // @ts-expect-error An entry-free context cannot use a loader that requires metadata.
  await context.facts(needsEntry, "A");
  // @ts-expect-error Rules retain their loader's entry requirement.
  await context.require(entryRule, "A", "read");
  const typed = createPermissionContext(authority(), { entry: { locale: "en" } });
  await typed.require(entryRule, "A", "read");
  await typed.require(grantRule({ name: "plain", accessIds: () => [] }), "A", "read");
  await typed.requireMany(family, ["one", "two"], "read");
  await typed.level(book, "A");
  await typed.facts(facts, "A");
  await typed.factsMany(facts, ["A"]);
  const mismatched = createPermissionContext(authority(), { entry: { locale: 7 } });
  // @ts-expect-error Entry metadata must match the loader.
  await mismatched.facts(needsEntry, "A");
  // @ts-expect-error Entry metadata must also match through requireMany.
  await mismatched.requireMany(entryRule, ["A"], "read");
  // @ts-expect-error A typed entry is required when the generic is supplied explicitly.
  createPermissionContext<{ locale: string }>(authority());
};
void types;
