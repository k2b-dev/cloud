import { describe, expect, mock, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import { generateKeyPair } from "jose";
import { z } from "zod";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { bindResourceAppAccess, RESOURCE_ACCESS_PROBE_TIMEOUT_MS } from "../_internal/app-access-resources";
import { compileCapabilities } from "../_internal/capabilities";
import { person } from "../_internal/define-app.test-fixture";
import { appAccess, compileAppAccess } from "../contracts/app-access";
import { defineCapabilities, UniversalSearchDataSchema, UniversalSearchInputSchema } from "../contracts/capabilities";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import type { AuthContext } from "../server";
import * as appAccessService from "../services/app-access";
import { searchInvocationOperation } from "../services/identity/invocation-operations";
import type { signInvocationToken } from "../services/identity/invocation-token";
import { prepareFanoutIssuance } from "../services/identity/issue-invocation";
import type { withActiveIdentitySigner } from "../services/identity/key-ring";
import { createSearchRoutes as buildSearchRoutes } from "./search";
import type { SearchResponse, SearchStreamLine } from "./search/schemas";

useUnitClients();

const capabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    item: { title: "Item", description: "A searchable test item." },
  },
  queries: {
    search: {
      title: "Search items",
      description: "Find test items by text and facets.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "item", title: "Items", description: "Show test items.", aliases: ["thing"] }],
      },
      run: async () => ok({ data: [] }),
    },
  },
});

const manifest = compileCapabilities("demo", capabilities).manifest;
const app: CapabilityRegistryEntry = {
  appId: "demo",
  appName: "Demo",
  appIcon: "ti ti-box",
  appDescription: "",
  endpoint: "http://demo:3000/api/_internal/capabilities/v1",
  manifest,
};

const authenticate: MiddlewareHandler<AuthContext> = async (c, next) => {
  const user = person;
  c.set("actor", { kind: "user", user });
  c.set("accessSubject", { type: "user", userId: user.id });
  c.set("user", user);
  c.set("credentialKind", "session");
  c.set("credentialScopes", []);
  await next();
};

const provider = (index: number): CapabilityRegistryEntry => {
  const appId = `search-${String(index).padStart(2, "0")}`;
  return {
    ...app,
    appId,
    appName: `Search ${index}`,
    endpoint: `http://${appId}:3000/api/_internal/capabilities/v1`,
    manifest: compileCapabilities(appId, capabilities).manifest,
  };
};

const fakeInvocation = (
  params: Parameters<typeof signInvocationToken>[0],
  token = `invocation:${params.targetAppId}:${params.operation}:${params.schemaHash}`,
): Awaited<ReturnType<typeof signInvocationToken>> => {
  const issuedAt = 1_700_000_000;
  return {
    token,
    kid: "22222222-2222-4222-8222-222222222222",
    claims: {
      ...params.authority,
      iss: "https://cloud.test",
      aud: `app:${params.targetAppId}`,
      token_use: "invocation",
      act: { sub: `app:${params.callingAppId}` },
      op: params.operation,
      schema_hash: params.schemaHash,
      ver: 1,
      ...(params.requestId ? { request_id: params.requestId } : {}),
      jti: "33333333-3333-4333-8333-333333333333",
      iat: issuedAt,
      nbf: issuedAt,
      exp: issuedAt + 30,
    },
  };
};

let signerKey: CryptoKey | undefined;
const withActiveSigner: typeof withActiveIdentitySigner = async (_purpose, callback) => {
  signerKey ??= (await generateKeyPair("RS256")).privateKey;
  return callback(
    {
      kid: "22222222-2222-4222-8222-222222222222",
      key: signerKey,
      issuer: "https://cloud.test",
      signUntil: new Date(Date.now() + 60_000),
    },
    sql,
  );
};

const createSearchRoutes = (dependencies: Parameters<typeof buildSearchRoutes>[0] = {}) => {
  let entries: CapabilityRegistryEntry[] = [];
  return buildSearchRoutes({
    withActiveSigner,
    signInvocation: async (params) => fakeInvocation(params),
    prepareFanout: (params, options) =>
      prepareFanoutIssuance(params, {
        ...options,
        resolve: async () => ({
          actor: { kind: "user", user: person },
          accessSubject: { type: "user", userId: person.id },
          credentialKind: "session",
          scopes: [],
        }),
      }),
    ...dependencies,
    listCapabilities: async () => {
      entries = (await dependencies.listCapabilities?.()) ?? [];
      return entries;
    },
    listApps:
      dependencies.listApps ??
      (async () =>
        entries.map(
          (entry): AppRegistryEntry => ({
            id: entry.appId,
            name: entry.appName,
            description: entry.appDescription,
            icon: entry.appIcon,
            routes: [],
            baseUrl: "http://test.invalid",
          }),
        )),
  });
};

describe("global capability search", () => {
  for (const accept of ["application/json", "application/x-ndjson"]) {
    test.each([1, 15])(`resolves issuance once for %i admitted apps (${accept}) without per-target app access`, async (count) => {
      const admitted = Array.from({ length: count }, (_, index) => provider(index));
      const hidden = provider(99);
      const resolve = mock(async () => ({
        actor: { kind: "user" as const, user: person },
        accessSubject: { type: "user" as const, userId: person.id },
        credentialKind: "session" as const,
        scopes: [],
      }));
      const sign = mock(async (params: Parameters<typeof signInvocationToken>[0]) => fakeInvocation(params));
      const access = spyOn(appAccessService, "canUseApp");
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => [...admitted, hidden],
        listApps: async () =>
          [...admitted, hidden].map((entry) => ({
            id: entry.appId,
            name: entry.appName,
            description: "",
            icon: entry.appIcon,
            routes: [],
            baseUrl: "http://test.invalid",
            access: entry === hidden ? appAccess.roles(["admin"]) : appAccess.signedIn(),
          })),
        prepareFanout: (params, options) => prepareFanoutIssuance(params, { ...options, resolve }),
        signInvocation: sign,
        fetch: async () => Response.json({ data: [] }),
      });
      try {
        const response = await routes.request("/search?q=needle", { headers: { accept } });
        expect(response.status).toBe(200);
        expect(await response.text()).not.toContain(hidden.appId);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(access).not.toHaveBeenCalled();
        expect(sign.mock.calls.map(([params]) => params.targetAppId)).toEqual(admitted.map((entry) => entry.appId));
      } finally {
        access.mockRestore();
      }
    });
  }

  test("shares one deadline across resource discovery, issuance and provider I/O", async () => {
    const deadline = new AbortController();
    const probeDeadline = new AbortController();
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      if (ms === 8_000) return deadline.signal;
      if (ms === RESOURCE_ACCESS_PROBE_TIMEOUT_MS) return probeDeadline.signal;
      throw new Error(`Unexpected extra search budget: ${ms}`);
    });
    const accessSignals: AbortSignal[] = [];
    const declaration = appAccess.resources({
      adapters: {
        workspace: {
          hasAnyRight: async (_subject, { signal }) => {
            accessSignals.push(signal);
            return true;
          },
        },
      },
    });
    const stop = bindResourceAppAccess(app.appId, declaration);
    let providerSignal: AbortSignal | null | undefined;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      listApps: async () => [
        {
          id: app.appId,
          name: app.appName,
          description: "",
          icon: app.appIcon,
          routes: [],
          baseUrl: "http://test.invalid",
          access: compileAppAccess(declaration),
        },
      ],
      fetch: async (_url, init) => {
        providerSignal = init?.signal;
        return Response.json({ data: [] });
      },
    });
    try {
      const response = await routes.request("/search?q=needle");
      expect(response.status).toBe(200);
      // One shared search deadline replaces discovery/entry defaults. The
      // independent short discovery probe must still inherit its cancellation.
      // Discovery probes once; issuance asks the owner again per resource target, as before, within the same deadline.
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([8_000, RESOURCE_ACCESS_PROBE_TIMEOUT_MS]);
      expect(accessSignals).toHaveLength(2);
      expect(providerSignal?.aborted).toBe(false);
      expect(accessSignals.every((signal) => !signal.aborted)).toBe(true);
      expect(probeDeadline.signal.aborted).toBe(false);
      deadline.abort();
      expect(probeDeadline.signal.aborted).toBe(false);
      expect(providerSignal?.aborted).toBe(true);
      expect(accessSignals.every((signal) => signal.aborted)).toBe(true);
    } finally {
      stop();
      timeout.mockRestore();
    }
  });

  test.each(["invalid data", "unknown field", "invalid reference", "too many items", "invalid view"])(
    "isolates %s across providers and concurrent or repeated requests",
    async (invalidCase) => {
      const providers = [provider(1), provider(2)];
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => providers,
        fetch: async (url, init) => {
          const appId = new URL(String(url)).hostname;
          const body: { input: { query: string } } = JSON.parse(String(init?.body));
          const query = body.input.query;
          const item = {
            ref: { type: `${appId}.item`, id: query },
            title: query,
            links: [{ rel: "open", href: `/app/${appId}/${query}` }],
          };
          if (appId === "search-02" && query !== "recovered") {
            switch (invalidCase) {
              case "invalid data":
                return Response.json({ data: {} });
              case "unknown field":
                return Response.json({ data: [item], unexpected: true });
              case "invalid reference":
                return Response.json({ data: [{ ...item, ref: { ...item.ref, id: null } }] });
              case "too many items":
                return Response.json({ data: Array.from({ length: 101 }, () => item) });
              case "invalid view":
                return Response.json({
                  data: [item],
                  view: {
                    version: 1,
                    blocks: [
                      { kind: "Table", title: "Results", rows: { from: ["missing"] }, columns: [{ path: ["title"], label: "Title" }] },
                    ],
                  },
                });
            }
          }
          return Response.json({ data: [item] });
        },
      });

      const check = async (query: string, appIds: string[]) => {
        const response = await routes.request(`/search?q=${query}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          query,
          count: appIds.length,
          items: appIds.map((appId) => ({ appId, ref: { type: `${appId}.item`, id: query }, title: query })),
        });
      };

      await Promise.all([check("first", ["search-01"]), check("recovered", ["search-01", "search-02"])]);
      await check("first", ["search-01"]);
      await check("recovered", ["search-01", "search-02"]);
    },
  );

  test("drops invalid optional request ids without suppressing provider results", async () => {
    {
      for (const requestId of ["two words", "ümlaut", "x".repeat(201)]) {
        let called = false;
        const routes = createSearchRoutes({
          authenticate,
          listCapabilities: async () => [app],
          withActiveSigner,
          signInvocation: async (params) => {
            called = true;
            expect(params.requestId).toBeUndefined();
            return fakeInvocation(params);
          },
          fetch: async (_input, init) => {
            expect(new Headers(init?.headers).has("x-request-id")).toBeFalse();
            return Response.json({ data: [] });
          },
        });
        const response = await routes.request("/search?q=test", { headers: { "x-request-id": requestId } });
        expect(response.status).toBe(200);
        expect(called).toBeTrue();
      }
    }
  });

  test("returns a structured unavailable error when capability discovery fails", async () => {
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => {
        throw new Error("registry offline");
      },
    });
    const response = await routes.request("/search?q=test");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "APP_UNAVAILABLE", message: "Capability registry is currently unavailable" });
  });

  test("discovers and routes multiple providers from one app", async () => {
    const multiManifest = compileCapabilities(
      "demo",
      defineCapabilities({
        protocolVersion: 2,
        types: { item: { title: "Item", description: "One search result." } },
        queries: {
          first: {
            ...capabilities.queries.search,
            universalSearch: { tags: [{ tag: "first", title: "First", description: "Search first items." }] },
          },
          second: {
            ...capabilities.queries.search,
            universalSearch: { tags: [{ tag: "second", title: "Second", description: "Search second items." }] },
          },
        },
      }),
    ).manifest;
    const calls: string[] = [];
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [{ ...app, manifest: multiManifest }],
      fetch: async (url) => {
        calls.push(String(url));
        return Response.json({ data: [] });
      },
    });

    expect((await routes.request("/search?q=test&tag=second")).status).toBe(200);
    expect(calls).toEqual(["http://demo:3000/api/_internal/capabilities/v1/queries/second"]);

    calls.length = 0;
    expect((await routes.request("/search?q=test")).status).toBe(200);
    expect(calls.sort()).toEqual([
      "http://demo:3000/api/_internal/capabilities/v1/queries/first",
      "http://demo:3000/api/_internal/capabilities/v1/queries/second",
    ]);
  });

  test("caps merged results per app instead of per registered Query", async () => {
    const multiManifest = compileCapabilities(
      "demo",
      defineCapabilities({
        protocolVersion: 2,
        types: { item: { title: "Item", description: "One search result." } },
        queries: {
          first: capabilities.queries.search,
          second: {
            ...capabilities.queries.search,
            universalSearch: { tags: [{ tag: "second", title: "Second", description: "Search second items." }] },
          },
        },
      }),
    ).manifest;
    const otherManifest = compileCapabilities("other", capabilities).manifest;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [
        { ...app, manifest: multiManifest },
        {
          ...app,
          appId: "other",
          appName: "Other",
          endpoint: "http://other:3000/api/_internal/capabilities/v1",
          manifest: otherManifest,
        },
      ],
      fetch: async (url) => {
        const appId = String(url).includes("http://other:") ? "other" : "demo";
        const queryId = String(url).split("/").at(-1) ?? "search";
        return Response.json({
          data: Array.from({ length: 2 }, (_, index) => ({
            ref: { type: `${appId}.item`, id: `${queryId}-${index}` },
            title: `${appId}-${queryId}-${index}`,
            links: [{ rel: "open", href: `/app/${appId}/${queryId}-${index}` }],
          })),
        });
      },
    });

    const response = await routes.request("/search?q=test&provider_limit=2");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<{ appId: string }> };
    expect(body.items).toHaveLength(4);
    expect(body.items.filter((item) => item.appId === "demo")).toHaveLength(2);
    expect(body.items.filter((item) => item.appId === "other")).toHaveLength(2);
  });

  test("a result offers only its app's own Actions on its type, with their words and the reason Cloud asks", async () => {
    const action = (fields: Record<string, unknown>) => ({
      title: "Act",
      description: "Act on an item.",
      target: "item",
      input: z.object({}).strict(),
      data: z.object({}).strict(),
      destructive: false,
      openWorld: false,
      idempotency: "required" as const,
      review: async () =>
        ok({ locale: "en", sentence: { action: "Act", running: "Acting", done: "Acted", confirm: "Act", decline: "Cancel" }, slots: {} }),
      run: async () => ok({ data: {} }),
      ...fields,
    });
    const withActions = compileCapabilities("demo", {
      ...capabilities,
      types: { ...capabilities.types, folder: { title: "Folder", description: "Another type." } },
      actions: {
        "item.done": action({ title: "Mark done", policy: { silent: "shared" } }),
        "item.pay": action({ title: "Record payment", policy: { ask: "cannot_undo" } }),
        "item.legacy": action({ title: "Delete", destructive: true }),
        "folder.empty": action({ title: "Empty", target: "folder", policy: { silent: "shared" } }),
      },
    }).manifest;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => [{ ...app, manifest: withActions }],
        fetch: async () =>
          Response.json({
            data: [
              {
                ref: { type: "demo.item", id: "42" },
                title: "Answer",
                links: [{ rel: "open", href: "/app/demo/42" }],
                actions: [
                  { action: "item.pay", input: { amount: 12 }, primary: true, label: "Pay", icon: "ti ti-cash" },
                  { action: "item.done", input: {} },
                  // another type's Action and one the app does not declare are left out
                  { action: "folder.empty", input: {} },
                ],
              },
              {
                ref: { type: "demo.item", id: "43" },
                title: "Other",
                links: [{ rel: "open", href: "/app/demo/43" }],
                actions: [
                  { action: "missing", input: {} },
                  { action: "item.legacy", input: {} },
                ],
              },
            ],
          }),
      });
      const response = await routes.request("/search?q=answer");
      expect(response.status).toBe(200);
      const body = (await response.json()) as { items: Array<{ ref: { id: string }; actions?: unknown }> };
      expect(body.items.map((item) => [item.ref.id, item.actions])).toEqual([
        [
          "42",
          [
            { action: "item.pay", input: { amount: 12 }, label: "Pay", icon: "ti ti-cash", primary: true, ask: "cannot_undo" },
            { action: "item.done", input: {}, label: "Mark done" },
          ],
        ],
        ["43", [{ action: "item.legacy", input: {}, label: "Delete", ask: "cannot_undo" }]],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("discovers tags and maps stable resource refs", async () => {
    let input: unknown;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      fetch: async (_url, init) => {
        input = JSON.parse(String(init?.body));
        return Response.json({
          data: [
            {
              ref: { type: "demo.item", id: "42" },
              title: "Answer",
              group: "At places",
              preview: "A result",
              context: "Task in Planning",
              status: "Open",
              location: "Planning",
              links: [{ rel: "open", href: "/app/demo/42" }],
            },
          ],
        });
      },
    });

    const response = await routes.request("/search?q=answer&tag=thing&provider_limit=2", {
      headers: { cookie: "session=test" },
    });
    expect(response.status).toBe(200);
    expect(input).toEqual({ input: { query: "answer", tags: ["thing"], limit: 7 } });
    expect(await response.json()).toEqual({
      query: "answer",
      count: 1,
      items: [
        {
          appId: "demo",
          appName: "Demo",
          appIcon: "ti ti-box",
          readable: false,
          ref: { type: "demo.item", id: "42" },
          title: "Answer",
          group: "At places",
          href: "/app/demo/42",
          preview: "A result",
          context: "Task in Planning",
          status: "Open",
          location: "Planning",
          // the Query's first tag and the type's name: the search dialog's type filters and preview head use them
          tag: "item",
          typeName: "Item",
        },
      ],
      apps: [{ id: "demo", name: "Demo", icon: "ti ti-box", tags: manifest.queries[0]!.universalSearch!.tags }],
    });
  });

  test("reports unsupported facets without calling providers", async () => {
    let calls = 0;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      fetch: async () => {
        calls += 1;
        return Response.json({ data: [] });
      },
    });

    const response = await routes.request("/search?tag=missing");
    expect(response.status).toBe(200);
    expect(calls).toBe(0);
    expect(await response.json()).toEqual({
      query: "",
      count: 0,
      items: [],
      apps: [{ id: "demo", name: "Demo", icon: "ti ti-box", tags: manifest.queries[0]!.universalSearch!.tags }],
      unsupportedTags: ["missing"],
    });
  });

  test("filters provider fan-out by app while returning the complete app filter catalog", async () => {
    const otherManifest = compileCapabilities("other", capabilities).manifest;
    const calls: string[] = [];
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [
        app,
        { ...app, appId: "other", appName: "Other", endpoint: "http://other:3000/api/_internal/capabilities/v1", manifest: otherManifest },
      ],
      fetch: async (url) => {
        calls.push(String(url));
        return Response.json({ data: [] });
      },
    });

    const response = await routes.request("/search?q=test&app=other");
    expect(response.status).toBe(200);
    expect(calls).toEqual(["http://other:3000/api/_internal/capabilities/v1/queries/search"]);
    expect((await response.json()).apps).toEqual([
      { id: "demo", name: "Demo", icon: "ti ti-box", tags: manifest.queries[0]!.universalSearch!.tags },
      { id: "other", name: "Other", icon: "ti ti-box", tags: manifest.queries[0]!.universalSearch!.tags },
    ]);
  });

  test("publishes canonical localized filters and aliases without provider calls", async () => {
    const compiled = compileCapabilities(
      "demo",
      defineCapabilities({
        ...capabilities,
        presentation: {
          baseLocale: "en",
          translations: {
            de: {
              queries: {
                search: {
                  searchTags: { item: { title: "Elemente", description: "Testelemente suchen." } },
                },
              },
            },
          },
        },
      }),
    );
    let calls = 0;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [{ ...app, manifest: compiled.manifest, presentation: compiled.presentation }],
      fetch: async () => {
        calls++;
        return Response.json({ data: [] });
      },
    });
    const response = await routes.request("/search?require_reader=true", { headers: { "Accept-Language": "de-CH" } });
    expect((await response.json()).apps[0].tags).toEqual([
      { tag: "item", title: "Elemente", description: "Testelemente suchen.", aliases: ["thing"] },
    ]);
    expect(calls).toBe(0);
  });

  test("names an app in the reader's language, in the catalog and on its results", async () => {
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [{ ...app, appPresentation: { baseLocale: "en", translations: { de: { name: "Beispiel" } } } }],
      fetch: async () =>
        Response.json({
          data: [{ ref: { type: "demo.item", id: "42" }, title: "Answer", links: [{ rel: "open", href: "/app/demo/42" }] }],
        }),
    });
    const names = async (locale: string) => {
      const response = await routes.request("/search?q=answer", { headers: { "Accept-Language": locale, cookie: "session=test" } });
      const body = await response.json();
      return [body.apps[0].name, body.items[0].appName];
    };
    expect(await names("de-CH")).toEqual(["Beispiel", "Beispiel"]);
    expect(await names("en")).toEqual(["Demo", "Demo"]);
  });

  test("returns the app catalog without provider fan-out for an unscoped empty request", async () => {
    let calls = 0;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      fetch: async () => {
        calls += 1;
        return Response.json({ data: [] });
      },
    });

    const response = await routes.request("/search");
    expect(response.status).toBe(200);
    expect(calls).toBe(0);
    expect(await response.json()).toEqual({
      query: "",
      count: 0,
      items: [],
      apps: [{ id: "demo", name: "Demo", icon: "ti ti-box", tags: manifest.queries[0]!.universalSearch!.tags }],
    });
  });

  test("filters navigation-only resources before applying the global result limit", async () => {
    const readableManifest = compileCapabilities(
      "demo",
      defineCapabilities({
        protocolVersion: 2,
        types: {
          navigation: { title: "Navigation item", description: "Navigation only." },
          readable: { title: "Readable item", description: "Readable item.", reader: "read" },
        },
        queries: {
          search: capabilities.queries.search,
          read: {
            title: "Read item",
            description: "Read one item.",
            input: z.object({ id: z.string().describe("Stable item id.") }).strict(),
            data: z.object({ id: z.string() }).strict(),
            openWorld: false,
            run: async ({ id }) => ok({ data: { id } }),
          },
        },
      }),
    ).manifest;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [{ ...app, manifest: readableManifest }],
      fetch: async () =>
        Response.json({
          data: [
            ...Array.from({ length: 30 }, (_, index) => ({
              ref: { type: "demo.navigation", id: String(index) },
              title: `Navigation ${index}`,
              priority: 9,
              links: [{ rel: "open", href: `/app/demo/navigation/${index}` }],
            })),
            {
              ref: { type: "demo.readable", id: "kept" },
              title: "Readable",
              links: [{ rel: "open", href: "/app/demo/readable/kept" }],
            },
          ],
        }),
    });

    const response = await routes.request("/search?q=item&require_reader=true&provider_limit=30");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<{ ref: { id: string }; readable: boolean }> };
    expect(body.items).toEqual([expect.objectContaining({ ref: { type: "demo.readable", id: "kept" }, readable: true })]);
  });

  test("rejects unbounded queries and provider limits before fan-out", async () => {
    const routes = createSearchRoutes({ authenticate, listCapabilities: async () => [app] });
    expect((await routes.request(`/search?q=${"x".repeat(501)}`)).status).toBe(400);
    expect((await routes.request("/search?provider_limit=31")).status).toBe(400);
    expect((await routes.request(`/search?${Array.from({ length: 21 }, (_, index) => `tag=t${index}`).join("&")}`)).status).toBe(400);
    expect((await routes.request(`/search?app=${"a".repeat(121)}`)).status).toBe(400);
    expect((await routes.request("/search?require_reader=false")).status).toBe(400);
  });

  test("caps a provider that returns more items than requested", async () => {
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      fetch: async () =>
        Response.json({
          data: Array.from({ length: 100 }, (_, index) => ({
            ref: { type: "demo.item", id: String(index) },
            title: `Item ${index}`,
            links: [{ rel: "open", href: `/app/demo/${index}` }],
          })),
        }),
    });
    const response = await routes.request("/search?q=item&provider_limit=2");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { items: unknown[] }).items).toHaveLength(6);
  });

  test("issues one target, operation, and schema-bound JWT per started provider without forwarding the source credential", async () => {
    {
      const providers = [provider(1), provider(2), provider(3)];
      const signed: Parameters<typeof signInvocationToken>[0][] = [];
      const forwarded = new Map<string, Headers>();
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => providers,
        withActiveSigner,
        signInvocation: async (params) => {
          signed.push(params);
          return fakeInvocation(params);
        },
        fetch: async (url, init) => {
          forwarded.set(String(url), new Headers(init?.headers));
          return Response.json({ data: [] });
        },
      });

      const response = await routes.request("/search?q=needle", {
        headers: {
          authorization: "Bearer source-oauth-token",
          cookie: "session_token=source-session; analytics=private",
          "x-request-id": "search-request",
        },
      });

      expect(response.status).toBe(200);
      expect(signed).toHaveLength(providers.length);
      for (const entry of providers) {
        const call = signed.find((candidate) => candidate.targetAppId === entry.appId);
        expect(call).toMatchObject({
          targetAppId: entry.appId,
          callingAppId: "core",
          operation: searchInvocationOperation,
          schemaHash: entry.manifest.queries[0]?.schemaHash,
          requestId: "search-request",
          authority: {
            sub: "11111111-1111-4111-8111-111111111111",
            principal_type: "user",
            credential_kind: "session",
            scopes: [],
          },
        });
        const headers = forwarded.get(`${entry.endpoint}/queries/search`);
        expect(headers?.get("authorization")).toBe(
          `Bearer invocation:${entry.appId}:${searchInvocationOperation}:${entry.manifest.queries[0]?.schemaHash}`,
        );
        expect(headers?.get("authorization")).not.toContain("source-oauth-token");
        expect(headers?.get("cookie")).toBeNull();
        expect(headers?.get("x-cloud-invocation-operation")).toBe(searchInvocationOperation);
        expect(headers?.get("x-cloud-capability-schema-hash")).toBe(entry.manifest.queries[0]?.schemaHash);
      }
    }
  });

  test("guards one prepared signer for a thirty-target JWT fan-out", async () => {
    {
      const providers = Array.from({ length: 30 }, (_, index) => provider(index));
      let guardCalls = 0;
      let preparedSigner: Parameters<typeof signInvocationToken>[0]["signer"];
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => providers,
        withActiveSigner: async (purpose, callback, options) => {
          guardCalls += 1;
          return withActiveSigner(
            purpose,
            async (signer, db) => {
              preparedSigner = signer;
              return callback(signer, db);
            },
            options,
          );
        },
        signInvocation: async (params) => {
          expect(params.signer).toBe(preparedSigner);
          return fakeInvocation(params);
        },
        fetch: async () => Response.json({ data: [] }),
      });

      expect((await routes.request("/search?q=needle")).status).toBe(200);
      expect(guardCalls).toBe(1);
    }
  });

  test("keeps JWT fan-out at eight concurrent providers and merges partial successes", async () => {
    {
      const providers = Array.from({ length: 17 }, (_, index) => provider(index));
      let active = 0;
      let maximumActive = 0;
      let signed = 0;
      let providerSettled = false;
      let signedBeforeProviderSettled = 0;
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => providers,
        withActiveSigner,
        signInvocation: async (params) => {
          signed += 1;
          if (!providerSettled) signedBeforeProviderSettled += 1;
          return fakeInvocation(params);
        },
        fetch: async (url) => {
          active += 1;
          maximumActive = Math.max(maximumActive, active);
          await Bun.sleep(5);
          providerSettled = true;
          active -= 1;
          const appId = new URL(String(url)).hostname;
          if (appId === "search-09") return Response.json({ code: "UNAVAILABLE", message: "offline" }, { status: 503 });
          return Response.json({
            data: [
              {
                ref: { type: `${appId}.item`, id: appId },
                title: appId,
                links: [{ rel: "open", href: `/app/${appId}` }],
              },
            ],
          });
        },
      });

      const response = await routes.request("/search?q=needle");
      const body = (await response.json()) as { count: number; items: Array<{ appId: string }> };
      expect(response.status).toBe(200);
      expect(maximumActive).toBe(8);
      expect(signed).toBe(providers.length);
      expect(signedBeforeProviderSettled).toBeGreaterThan(8);
      expect(body.count).toBe(16);
      expect(body.items.some((item) => item.appId === "search-09")).toBeFalse();
    }
  });

  test("uses one common JWT fan-out deadline, including providers queued behind the first worker batch", async () => {
    {
      const deadline = new AbortController();
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
      const providers = Array.from({ length: 9 }, (_, index) => provider(index));
      const started: Array<{ appId: string; alreadyAborted: boolean }> = [];
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => providers,
        withActiveSigner,
        signInvocation: async (params) => fakeInvocation(params),
        fetch: async (url, init) => {
          const appId = new URL(String(url)).hostname;
          const signal = init?.signal;
          started.push({ appId, alreadyAborted: signal?.aborted ?? false });
          if (appId === "search-00") {
            queueMicrotask(() => deadline.abort());
            return Response.json({
              data: [
                {
                  ref: { type: `${appId}.item`, id: appId },
                  title: appId,
                  links: [{ rel: "open", href: `/app/${appId}` }],
                },
              ],
            });
          }
          if (signal?.aborted) throw signal.reason;
          await new Promise<void>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
          return Response.json({ data: [] });
        },
      });

      try {
        const response = await routes.request("/search?q=needle");
        const body = (await response.json()) as { count: number; items: Array<{ appId: string }> };
        expect(response.status).toBe(200);
        expect(timeout).toHaveBeenCalledTimes(1);
        expect(timeout).toHaveBeenCalledWith(8_000);
        expect(started).toHaveLength(providers.length);
        expect(started.find((entry) => entry.appId === "search-08")?.alreadyAborted).toBeTrue();
        expect(body.count).toBe(1);
        expect(body.items[0]?.appId).toBe("search-00");
      } finally {
        timeout.mockRestore();
      }
    }
  });

  test("allows cold signer preparation within the shared request budget", async () => {
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [provider(1)],
      withActiveSigner: async (purpose, callback, options) => {
        // Refresh and the active-key transaction can together exceed 500 ms.
        await new Promise((resolve) => setTimeout(resolve, 600));
        return withActiveSigner(purpose, callback, options);
      },
      signInvocation: async (params) => fakeInvocation(params),
      fetch: async () => Response.json({ data: [] }),
    });
    const response = await routes.request("/search?q=needle");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ count: 0 });
  });

  test("bounds a stuck signer and does not start queued signing after the common deadline", async () => {
    {
      const deadline = new AbortController();
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
      const providers = Array.from({ length: 9 }, (_, index) => provider(index));
      let signed = 0;
      let fetched = 0;
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => providers,
        withActiveSigner,
        signInvocation: async () => {
          signed += 1;
          if (signed === 8) queueMicrotask(() => deadline.abort());
          return new Promise<never>(() => undefined);
        },
        fetch: async () => {
          fetched += 1;
          return Response.json({ data: [] });
        },
      });

      try {
        const response = await routes.request("/search?q=needle");
        expect(response.status).toBe(503);
        expect(timeout).toHaveBeenCalledTimes(1);
        expect(timeout).toHaveBeenCalledWith(8_000);
        expect(signed).toBe(8);
        expect(fetched).toBe(0);
        expect(await response.json()).toMatchObject({ code: "APP_UNAVAILABLE" });
      } finally {
        timeout.mockRestore();
      }
    }
  });

  test("bounds a stuck active-signer guard before signing or provider fetch", async () => {
    {
      const deadline = new AbortController();
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
      let signed = 0;
      let fetched = 0;
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => [provider(1)],
        withActiveSigner: async () => {
          queueMicrotask(() => deadline.abort());
          return new Promise<never>(() => undefined);
        },
        signInvocation: async (params) => {
          signed += 1;
          return fakeInvocation(params);
        },
        fetch: async () => {
          fetched += 1;
          return Response.json({ data: [] });
        },
      });

      try {
        const response = await routes.request("/search?q=needle");
        expect(response.status).toBe(503);
        expect(timeout).toHaveBeenCalledTimes(1);
        expect(signed).toBe(0);
        expect(fetched).toBe(0);
        expect(await response.json()).toMatchObject({ code: "APP_UNAVAILABLE" });
      } finally {
        timeout.mockRestore();
      }
    }
  });

  test.each(["during discovery", "starting the signer", "waiting for the signer"])(
    "handles client cancellation %s without an unhandled signer rejection",
    async (phase) => {
      const client = new AbortController();
      const reason = new DOMException("Client disconnected", "AbortError");
      let fetched = false;
      let guardFinished = false;
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => {
          if (phase === "during discovery") client.abort(reason);
          return [provider(1)];
        },
        withActiveSigner: async (_purpose, _callback, options) => {
          if (phase === "starting the signer") client.abort(reason);
          if (phase === "waiting for the signer") {
            queueMicrotask(() => client.abort(reason));
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          guardFinished = true;
          options?.signal?.throwIfAborted();
          throw new Error("Expected the request to be cancelled");
        },
        fetch: async () => {
          fetched = true;
          return Response.json({ data: [] });
        },
      });
      const response = await routes.request(new Request("http://cloud.test/search?q=needle", { signal: client.signal }));
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "APP_UNAVAILABLE" });
      // Flush the late guard rejection too. Bun fails this test on unhandled rejections.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(guardFinished).toBeTrue();
      expect(fetched).toBeFalse();
    },
  );

  test("reports a global signing-guard failure as unavailable instead of an empty successful search", async () => {
    {
      let guardCalls = 0;
      let fetched = false;
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => [provider(1), provider(2)],
        withActiveSigner: async () => {
          guardCalls += 1;
          throw new Error("private signing failure details");
        },
        fetch: async () => {
          fetched = true;
          return Response.json({ data: [] });
        },
      });
      const response = await routes.request("/search?q=needle");
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ code: "APP_UNAVAILABLE", message: "Search invocation authority is currently unavailable" });
      expect(guardCalls).toBe(1);
      expect(fetched).toBeFalse();
    }
  });

  test("retains partial results when one target-specific signing operation fails", async () => {
    {
      const fetched: string[] = [];
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => [provider(1), provider(2)],
        withActiveSigner,
        signInvocation: async (params) => {
          if (params.targetAppId === "search-01") throw new Error("target signing failed");
          return fakeInvocation(params);
        },
        fetch: async (url) => {
          const appId = new URL(String(url)).hostname;
          fetched.push(appId);
          return Response.json({
            data: [{ ref: { type: `${appId}.item`, id: "one" }, title: "Found", links: [{ rel: "open", href: `/app/${appId}` }] }],
          });
        },
      });
      const response = await routes.request("/search?q=needle");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ count: 1, items: [{ appId: "search-02" }] });
      expect(fetched).toEqual(["search-02"]);
    }
  });
});

test("resource scopes preserve opaque IDs and route only to explicitly supporting providers", async () => {
  const scoped = {
    ...app,
    manifest: compileCapabilities("demo", {
      ...capabilities,
      queries: {
        search: {
          ...capabilities.queries.search,
          universalSearch: { ...capabilities.queries.search.universalSearch, scopeTypes: ["item"] },
        },
      },
    }).manifest,
  };
  const calls: unknown[] = [];
  const routes = createSearchRoutes({
    authenticate,
    listCapabilities: async () => [scoped, provider(2)],
    fetch: async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({ data: [] });
    },
  });
  const response = await routes.request("/search?scope_type=demo.item&scope_id=AaBb12");
  expect(response.status).toBe(200);
  expect(calls).toEqual([{ input: { query: "", tags: [], limit: 31, scope: { type: "demo.item", id: "AaBb12" } } }]);
  for (const query of [
    "scope_type=demo.item",
    "scope_id=AaBb12",
    "scope_type=other.item&scope_id=AaBb12",
    "scope_type=demo.item&scope_id=AaBb12&app=other",
  ]) {
    expect((await routes.request(`/search?${query}`)).status).toBe(400);
  }
  expect(calls).toHaveLength(1);
});

test("reports a failed scoped provider instead of silently presenting a successful empty search", async () => {
  const routes = createSearchRoutes({
    authenticate,
    listCapabilities: async () => [app],
    fetch: async () => Response.json({ ok: false }, { status: 403 }),
  });
  const response = await routes.request("/search?app=demo&q=test");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ items: [], failedApps: ["demo"] });
});

test("an app tag context selects only its provider and cannot be widened by ordinary tags", async () => {
  const scopedApp = {
    ...app,
    manifest: compileCapabilities("demo", {
      ...capabilities,
      queries: {
        search: capabilities.queries.search,
        projects: {
          ...capabilities.queries.search,
          universalSearch: { tags: [{ tag: "project", title: "Projects", description: "Find projects" }] },
        },
      },
    }).manifest,
  };
  const calls: Array<{ url: string; input: unknown }> = [];
  const routes = createSearchRoutes({
    authenticate,
    listCapabilities: async () => [scopedApp, provider(2)],
    fetch: async (url, init) => {
      calls.push({ url: String(url), input: JSON.parse(String(init?.body)).input });
      return Response.json({ data: [] });
    },
  });
  expect((await routes.request("/search?app=demo&scope_tag=project&q=plan")).status).toBe(200);
  expect(calls).toEqual([
    { url: "http://demo:3000/api/_internal/capabilities/v1/queries/projects", input: { query: "plan", tags: ["project"], limit: 31 } },
  ]);
  calls.length = 0;
  expect((await routes.request("/search?app=demo&scope_tag=project&tag=item")).status).toBe(200);
  expect(calls).toEqual([]);
  for (const query of [
    "scope_tag=project",
    "app=demo&scope_tag=",
    "app=demo&scope_tag=missing",
    "app=search-02&scope_tag=project",
    "app=demo&scope_tag=project&scope_type=demo.item&scope_id=AbCd12",
  ]) {
    expect((await routes.request(`/search?${query}`)).status).toBe(400);
  }
  expect(calls).toEqual([]);
  expect((await routes.request("/search?app=demo&scope_tag=thing")).status).toBe(200);
  expect(calls.map((call) => call.url)).toEqual(["http://demo:3000/api/_internal/capabilities/v1/queries/search"]);
});

describe("streamed search", () => {
  const NDJSON = { accept: "application/x-ndjson" };
  const found = (appId: string, title = appId) =>
    Response.json({ data: [{ ref: { type: `${appId}.item`, id: title }, title, links: [{ rel: "open", href: `/app/${appId}` }] }] });

  /** Reads one line at a time, so a test sees exactly what has arrived so far. */
  const lines = (response: Response) => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    return {
      next: async (): Promise<SearchStreamLine | undefined> => {
        while (!buffer.includes("\n")) {
          const chunk = await reader.read();
          if (chunk.done) return undefined;
          buffer += decoder.decode(chunk.value, { stream: true });
        }
        const end = buffer.indexOf("\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        return JSON.parse(line);
      },
      cancel: () => reader.cancel(),
    };
  };

  /** Each provider answers only when the test releases it. */
  const heldProviders = () => {
    const held = new Map<string, { release: (response: Response) => void; signal?: AbortSignal | null }>();
    const fetch = (url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const appId = new URL(String(url)).hostname;
        held.set(appId, { release: resolve, signal: init?.signal });
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    const started = async (count: number) => {
      for (let attempt = 0; attempt < 100 && held.size < count; attempt += 1) await Bun.sleep(1);
      expect(held.size).toBe(count);
    };
    return { held, fetch, started };
  };

  test("writes each app's line as soon as it finishes, while slower apps keep searching", async () => {
    const providers = heldProviders();
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [provider(1), provider(2), provider(3)],
      fetch: providers.fetch,
    });
    const response = await routes.request("/search?q=plan", { headers: NDJSON });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const stream = lines(response);
    expect(await stream.next()).toMatchObject({ type: "start", query: "plan", providers: ["search-01", "search-02", "search-03"] });
    await providers.started(3);

    providers.held.get("search-03")!.release(found("search-03", "Plan"));
    const first = await stream.next();
    expect(first).toMatchObject({
      type: "provider",
      provider: "search-03",
      status: "ok",
      results: [{ title: "Plan", appId: "search-03" }],
    });
    expect(first?.type === "provider" && first.ms).toBeGreaterThanOrEqual(0);
    // The other two are still running, unaffected.
    expect(providers.held.get("search-01")!.signal?.aborted).toBeFalse();

    providers.held.get("search-01")!.release(Response.json({ data: [] }));
    expect(await stream.next()).toMatchObject({ type: "provider", provider: "search-01", status: "empty", results: [] });
    providers.held.get("search-02")!.release(found("search-02"));
    expect(await stream.next()).toMatchObject({ type: "provider", provider: "search-02", status: "ok" });
    expect(await stream.next()).toEqual({ type: "done", status: "complete", count: 2 });
    expect(await stream.next()).toBeUndefined();
  });

  test("names a timed-out app and a failed app in their own lines and keeps the others' results", async () => {
    const deadline = new AbortController();
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
    try {
      const providers = heldProviders();
      const routes = createSearchRoutes({
        authenticate,
        listCapabilities: async () => [provider(1), provider(2), provider(3)],
        fetch: providers.fetch,
      });
      const stream = lines(await routes.request("/search?q=plan", { headers: NDJSON }));
      expect(await stream.next()).toMatchObject({ type: "start" });
      await providers.started(3);
      providers.held.get("search-02")!.release(Response.json({ code: "UNAVAILABLE" }, { status: 503 }));
      expect(await stream.next()).toMatchObject({ type: "provider", provider: "search-02", status: "error", results: [] });
      providers.held.get("search-01")!.release(found("search-01"));
      expect(await stream.next()).toMatchObject({ type: "provider", provider: "search-01", status: "ok" });
      // Search 3 is still searching when the shared deadline ends.
      deadline.abort();
      expect(await stream.next()).toMatchObject({ type: "provider", provider: "search-03", status: "timeout", results: [] });
      expect(await stream.next()).toEqual({ type: "done", status: "partial", count: 1 });
      expect(timeout).toHaveBeenCalledWith(8_000);
    } finally {
      timeout.mockRestore();
    }
  });

  test("stops the remaining providers when the client stops reading", async () => {
    const providers = heldProviders();
    const routes = createSearchRoutes({ authenticate, listCapabilities: async () => [provider(1), provider(2)], fetch: providers.fetch });
    const stream = lines(await routes.request("/search?q=plan", { headers: NDJSON }));
    await stream.next();
    await providers.started(2);
    providers.held.get("search-01")!.release(found("search-01"));
    expect(await stream.next()).toMatchObject({ provider: "search-01" });
    await stream.cancel();
    expect(providers.held.get("search-02")!.signal?.aborted).toBeTrue();
  });

  test("stops the remaining providers when the request is aborted", async () => {
    const providers = heldProviders();
    const routes = createSearchRoutes({ authenticate, listCapabilities: async () => [provider(1), provider(2)], fetch: providers.fetch });
    const client = new AbortController();
    const stream = lines(await routes.request("/search?q=plan", { headers: NDJSON, signal: client.signal }));
    await stream.next();
    await providers.started(2);
    client.abort();
    expect(providers.held.get("search-01")!.signal?.aborted).toBeTrue();
    expect(providers.held.get("search-02")!.signal?.aborted).toBeTrue();
  });

  test("groups several Queries of one app into one line within the app's limit", async () => {
    const twoQueries = compileCapabilities(
      "demo",
      defineCapabilities({
        ...capabilities,
        queries: {
          first: { ...capabilities.queries.search, universalSearch: { tags: [{ tag: "first", title: "First", description: "First." }] } },
          second: {
            ...capabilities.queries.search,
            universalSearch: { tags: [{ tag: "second", title: "Second", description: "Second." }] },
          },
        },
      }),
    ).manifest;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [{ ...app, manifest: twoQueries }, provider(2)],
      fetch: async (url) => {
        const target = new URL(String(url));
        if (target.hostname === "search-02") return Response.json({ data: [] });
        const query = target.pathname.split("/").at(-1)!;
        return Response.json({
          data: Array.from({ length: 2 }, (_, index) => ({
            ref: { type: "demo.item", id: `${query}-${index}` },
            title: `${query} ${index}`,
            priority: query === "second" ? 5 : 0,
            links: [{ rel: "open", href: `/app/demo/${query}-${index}` }],
          })),
        });
      },
    });
    const stream = lines(await routes.request("/search?q=plan&provider_limit=3", { headers: NDJSON }));
    const received: SearchStreamLine[] = [];
    for (let line = await stream.next(); line; line = await stream.next()) received.push(line);
    expect(received[0]).toMatchObject({ type: "start", providers: ["demo", "search-02"] });
    const demo = received.find((line) => line.type === "provider" && line.provider === "demo");
    expect(demo?.type === "provider" && demo.results.map((item) => item.title)).toEqual(["second 0", "second 1", "first 0"]);
    expect(received.filter((line) => line.type === "provider")).toHaveLength(2);
    expect(received.at(-1)).toEqual({ type: "done", status: "complete", count: 3 });
  });

  test("merges a result with priority 0 below those without a priority, whichever app answers first", async () => {
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [provider(1), provider(2), provider(3)],
      fetch: async (url) => {
        const appId = new URL(String(url)).hostname;
        const priority = { "search-01": 0, "search-03": 4 }[appId];
        return Response.json({
          data: [
            {
              ref: { type: `${appId}.item`, id: "one" },
              title: appId,
              ...(priority === undefined ? {} : { priority }),
              links: [{ rel: "open", href: `/app/${appId}/one` }],
            },
          ],
        });
      },
    });
    const { items }: SearchResponse = await (await routes.request("/search?q=plan")).json();
    expect(items.map((item) => item.appId)).toEqual(["search-03", "search-02", "search-01"]);
  });

  test("keeps an app's own order and says when it has more rows than it lists", async () => {
    const limits: number[] = [];
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      fetch: async (_url, init) => {
        const { limit } = JSON.parse(String(init?.body)).input as { limit: number };
        limits.push(limit);
        // Newest first, which is not the order of the titles.
        return Response.json({
          data: ["Zebra", "Apple", "Mango"].slice(0, limit).map((title) => ({
            ref: { type: "demo.item", id: title },
            title,
            priority: 8,
            links: [{ rel: "open", href: `/app/demo/${title}` }],
          })),
        });
      },
    });
    const providerLine = async (path: string) => {
      const stream = lines(await routes.request(path, { headers: NDJSON }));
      for (let line = await stream.next(); line; line = await stream.next()) if (line.type === "provider") return line;
    };
    const first = await providerLine("/search?app=demo&q=plan&limit=2");
    expect(first?.results.map((item) => item.title)).toEqual(["Zebra", "Apple"]);
    expect(first?.more).toBeTrue();
    const all = await providerLine("/search?app=demo&q=plan&limit=3");
    expect(all?.results.map((item) => item.title)).toEqual(["Zebra", "Apple", "Mango"]);
    expect(all?.more).toBeUndefined();
    expect(limits).toEqual([3, 4]);
    expect((await routes.request("/search?app=demo&q=plan&limit=91")).status).toBe(400);
  });

  test("loads more of one app that searches with several Queries", async () => {
    const twoQueries = compileCapabilities(
      "demo",
      defineCapabilities({
        ...capabilities,
        queries: {
          first: { ...capabilities.queries.search, universalSearch: { tags: [{ tag: "first", title: "First", description: "First." }] } },
          second: {
            ...capabilities.queries.search,
            universalSearch: { tags: [{ tag: "second", title: "Second", description: "Second." }] },
          },
        },
      }),
    ).manifest;
    const limits: number[] = [];
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [{ ...app, manifest: twoQueries }],
      fetch: async (url, init) => {
        const query = new URL(String(url)).pathname.split("/").at(-1)!;
        const { limit } = JSON.parse(String(init?.body)).input as { limit: number };
        limits.push(limit);
        return Response.json({
          data: Array.from({ length: Math.min(limit, 20) }, (_, index) => ({
            ref: { type: "demo.item", id: `${query}-${index}` },
            title: `${query} ${index}`,
            links: [{ rel: "open", href: `/app/demo/${query}-${index}` }],
          })),
        });
      },
    });
    const stream = lines(await routes.request("/search?app=demo&q=plan&limit=40", { headers: NDJSON }));
    let demo: SearchStreamLine | undefined;
    for (let line = await stream.next(); line; line = await stream.next()) if (line.type === "provider") demo = line;
    expect(limits).toEqual([41, 41]);
    expect(demo?.type === "provider" && demo.results).toHaveLength(40);
    expect(demo?.type === "provider" && demo.more).toBeUndefined();
  });

  test("answers the catalog and unsupported tags in the same two-line shape", async () => {
    let calls = 0;
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [app],
      fetch: async () => {
        calls += 1;
        return Response.json({ data: [] });
      },
    });
    for (const [path, unsupportedTags] of [
      ["/search", undefined],
      ["/search?q=x&tag=missing", ["missing"]],
    ] satisfies Array<[string, string[] | undefined]>) {
      const stream = lines(await routes.request(path, { headers: NDJSON }));
      expect(await stream.next()).toEqual({
        type: "start",
        query: path === "/search" ? "" : "x",
        apps: [
          {
            id: "demo",
            name: "Demo",
            icon: "ti ti-box",
            tags: [{ tag: "item", title: "Items", description: "Show test items.", aliases: ["thing"] }],
          },
        ],
        providers: [],
        ...(unsupportedTags ? { unsupportedTags } : {}),
      });
      expect(await stream.next()).toEqual({ type: "done", status: "complete", count: 0 });
      expect(await stream.next()).toBeUndefined();
    }
    expect(calls).toBe(0);
  });

  test("keeps the merged JSON response for every client that does not ask for a stream", async () => {
    const routes = createSearchRoutes({
      authenticate,
      listCapabilities: async () => [provider(1), provider(2)],
      fetch: async (url) => {
        const appId = new URL(String(url)).hostname;
        return appId === "search-02" ? Response.json({}, { status: 500 }) : found(appId);
      },
    });
    for (const accept of [undefined, "application/json", "*/*"]) {
      const response = await routes.request("/search?q=plan", accept ? { headers: { accept } } : {});
      expect(response.headers.get("content-type")).toStartWith("application/json");
      expect(await response.json()).toMatchObject({
        query: "plan",
        count: 1,
        items: [{ appId: "search-01" }],
        failedApps: ["search-02"],
      });
    }
  });
});

test("app access hides search provider names, tags and content before fanout", async () => {
  let calls = 0;
  const hidden = provider(1);
  const routes = createSearchRoutes({
    authenticate,
    listCapabilities: async () => [hidden],
    listApps: async () => [
      {
        id: hidden.appId,
        name: "Secret app",
        description: "Secret",
        icon: hidden.appIcon,
        baseUrl: "http://secret.invalid",
        routes: [],
        access: { kind: "roles", roles: ["admin"] },
      },
    ],
    fetch: async () => {
      calls++;
      return Response.json({ data: [] });
    },
  });
  for (const accept of ["application/json", "application/x-ndjson"]) {
    const response = await routes.request("/search?q=secret", { headers: { accept } });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(hidden.appId);
    expect(text).not.toContain("Secret app");
  }
  expect(calls).toBe(0);
});
