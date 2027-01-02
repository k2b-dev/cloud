import { afterEach, expect, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { assertDiscussionContainersPage, assertResourceView } from "../capabilities/testing";
import {
  CapabilityCatalogAppSchema,
  CapabilityManifestSchema,
  type CapabilityResourceTypeDefinition,
  CapabilityResourceTypeManifestSchema,
  CloudResourceReaderViewSchema,
  defineCapabilities,
  type ResourcePrincipal,
} from "../contracts/capabilities";
import {
  DiscussionActivityDataSchema,
  DiscussionActivityInputSchema,
  DiscussionContainersDataSchema,
  DiscussionContainersInputSchema,
  discussionContainersPageIssues,
  discussionsIssues,
  ResourceActivityEventSchema,
} from "../contracts/discussions";
import { typeViewIssues } from "../contracts/resource-types";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { capabilityHash, compileCapabilities, invokeCompiledCapability, validateCapabilityResult } from "./capabilities";
import { resolveLiveCapabilityRegistryEntry } from "./registry";
import * as resourcePrincipals from "./resource-principals";

afterEach(() => activePrincipals?.mockRestore());
let activePrincipals: ReturnType<typeof spyOn<typeof resourcePrincipals, "activeResourcePrincipals">>;

const idInput = z.object({ id: z.string().min(1).max(512).describe("Resource ID.") }).strict();
const view = { title: "Inventory", permission: "read" as const };
const parent = { ref: { type: "inventory.collection", id: "collection-1" }, title: "Collection" };
const reader = (contained = false) => ({
  title: "Read",
  description: "Read the authorized resource.",
  input: idInput,
  data: z
    .object({
      view: contained ? CloudResourceReaderViewSchema.required({ container: true }) : CloudResourceReaderViewSchema,
      item: z.object({ id: z.string() }),
    })
    .strict(),
  openWorld: false,
  run: async () => ok({ data: { view: { ...view, ...(contained ? { container: parent } : {}) }, item: { id: "item-1" } } }),
});
const definitions = defineCapabilities({
  protocolVersion: 3,
  types: {
    collection: { title: "Collection", description: "An inventory collection.", reader: "collection.read" },
    item: { title: "Item", description: "An inventory item.", reader: "item.read", container: "collection" },
  },
  discussions: { item: "item", containers: "collection.list", activity: "collection.activity" },
  queries: {
    "collection.read": reader(),
    "item.read": reader(true),
    "collection.list": {
      title: "Collections",
      description: "List readable collections.",
      input: DiscussionContainersInputSchema,
      data: DiscussionContainersDataSchema,
      openWorld: false,
      run: async () => ok({ data: { items: [], next: null }, page: { hasMore: false as const } }),
    },
    "collection.activity": {
      title: "Activity",
      description: "Read authorized activity.",
      input: DiscussionActivityInputSchema,
      data: DiscussionActivityDataSchema,
      openWorld: false,
      run: async () => ok({ data: [] }),
    },
  },
});
const compiled = compileCapabilities("inventory", definitions);

test("containment rejects unknown, self and multi-type cycles", () => {
  const invalid: Record<string, CapabilityResourceTypeDefinition>[] = [
    { item: { title: "Item", description: "Item.", container: "missing" } },
    { item: { title: "Item", description: "Item.", container: "item" } },
    {
      item: { title: "Item", description: "Item.", container: "collection" },
      collection: { title: "Collection", description: "Collection.", container: "item" },
    },
  ];
  for (const types of invalid) expect(() => compileCapabilities("inventory", { protocolVersion: 3, types })).toThrow(/container/);
});

test("top-level projections keep types and readers usable by older readers", () => {
  expect(compiled.manifest.resourceTypes).toEqual([
    { type: "collection", view: true },
    { type: "item", container: "collection", view: true },
  ]);
  expect(compiled.manifest.types.map((type) => CapabilityResourceTypeManifestSchema.parse(type))).toEqual(compiled.manifest.types);
  const { resourceTypes: _models, discussions: _role, ...older } = compiled.manifest;
  expect(CapabilityManifestSchema.parse(older).types).toEqual(compiled.manifest.types);
  const read = CapabilityManifestSchema.parse({
    ...compiled.manifest,
    queries: compiled.manifest.queries.filter((query) => query.localId !== "collection.activity"),
  });
  expect(read.discussions).toBeUndefined();
  const missing = CapabilityManifestSchema.parse({
    ...compiled.manifest,
    types: compiled.manifest.types.filter((type) => type.localId !== "collection"),
  });
  expect(missing.resourceTypes).toEqual([]);
});

test("view advertisement comes from compatible reader data without a second declaration", () => {
  expect(typeViewIssues(compiled.manifest, "item")).toEqual([]);
  expect(typeViewIssues(compiled.manifest, "collection")).toEqual([]);
  expect(assertResourceView({ data: { view: { ...view, container: parent } } }, parent.ref)).toEqual({ ...view, container: parent });
  expect(() => assertResourceView({ data: { view } }, parent.ref)).toThrow();
  expect(() => assertResourceView({ data: { view: { ...view, permission: "owner" } } })).toThrow();
  expect(() => compileCapabilities("inventory", { ...definitions, queries: { ...definitions.queries, "item.read": reader() } })).toThrow(
    /container/,
  );
  const legacy = compileCapabilities("inventory", {
    protocolVersion: 3,
    types: definitions.types,
    queries: {
      "collection.read": reader(),
      "item.read": { ...reader(), data: z.object({ view: z.object({ title: z.string() }) }).strict() },
    },
  });
  expect(legacy.manifest.resourceTypes?.find((model) => model.type === "item")?.view).toBeUndefined();
  expect(typeViewIssues(legacy.manifest, "item").length).toBeGreaterThan(0);
});

test("discussion role checks item containment, view, exact shared schemas and streams", () => {
  expect(discussionsIssues(compiled.manifest)).toEqual([]);
  expect(discussionsIssues({ ...compiled.manifest, resourceTypes: [] }).length).toBeGreaterThan(0);
  expect(
    discussionsIssues({
      ...compiled.manifest,
      queries: compiled.manifest.queries.map((query) =>
        query.localId === "collection.list" ? { ...query, dataSchema: { type: "string" } } : query,
      ),
    }).length,
  ).toBeGreaterThan(0);
  expect(
    discussionsIssues({
      ...compiled.manifest,
      queries: compiled.manifest.queries.map((query) =>
        query.localId === "collection.activity" ? { ...query, stream: { direction: "read", maxBytes: 100 } } : query,
      ),
    }).some((issue) => issue.code === "stream"),
  ).toBe(true);
});

test("discussion containers pages carry a page that matches data.next, for every provider", () => {
  const operation = compiled.queries.get("collection.list")!;
  const validate = (result: unknown) => validateCapabilityResult(compiled, operation, result);
  const invalid = { ok: false, error: { code: "INVALID_APP_RESPONSE", status: 500 } };
  // Without a matching page, generic readers such as agents stop after the first page or never stop.
  expect(validate({ data: { items: [], next: null } })).toMatchObject(invalid);
  expect(validate({ data: { items: [], next: "cursor-2" }, page: { hasMore: false } })).toMatchObject(invalid);
  expect(validate({ data: { items: [], next: "cursor-2" }, page: { hasMore: true, nextCursor: "cursor-3" } })).toMatchObject(invalid);
  expect(validate({ data: { items: [], next: null }, page: { hasMore: true, nextCursor: "cursor-2" } })).toMatchObject(invalid);
  const middle = { data: { items: [], next: "cursor-2" }, page: { hasMore: true as const, nextCursor: "cursor-2" } };
  expect(validate(middle)).toMatchObject({ ok: true, data: { page: { hasMore: true, nextCursor: "cursor-2" } } });
  expect(validate({ data: { items: [], next: null }, page: { hasMore: false } })).toMatchObject({ ok: true });
  // The rule belongs to the containers role; other discussion queries keep their own contract (a cursor input still needs a page).
  expect(validateCapabilityResult(compiled, compiled.queries.get("collection.activity")!, { data: [], page: { hasMore: false } }).ok).toBe(
    true,
  );
  assertDiscussionContainersPage(middle);
  expect(discussionContainersPageIssues({ data: { items: [], next: "cursor-2" } })).toEqual(["page must continue at data.next"]);
  expect(() => assertDiscussionContainersPage({ data: { items: [], next: null } })).toThrow("page must be final");
});

test("generated readability requires expected container and only returns active requested principals", async () => {
  activePrincipals = spyOn(resourcePrincipals, "activeResourcePrincipals").mockImplementation(async (principals) => principals);
  const principal: ResourcePrincipal = { type: "service_account", serviceAccountId: "11111111-1111-4111-8111-111111111111" };
  const instance = compileCapabilities("inventory", {
    protocolVersion: 3,
    queries: { "item.read": reader(true) },
    types: {
      collection: { title: "Collection", description: "Collection." },
      item: {
        title: "Item",
        description: "Item.",
        container: "collection",
        reader: "item.read",
        access: {
          readable: async (input) =>
            input.id === "invalid-subset" ? [principal] : input.container?.id === "current" ? input.principals : [],
        },
      },
    },
  });
  const run = (input: unknown) =>
    invokeCompiledCapability({
      compiled: instance,
      kind: "query",
      localId: "item.readable",
      input,
      expectedSchemaHash: instance.queries.get("item.readable")!.manifest.schemaHash,
      context: {
        actor: { kind: "app", appId: "consumer" },
        accessSubject: { type: "none" },
        user: null,
        locale: "en",
        requestId: "readers",
        origin: "app",
        signal: new AbortController().signal,
      },
    });
  expect(await run({ id: "item-1", principals: [principal] })).toMatchObject({ ok: false, error: { status: 400 } });
  expect(await run({ id: "item-1", container: { type: "inventory.collection", id: "previous" }, principals: [principal] })).toMatchObject({
    ok: true,
    data: { data: { readable: [] } },
  });
  expect(await run({ id: "item-1", container: { type: "inventory.collection", id: "current" }, principals: [principal] })).toMatchObject({
    ok: true,
    data: { data: { readable: [principal] } },
  });
  expect(await run({ id: "item-1", container: { type: "foreign.collection", id: "current" }, principals: [principal] })).toMatchObject({
    ok: false,
    error: { status: 400 },
  });
  expect(await run({ id: "invalid-subset", container: { type: "inventory.collection", id: "current" }, principals: [] })).toMatchObject({
    ok: false,
    error: { status: 500 },
  });
  activePrincipals.mockResolvedValue([]);
  expect(await run({ id: "item-1", container: { type: "inventory.collection", id: "current" }, principals: [principal] })).toMatchObject({
    ok: true,
    data: { data: { readable: [] } },
  });
  // Even a provider that returns a filtered-out requested principal fails closed.
  expect(
    await run({ id: "invalid-subset", container: { type: "inventory.collection", id: "current" }, principals: [principal] }),
  ).toMatchObject({
    ok: false,
    error: { status: 500 },
  });
  expect(() =>
    compileCapabilities("inventory", {
      protocolVersion: 3,
      types: { item: { title: "Item", description: "Item.", reader: "item.read", access: { readable: () => [] } } },
      queries: { "item.readable": reader() },
    }),
  ).toThrow(/collides/);
});

test("registry retains valid roles and ignores an incompatible role without losing the provider", () => {
  const app = { id: "inventory", name: "Inventory", icon: "box", description: "Inventory", baseUrl: "http://inventory.test", routes: [] };
  const resolve = (manifest: typeof compiled.manifest) =>
    resolveLiveCapabilityRegistryEntry(
      "capabilities/inventory",
      { appId: "inventory", manifest },
      {
        ...app,
        invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
        capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash },
      },
    );
  expect(resolve(compiled.manifest)?.manifest.discussions).toEqual(definitions.discussions);
  const { manifestHash: _hash, ...base } = compiled.manifest;
  const broken = { ...base, discussions: { item: "item", containers: "collection.read" } };
  const sent = { ...broken, manifestHash: capabilityHash(broken) };
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (let read = 0; read < 2; read++) {
      const result = resolve(sent);
      expect(result?.manifest.discussions).toBeUndefined();
      expect(result?.manifest.types).toEqual(compiled.manifest.types);
    }
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});

test("readable advertisement requires the exact retained app-only query", () => {
  const manifest = compileCapabilities("inventory", {
    protocolVersion: 3,
    types: { item: { title: "Item", description: "Item.", reader: "item.read", access: { readable: () => [] } } },
    queries: { "item.read": reader() },
  }).manifest;
  expect(CapabilityManifestSchema.parse(manifest).resourceTypes?.[0]?.readable).toBe(true);
  const query = manifest.queries.find((query) => query.localId === "item.readable")!;
  for (const queries of [
    [],
    [{ ...query, futureRestriction: true }],
    [{ ...query, appOnly: undefined }],
    [{ ...query, localId: "other.readable" }],
  ]) {
    expect(CapabilityManifestSchema.parse({ ...manifest, queries }).resourceTypes?.[0]?.readable).toBeUndefined();
    if (queries.length && queries[0]?.localId === "item.readable") {
      const app = CapabilityCatalogAppSchema.parse({
        appId: "inventory",
        appName: "Inventory",
        appIcon: "box",
        appDescription: "Inventory",
        manifest: { ...manifest, queries },
      });
      expect(app.manifest.resourceTypes?.[0]?.readable).toBeUndefined();
    }
  }
});

test("generated reader titles compile for the full allowed type title range", () => {
  for (const length of [104, 120]) {
    const instance = compileCapabilities("inventory", {
      protocolVersion: 3,
      types: { item: { title: "x".repeat(length), description: "Item.", reader: "item.read", access: { readable: () => [] } } },
      queries: { "item.read": reader() },
    });
    expect(instance.queries.get("item.readable")!.manifest.title).toBe("Check resource readers");
    expect(instance.queries.get("item.readable")!.manifest.description).toContain("x".repeat(length));
  }
});

test("activity consumers strip additive fields and discussion contracts accept them", () => {
  const event = {
    id: "event-1",
    at: "2026-10-29T00:00:00Z",
    ref: { type: "inventory.item", id: "item-1", extra: true },
    actor: { type: "system", id: null, name: "Inventory", extra: true },
    icon: "ti ti-box",
    sentence: "Updated",
    count: 1,
    extra: true,
  };
  expect(ResourceActivityEventSchema.parse(event)).toEqual({
    id: event.id,
    at: event.at,
    ref: { type: "inventory.item", id: "item-1" },
    actor: { type: "system", id: null, name: "Inventory" },
    icon: event.icon,
    sentence: event.sentence,
    count: 1,
  });
  const extended = ResourceActivityEventSchema.extend({
    extra: z.boolean(),
    actor: ResourceActivityEventSchema.shape.actor.extend({ extra: z.boolean() }).loose(),
    ref: z.object({ type: z.literal("inventory.item"), id: z.string().min(1).max(512), extra: z.boolean() }).nullable(),
  }).loose();
  const provider = compileCapabilities("inventory", {
    ...definitions,
    queries: {
      ...definitions.queries,
      "collection.activity": { ...definitions.queries!["collection.activity"]!, data: z.array(extended).max(100) },
    },
  });
  expect(discussionsIssues(provider.manifest)).toEqual([]);
  for (const field of ["id", "at", "ref", "actor", "icon", "sentence", "count"]) {
    const incomplete: Record<string, unknown> = { ...event };
    delete incomplete[field];
    expect(ResourceActivityEventSchema.safeParse(incomplete).success).toBe(false);
  }
});
