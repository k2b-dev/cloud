import { describe, expect, expectTypeOf, mock, test } from "bun:test";
import { fail, ok, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import {
  CAPABILITY_ERROR_STATUSES,
  CAPABILITY_MAX_RESULT_BYTES,
  type CapabilityActionCallReview,
  type CapabilityActionManifest,
  type CapabilityActionPolicy,
  type CapabilityDefinitions,
  type CapabilityErrorStatus,
  type CapabilityManifest,
  CapabilityPageSchema,
  type CapabilityQueryManifest,
  CapabilitySemanticLinkSchema,
  CloudResourceViewSchema,
  cloudResourceRefAppId,
  defineCapabilities,
  resolveCapabilityResourceReader,
  UniversalSearchDataSchema,
  UniversalSearchInputSchema,
} from "../contracts/capabilities";
import type { MutationResult } from "../contracts/shared";
import {
  capabilityHash,
  capabilityManifestEvolutionIssues,
  compileCapabilities,
  compileCapabilityPresentation,
  invokeCompiledCapability,
  parseCapabilityManifest,
  resolveCapabilityActionWording,
  resolveCapabilityManifestPresentation,
  reviewCompiledCapability,
  serializeCapabilityProviderResult,
} from "./capabilities";
import { projectSchema } from "./capability-schemas";

const context = {
  actor: {
    kind: "user" as const,
    user: { id: "user-1", roles: ["user"] } as any,
  },
  accessSubject: { type: "user" as const, userId: "user-1" },
  user: { id: "user-1", roles: ["user"] } as any,
  locale: "en",
  requestId: "request-1",
  origin: "http" as const,
  signal: new AbortController().signal,
};

const example = () =>
  defineCapabilities({
    protocolVersion: 2,
    types: {
      item: { title: "Item", description: "One test item.", reader: "get" },
    },
    queries: {
      get: {
        title: "Get item",
        description: "Loads one item by its stable id.",
        input: z.object({ id: z.string().max(100).describe("Stable item id.") }).strict(),
        data: z.object({ id: z.string(), name: z.string() }).strict(),
        openWorld: false,
        run: async (input) =>
          ok({
            data: { id: input.id, name: "Example" },
            refs: [{ type: "example.item", id: input.id }],
          }),
      },
    },
    actions: {
      rename: {
        title: "Rename item",
        description: "Renames one item.",
        input: z
          .object({
            id: z.string().max(100).describe("Stable item id."),
            name: z.string().max(120).describe("New item name."),
          })
          .strict(),
        data: z.object({ id: z.string(), name: z.string() }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        approval: "rememberable",
        review: async (input) =>
          ok({
            message: "This item will be renamed.",
            details: [{ label: "New name", value: input.name }],
            links: [{ rel: "open", href: `/app/example/${input.id}` }],
            approvalScope: `item:${input.id}`,
          }),
        run: async (input) => ok({ data: input, refs: [{ type: "example.item", id: input.id }] }),
      },
    },
  });

describe("capability v1 compilation", () => {
  test("rejects app ids that cannot be projected to stable qualified and MCP ids", () => {
    expect(() => compileCapabilities("example_app", example())).toThrow();
  });

  test("a type keeps its icon colour from the shared palette and rejects any other", () => {
    const coloured = example();
    const compiled = compileCapabilities("example", {
      ...coloured,
      types: { item: { ...coloured.types.item, color: "emerald" } },
    });
    expect(compiled.manifest.types[0]?.color).toBe("emerald");
    expect(compileCapabilities("example", example()).manifest.types[0]).not.toHaveProperty("color");
    expect(() =>
      compileCapabilities("example", {
        ...coloured,
        // @ts-expect-error a colour outside the palette
        types: { item: { ...coloured.types.item, color: "#ff0000" } },
      }),
    ).toThrow();
  });

  test("builds deterministic namespaced manifests and schemas", () => {
    const first = compileCapabilities("example", example());
    const second = compileCapabilities("example", example());
    expect(first.manifest).toEqual(second.manifest);
    expect(first.manifest.types[0]?.localId).toBe("item");
    expect(first.manifest.types[0]?.reader).toBe("get");
    expect(first.manifest.queries[0]?.localId).toBe("get");
    expect(first.manifest.queries[0]?.openWorld).toBe(false);
    expect(first.manifest.queries[0]?.dataSchema).toBeDefined();
    expect(first.manifest.actions[0]?.approval).toBe("rememberable");
    expect(first.manifest.actions[0]?.review).toBe(true);
    expect(first.manifest.manifestHash).toHaveLength(64);
  });

  test("resolves localized presentation without changing stable capability semantics", () => {
    const definitions = defineCapabilities({
      ...example(),
      presentation: {
        baseLocale: "en",
        translations: {
          de: {
            types: { item: { title: "Element", description: "Ein Testelement." } },
            queries: {
              get: {
                title: "Element lesen",
                description: "Liest ein Element anhand seiner stabilen ID.",
                input: { id: "Stabile Element-ID." },
              },
            },
          },
        },
      },
    });
    const compiled = compileCapabilities("example", definitions);
    const localized = resolveCapabilityManifestPresentation(compiled.manifest, compiled.presentation, "de-CH");

    expect(localized.types[0]).toMatchObject({ localId: "item", title: "Element", reader: "get" });
    expect(localized.queries[0]).toMatchObject({
      localId: "get",
      title: "Element lesen",
      openWorld: false,
      schemaHash: compiled.manifest.queries[0]?.schemaHash,
    });
    expect(localized.queries[0]?.inputSchema).toMatchObject({ properties: { id: { description: "Stabile Element-ID." } } });
    expect(localized.actions[0]).toEqual(compiled.manifest.actions[0]);
    expect(localized.manifestHash).not.toBe(compiled.manifest.manifestHash);
    expect(resolveCapabilityManifestPresentation(compiled.manifest, compiled.presentation, "fr")).toEqual(compiled.manifest);
  });

  test("localizes each path through a shared $defs schema without changing the shared registry form", () => {
    const amount = z
      .object({ value: z.number().describe("Amount."), unit: z.string().describe("Unit.") })
      .strict()
      .meta({ id: "CapabilitiesTestAmount" });
    const base = example();
    const definitions = defineCapabilities({
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries.get,
          input: z
            .object({
              id: z.string().describe("Stable item ID."),
              limit: amount.optional().describe("Upper bound."),
              steps: z.array(amount).max(3).optional().describe("Steps."),
            })
            .strict(),
        },
      },
      presentation: {
        baseLocale: "en",
        translations: {
          de: { queries: { get: { input: { "limit.value": "Höchstbetrag.", "steps[].unit": "Einheit eines Schritts." } } } },
        },
      },
    });
    const compiled = compileCapabilities("example", definitions);
    const input = compiled.manifest.queries[0]!.inputSchema;
    expect(input).toMatchObject({
      properties: { limit: { $ref: "#/$defs/CapabilitiesTestAmount" }, steps: { items: { $ref: "#/$defs/CapabilitiesTestAmount" } } },
    });

    const localized = resolveCapabilityManifestPresentation(compiled.manifest, compiled.presentation, "de").queries[0]!.inputSchema;
    expect(localized).toMatchObject({
      properties: {
        limit: { description: "Upper bound.", properties: { value: { description: "Höchstbetrag." }, unit: { description: "Unit." } } },
        steps: { items: { properties: { value: { description: "Amount." }, unit: { description: "Einheit eines Schritts." } } } },
      },
      $defs: { CapabilitiesTestAmount: { properties: { value: { description: "Amount." }, unit: { description: "Unit." } } } },
    });
    expect(z.fromJSONSchema(localized).safeParse({ id: "a", limit: { value: 1, unit: "kg" }, steps: [] }).success).toBe(true);
    expect(compiled.manifest.queries[0]!.inputSchema).toEqual(input);
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          ...definitions,
          presentation: { baseLocale: "en", translations: { de: { queries: { get: { input: { "limit.missing": "Fehlt." } } } } } },
        }),
      ),
    ).toThrow('field path "limit.missing" does not exist');
  });

  test("publishing a schema once under $defs is not a breaking evolution, while narrowing it still is", () => {
    const base = example();
    const manifest = (amount: z.ZodType) =>
      compileCapabilities(
        "example",
        defineCapabilities({
          ...base,
          queries: {
            ...base.queries,
            get: {
              ...base.queries.get,
              input: z.object({ id: z.string().describe("Stable item ID."), limit: amount.optional().describe("Limit.") }).strict(),
            },
          },
        }),
      ).manifest;
    const amount = z.object({ value: z.number().describe("Amount.") }).strict();
    const inline = manifest(amount);
    const shared = manifest(amount.meta({ id: "CapabilitiesEvolutionAmount" }));
    expect(shared.queries[0]!.inputSchema).toHaveProperty("$defs.CapabilitiesEvolutionAmount");
    expect(capabilityManifestEvolutionIssues(inline, shared)).toEqual([]);
    expect(capabilityManifestEvolutionIssues(shared, inline)).toEqual([]);
    const narrowed = manifest(
      z
        .object({ value: z.number().max(10).describe("Amount.") })
        .strict()
        .meta({ id: "CapabilitiesEvolutionNarrowed" }),
    );
    expect(capabilityManifestEvolutionIssues(inline, narrowed)).toContain("Query get input.limit.value changed");
  });

  test("a higher maximum of an input number is additive; a lower one and any other change of it are not", () => {
    const base = example();
    const manifest = (limit: z.ZodType, data: z.ZodType = z.number()) =>
      compileCapabilities(
        "example",
        defineCapabilities({
          ...base,
          queries: {
            ...base.queries,
            get: {
              ...base.queries.get,
              input: z.object({ id: z.string().describe("Stable item ID."), limit: limit.describe("Limit.") }).strict(),
              data: z.object({ id: z.string(), count: data }).strict(),
              run: async () => ({ ok: true, data: { data: { id: "1", count: 1 }, summary: "1" } }) as const,
            },
          },
        }),
      ).manifest;
    const limit = (max: number) => z.number().int().min(1).max(max).default(20);
    const issues = (next: z.ZodType) => capabilityManifestEvolutionIssues(manifest(limit(50)), manifest(next));
    expect(issues(limit(200))).toEqual([]);
    // without a maximum of its own, an integer reaches up to the largest safe one
    expect(issues(z.number().int().min(1).default(20))).toEqual([]);
    for (const next of [
      limit(40),
      z.number().int().min(2).max(200).default(20),
      z.number().int().min(1).max(200).default(30),
      z.number().min(1).max(200).default(20),
    ])
      expect(issues(next)).toEqual(["Query get input.limit changed"]);
    // a result may not grow past what its readers were promised
    expect(capabilityManifestEvolutionIssues(manifest(limit(50), z.number().max(50)), manifest(limit(50), z.number().max(200)))).toEqual([
      "Query get data.count changed",
    ]);
  });

  test("publishes an operation revision, rejects an invalid one and never lets it go down", () => {
    const base = example();
    const revised = (query?: number, action?: number) =>
      compileCapabilities(
        "example",
        defineCapabilities({
          ...base,
          queries: { get: { ...base.queries.get, ...(query === undefined ? {} : { revision: query }) } },
          actions: { rename: { ...base.actions.rename, ...(action === undefined ? {} : { revision: action }) } },
        }),
      ).manifest;
    const first = revised();
    const second = revised(2, 3);
    expect(first.queries[0]).not.toHaveProperty("revision");
    expect(second.queries[0]!.revision).toBe(2);
    expect(second.actions[0]!.revision).toBe(3);
    // A revision is a meaning, not a schema: the schema hash stays.
    expect(second.queries[0]!.schemaHash).toBe(first.queries[0]!.schemaHash);
    expect(capabilityManifestEvolutionIssues(first, second)).toEqual([]);
    expect(capabilityManifestEvolutionIssues(second, first)).toEqual(["Query get revision went down", "Action rename revision went down"]);
    for (const invalid of [1, 2.5, 1001]) expect(() => revised(invalid)).toThrow("revision must be an integer from 2 to 1000");
  });

  test("rejects presentation keys that do not exist in the stable manifest", () => {
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          ...example(),
          presentation: { baseLocale: "en", translations: { de: { queries: { missing: { title: "Fehlt" } } } } },
        }),
      ),
    ).toThrow('unknown localId "missing"');
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          ...example(),
          presentation: { baseLocale: "en", translations: { de: { queries: { get: { input: { missing: "Fehlt." } } } } } },
        }),
      ),
    ).toThrow('field path "missing" does not exist');
  });

  test("requires resource readers to be canonical Queries", () => {
    const definitions = (reader: string, input: z.ZodType) =>
      defineCapabilities({
        protocolVersion: 2,
        types: { item: { title: "Item", description: "One item.", reader } },
        queries: {
          read: {
            title: "Read item",
            description: "Reads one item.",
            input,
            data: z.object({ id: z.string() }).strict(),
            openWorld: false,
            run: async () => ok({ data: { id: "one" } }),
          },
        },
      });

    expect(() => compileCapabilities("example", definitions("missing", z.object({ id: z.string().describe("Id.") }).strict()))).toThrow(
      "must name an existing Query",
    );
    expect(() => compileCapabilities("example", definitions("read", z.object({ key: z.string().describe("Key.") }).strict()))).toThrow(
      "must require a string id field",
    );
    expect(() =>
      compileCapabilities(
        "example",
        definitions("read", z.object({ id: z.string().describe("Id."), scope: z.string().describe("Scope.") }).strict()),
      ),
    ).toThrow("cannot require fields other than id");
    expect(() =>
      compileCapabilities("example", definitions("read", z.object({ id: z.string().describe("Id.").optional() }).strict())),
    ).toThrow("must require a string id field");
    expect(() => compileCapabilities("example", definitions("read", z.object({ id: z.number().describe("Id.") }).strict()))).toThrow(
      "must require a string id field",
    );
    expect(() =>
      compileCapabilities(
        "example",
        definitions("read", z.object({ id: z.string().describe("Id."), cursor: z.string().describe("Cursor.").optional() }).strict()),
      ),
    ).not.toThrow();
  });

  test("resolves the current reader from a qualified resource reference", () => {
    const manifest = compileCapabilities("example", example()).manifest;
    expect(resolveCapabilityResourceReader(manifest, { type: "example.item", id: "one" })?.localId).toBe("get");
    expect(resolveCapabilityResourceReader(manifest, { type: "other.item", id: "one" })).toBeNull();
    expect(resolveCapabilityResourceReader(manifest, { type: "example.unknown", id: "one" })).toBeNull();
    const withoutReader = { ...manifest, types: [{ ...manifest.types[0]!, reader: undefined }] };
    expect(resolveCapabilityResourceReader(withoutReader, { type: "example.item", id: "one" })).toBeNull();
    expect(cloudResourceRefAppId({ type: "example.item", id: "one" })).toBe("example");
  });

  test("treats adding a reader as additive and changing it as breaking", () => {
    const current = example();
    const withoutReader = compileCapabilities(
      "example",
      defineCapabilities({ ...current, types: { item: { title: "Item", description: "One test item." } } }),
    ).manifest;
    const withReader = compileCapabilities("example", current).manifest;
    expect(capabilityManifestEvolutionIssues(withoutReader, withReader)).toEqual([]);
    expect(capabilityManifestEvolutionIssues(withReader, withoutReader)).toContain("Type item reader changed");
    const replacement = structuredClone(withReader);
    replacement.types[0]!.reader = "other.read";
    expect(capabilityManifestEvolutionIssues(withReader, replacement)).toContain("Type item reader changed");
  });

  test("no-approval actions must be non-destructive and closed-world", () => {
    const action = {
      title: "Write",
      description: "Write a recoverable file.",
      input: z.object({}).strict(),
      data: z.object({}).strict(),
      destructive: false,
      openWorld: false,
      idempotency: "required" as const,
      approval: "none" as const,
      review: async () => ok({ message: "Write the file." }),
      run: async () => ok({ data: {} }),
    };
    const compile = (effects: { destructive?: boolean; openWorld?: boolean }) =>
      compileCapabilities("example", defineCapabilities({ protocolVersion: 2, actions: { write: { ...action, ...effects } } }));
    expect(compile({}).manifest.actions[0]?.approval).toBe("none");
    expect(() => compile({ destructive: true })).toThrow("cannot skip approval");
    expect(() => compile({ openWorld: true })).toThrow("cannot skip approval");
  });

  test("requires a closed-world review before approval can be remembered", () => {
    const action = {
      title: "Update item",
      description: "Updates one item.",
      input: z.object({ id: z.string().describe("Stable item id.") }).strict(),
      data: z.object({}).strict(),
      destructive: false,
      idempotency: "required" as const,
      approval: "rememberable" as const,
      run: async () => ok({ data: {} }),
    };

    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          actions: { update: { ...action, openWorld: false } },
        }),
      ),
    ).toThrow("must provide a review");

    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          actions: {
            update: {
              ...action,
              openWorld: true,
              review: async () => ok({ message: "This item will be updated." }),
            },
          },
        }),
      ),
    ).toThrow("cannot remember approval for an open-world effect");
  });

  test("enforces the Action declaration rule at compile time", () => {
    const base = {
      title: "Delete item",
      description: "Deletes one item.",
      input: z.object({ id: z.string().describe("Stable item id.") }).strict(),
      data: z.object({}).strict(),
      run: async () => ok({ data: {} }),
    };
    const compile = (action: Record<string, unknown>) =>
      compileCapabilities("example", defineCapabilities({ protocolVersion: 2, actions: { remove: { ...base, ...action } as never } }));
    const review = async () => ok({ message: "This item will be deleted." });

    expect(() => compile({ destructive: true, openWorld: false, idempotency: "required" })).toThrow(
      "is destructive and must declare review()",
    );
    expect(() => compile({ destructive: true, openWorld: false, idempotency: "none", review })).toThrow(
      'is destructive and must declare idempotency: "required"',
    );
    expect(() => compile({ destructive: false, openWorld: true, idempotency: "required" })).toThrow(
      "is open-world and must declare review()",
    );
    expect(() => compile({ destructive: false, openWorld: true, idempotency: "none", review })).toThrow(
      'is open-world and must declare idempotency: "required"',
    );
    expect(() => compile({ destructive: false, openWorld: true, idempotency: "required", review, approval: "rememberable" })).toThrow(
      "cannot remember approval for an open-world effect",
    );
    expect(() => compile({ destructive: true, openWorld: false, idempotency: "required", review, approval: "rememberable" })).toThrow(
      "cannot remember approval for a destructive effect",
    );

    // A destructive Action that is reviewable and safely repeatable is accepted.
    const compiled = compile({ destructive: true, openWorld: false, idempotency: "required", review });
    expect(compiled.manifest.actions[0]).toMatchObject({ localId: "remove", destructive: true, idempotency: "required", review: true });
  });

  test("requires one globally unique local id across all capability kinds", () => {
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          types: { item: { title: "Item", description: "One item." } },
          queries: {
            item: {
              title: "Get item",
              description: "Loads one item.",
              input: z.object({}).strict(),
              data: z.object({}).strict(),
              openWorld: false,
              run: async () => ok({ data: {} }),
            },
          },
        }),
      ),
    ).toThrow("declared more than once across Types, Queries, and Actions");
  });

  test("requires a cursor exactly when another page exists", () => {
    expect(CapabilityPageSchema.safeParse({ hasMore: true, nextCursor: "next" }).success).toBe(true);
    expect(CapabilityPageSchema.safeParse({ hasMore: false }).success).toBe(true);
    expect(CapabilityPageSchema.safeParse({ hasMore: true }).success).toBe(false);
    expect(CapabilityPageSchema.safeParse({ hasMore: false, nextCursor: "next" }).success).toBe(false);
  });

  test("rejects open inputs and undocumented fields", () => {
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            bad: {
              title: "Bad",
              description: "Open input.",
              input: z.looseObject({ value: z.string().describe("Value.") }),
              data: z.string(),
              openWorld: false,
              run: async () => ok({ data: "" }),
            },
          },
        }),
      ),
    ).toThrow("must reject unknown properties");

    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            bad: {
              title: "Bad",
              description: "Undocumented input.",
              input: z.object({ value: z.string() }).strict(),
              data: z.string(),
              openWorld: false,
              run: async () => ok({ data: "" }),
            },
          },
        }),
      ),
    ).toThrow("needs a concise Zod description");

    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          actions: {
            bad: {
              title: "Bad",
              description: "Collides with a transport field.",
              input: z.object({ idempotencyKey: z.string().describe("Collision.") }).strict(),
              data: z.object({}).strict(),
              destructive: false,
              openWorld: false,
              idempotency: "required",
              run: async () => ok({ data: {} }),
            },
          },
        }),
      ),
    ).toThrow('input field "idempotencyKey" is reserved');
  });

  test("projects the caller side of input normalization", () => {
    const compiled = compileCapabilities(
      "example",
      defineCapabilities({
        protocolVersion: 2,
        queries: {
          normalize: {
            title: "Normalize",
            description: "Normalizes caller input before execution.",
            input: z
              .object({
                value: z
                  .string()
                  .describe("Value to normalize.")
                  .transform((value) => value.trim()),
              })
              .strict(),
            data: z.string(),
            openWorld: false,
            run: async ({ value }) => ok({ data: value }),
          },
        },
      }),
    );
    expect(z.fromJSONSchema(compiled.manifest.queries[0]!.inputSchema).parse({ value: " value " })).toEqual({
      value: " value ",
    });
  });

  test("publishes defaulted inputs as optional and applies defaults in Core", () => {
    const definitions = defineCapabilities({
      protocolVersion: 2,
      queries: {
        list: {
          title: "List items",
          description: "Lists items with a bounded default.",
          input: z.object({ limit: z.number().int().min(1).max(100).default(25).describe("Maximum number of items.") }).strict(),
          data: z.array(z.string()).max(100),
          openWorld: false,
          run: async ({ limit }) => ok({ data: [String(limit)] }),
        },
      },
    });
    const compiled = compileCapabilities("example", definitions);
    const query = compiled.manifest.queries[0]!;
    expect(query.inputSchema.required).toBeUndefined();
    const reconstructed = z.fromJSONSchema(query.inputSchema);
    expect(reconstructed.parse({})).toEqual({ limit: 25 });
  });

  test("requires descriptions on nested input properties", () => {
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            bad: {
              title: "Bad",
              description: "Contains an undocumented nested field.",
              input: z
                .object({
                  filter: z.object({ value: z.string() }).strict().describe("Filter values."),
                })
                .strict(),
              data: z.object({}).strict(),
              openWorld: false,
              run: async () => ok({ data: {} }),
            },
          },
        }),
      ),
    ).toThrow("input.filter.value needs a concise Zod description");
  });

  test("allows multiple Universal Search queries per app", () => {
    const searchQuery = {
      title: "Search items",
      description: "Finds items for the global search surface.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "item", title: "Items", description: "Search test items." }],
      },
      run: async () => ok({ data: [] }),
    };
    const compiled = compileCapabilities(
      "example",
      defineCapabilities({
        protocolVersion: 2,
        queries: {
          first: searchQuery,
          second: {
            ...searchQuery,
            universalSearch: {
              tags: [
                {
                  tag: "other",
                  title: "Other",
                  description: "Search other items.",
                },
              ],
            },
          },
        },
      }),
    );
    expect(compiled.manifest.queries.filter((query) => query.universalSearch).map((query) => query.localId)).toEqual(["first", "second"]);

    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            first: searchQuery,
            local_only: {
              ...searchQuery,
              universalSearch: undefined,
            },
          },
        }),
      ),
    ).not.toThrow();
  });

  test("requires the canonical Universal Search schemas", () => {
    expect(() =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            search: {
              title: "Search items",
              description: "Find items.",
              input: z.object({ query: z.string().describe("Search text.") }).strict(),
              data: UniversalSearchDataSchema,
              openWorld: false,
              universalSearch: { tags: [{ tag: "item", title: "Items", description: "Show items." }] },
              run: async () => ok({ data: [] }),
            },
          },
        }),
      ),
    ).toThrow("must use UniversalSearchInputSchema");
  });

  test("allows opaque foreign refs and rejects undeclared refs owned by the provider", async () => {
    const compiled = compileCapabilities(
      "example",
      defineCapabilities({
        protocolVersion: 2,
        types: { item: { title: "Item", description: "One test item." } },
        queries: {
          list: {
            title: "List items",
            description: "Lists navigable item cards.",
            input: z.object({}).strict(),
            data: UniversalSearchDataSchema,
            openWorld: false,
            run: async () =>
              ok({
                data: [
                  {
                    ref: { type: "other.item", id: "one" },
                    title: "One",
                    links: [{ rel: "open", href: "/app/example/one" }],
                  },
                ],
              }),
          },
        },
      }),
    );
    const query = compiled.manifest.queries[0]!;
    const foreign = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "list",
      input: {},
      expectedSchemaHash: query.schemaHash,
      context,
    });

    expect(foreign).toMatchObject({
      ok: true,
      data: { data: [{ ref: { type: "other.item", id: "one" } }] },
    });

    compiled.queries.get("list")!.definition.run = async () =>
      ok({
        data: [
          {
            ref: { type: "example.missing", id: "one" },
            title: "One",
            links: [{ rel: "open", href: "/app/example/one" }],
          },
        ],
      });
    const local = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "list",
      input: {},
      expectedSchemaHash: query.schemaHash,
      context,
    });
    expect(local).toMatchObject({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", message: "Capability returned undeclared resource type example.missing", status: 500 },
    });
  });

  test("requires every Universal Search result to provide an open link", async () => {
    const compiled = compileCapabilities(
      "example",
      defineCapabilities({
        protocolVersion: 2,
        types: { item: { title: "Item", description: "One item." } },
        queries: {
          search: {
            title: "Search items",
            description: "Finds items.",
            input: UniversalSearchInputSchema,
            data: UniversalSearchDataSchema,
            openWorld: false,
            universalSearch: { tags: [{ tag: "item", title: "Items", description: "Search items." }] },
            run: async () =>
              ok({
                data: [
                  {
                    ref: { type: "example.item", id: "one" },
                    title: "One",
                    links: [{ rel: "preview", href: "/app/example/one/preview" }],
                  },
                ],
              }),
          },
        },
      }),
    );
    const query = compiled.manifest.queries[0]!;
    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "search",
      input: { query: "one", tags: ["item"], limit: 10 },
      expectedSchemaHash: query.schemaHash,
      context,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", message: "Universal Search results must include an open link", status: 500 },
    });
  });

  test("accepts exactly 400 KiB of manifest and rejects one additional byte", () => {
    const definitions = (padding: number) =>
      defineCapabilities({
        protocolVersion: 2,
        queries: {
          read: {
            title: "Read fixture",
            description: "Returns a fixed payload to measure the manifest boundary.",
            input: z.object({}).strict(),
            data: z.object({ text: z.literal("x".repeat(padding)) }).strict(),
            openWorld: false,
            run: async () => ok({ data: { text: "x".repeat(padding) } }),
          },
        },
      });
    const baseline = Buffer.byteLength(JSON.stringify(compileCapabilities("example", definitions(0)).manifest));
    const padding = 400 * 1024 - baseline;
    const accepted = compileCapabilities("example", definitions(padding));
    expect(Buffer.byteLength(JSON.stringify(accepted.manifest))).toBe(409600);
    expect(() => compileCapabilities("example", definitions(padding + 1))).toThrow("manifest exceeds the 409600-byte");
  });

  test("rejects manifests that are too large for the bounded live registry", () => {
    const fields = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`field_${index}`, z.string().describe(`Documented field ${index}. ${"x".repeat(100)}`)]),
    );
    const queries = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [
        `query_${index}`,
        {
          title: `Query ${index}`,
          description: `A deliberately large public query ${index}.`,
          input: z.object(fields).strict(),
          data: z.object({ id: z.string() }).strict(),
          openWorld: false,
          run: async () => ok({ data: { id: "one" } }),
        },
      ]),
    );

    expect(() => compileCapabilities("example", defineCapabilities({ protocolVersion: 2, queries }))).toThrow(
      "manifest exceeds the 409600-byte",
    );
  });

  test("keeps the producer strict about declarations its release does not define", () => {
    // `defineCapabilities` infers its argument, so a declaration written for a newer release still
    // type-checks here. The compiler must reject a field it does not define instead of dropping it.
    const base = example();
    const search = {
      title: "Search items",
      description: "Finds items.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: { tags: [{ tag: "item", title: "Items", description: "Search items." }] },
      run: async () => ok({ data: [] }),
    };
    const open = {
      title: "Open item",
      description: "Opens one item.",
      input: z.object({ id: z.string().max(100).describe("Stable item id.") }).strict(),
      path: "/app/example",
    };
    const rejects = (definitions: CapabilityDefinitions, message: string) =>
      expect(() => compileCapabilities("example", definitions)).toThrow(message);

    expect(() =>
      compileCapabilities("example", defineCapabilities({ ...base, queries: { ...base.queries, search }, commands: { open } })),
    ).not.toThrow();
    rejects(
      defineCapabilities({ ...base, futureEvents: { changed: { title: "Changed" } } }),
      'Capability declaration contains unsupported field "futureEvents"',
    );
    rejects(
      defineCapabilities({ ...base, calendarSource: { calendars: "get", events: "get", subscribe: "rename" } }),
      'calendarSource contains unsupported field "subscribe"',
    );
    rejects(
      defineCapabilities({ ...base, fileProvider: { list: "get", read: "get", trash: "rename" } }),
      'fileProvider contains unsupported field "trash"',
    );
    rejects(
      defineCapabilities({ ...base, types: { item: { ...base.types.item, scope: "owner" } } }),
      'Resource type item contains unsupported field "scope"',
    );
    rejects(
      defineCapabilities({ ...base, queries: { get: { ...base.queries.get, delivery: "events" } } }),
      'Query get contains unsupported field "delivery"',
    );
    rejects(
      defineCapabilities({ ...base, actions: { rename: { ...base.actions.rename, requireStepUp: true } } }),
      'Action rename contains unsupported field "requireStepUp"',
    );
    rejects(
      defineCapabilities({ ...base, commands: { open: { ...open, requiresRoles: ["admin"] } } }),
      'Command open contains unsupported field "requiresRoles"',
    );
    rejects(
      defineCapabilities({
        ...base,
        queries: { ...base.queries, search: { ...search, universalSearch: { ...search.universalSearch, ranking: "recent" } } },
      }),
      'Query search universalSearch contains unsupported field "ranking"',
    );
    const hiddenTag = { tag: "item", title: "Items", description: "Search items.", hidden: true };
    rejects(
      defineCapabilities({ ...base, queries: { ...base.queries, search: { ...search, universalSearch: { tags: [hiddenTag] } } } }),
      'Query search search tag item contains unsupported field "hidden"',
    );
    rejects(
      defineCapabilities({
        ...base,
        queries: {
          get: {
            ...base.queries.get,
            stream: { direction: "read", maxBytes: 1024, read: async () => new Response("item"), maxConcurrent: 1 },
          },
        },
      }),
      'Query get stream contains unsupported field "maxConcurrent"',
    );
  });

  test("revalidates untrusted manifests and their integrity hashes", () => {
    const manifest = compileCapabilities("example", example()).manifest;
    expect(parseCapabilityManifest(structuredClone(manifest), "example")).toEqual(manifest);
    expect(() => parseCapabilityManifest(structuredClone(manifest), "other")).toThrow("manifest appId must be other");

    const tampered = structuredClone(manifest);
    tampered.queries[0]!.dataSchema = { type: "string" };
    expect(() => parseCapabilityManifest(tampered, "example")).toThrow("manifestHash does not match the manifest");

    const collision = structuredClone(manifest);
    collision.queries[0]!.localId = collision.types[0]!.localId;
    const { manifestHash: _manifestHash, ...collisionBase } = collision;
    expect(() => parseCapabilityManifest({ ...collisionBase, manifestHash: capabilityHash(collisionBase) }, "example")).toThrow(
      "declared more than once",
    );
  });

  test("keeps the Universal Search of an app built before result metadata had a format", () => {
    const search = {
      title: "Search items",
      description: "Finds items for the global search surface.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: { tags: [{ tag: "item", title: "Items", description: "Search test items." }] },
      run: async () => ok({ data: [] }),
    };
    const manifest = compileCapabilities("example", defineCapabilities({ protocolVersion: 2, queries: { search } })).manifest;
    const beforeTags = CloudResourceViewSchema.omit({ tag: true });
    // the shapes of earlier releases, all before result Actions
    const beforeActions = beforeTags.omit({ actions: true, location: true });
    const untypedView = beforeActions.omit({ group: true }).extend({
      metadata: z
        .array(z.object({ label: z.string().min(1).max(120), value: z.string().max(1000) }).strict())
        .max(20)
        .optional()
        .describe("Small structured metadata shown with the result."),
    });
    for (const view of [
      beforeTags,
      beforeActions,
      beforeActions.omit({ group: true }),
      untypedView,
      untypedView.omit({ context: true, status: true }),
    ]) {
      const copy = structuredClone(manifest);
      const query = copy.queries[0]!;
      query.dataSchema = projectSchema(z.array(view).max(100), "Universal Search data", "output");
      expect(query.dataSchema).not.toHaveProperty("items.properties.tag");
      query.schemaHash = capabilityHash({ inputSchema: query.inputSchema, dataSchema: query.dataSchema });
      const { manifestHash: _previous, ...base } = copy;
      const sent = { ...base, manifestHash: capabilityHash(base) };
      const parsed = parseCapabilityManifest(sent, "example");
      expect(parsed.manifestHash).toBe(sent.manifestHash);
      expect(parsed.queries[0]?.dataSchema).toEqual(query.dataSchema);
      expect(parsed.queries[0]?.schemaHash).toBe(query.schemaHash);
      expect(parsed.queries[0]?.universalSearch).toEqual(search.universalSearch);
    }
    // The data schema the release before `format` declared; the untyped view above must reproduce it.
    expect(capabilityHash(projectSchema(z.array(untypedView).max(100), "Universal Search data", "output"))).toBe(
      "ee85e1db41be2f7f916468539134714faa4b2e594fad0887bb4cae5bc93d0a88",
    );
  });

  test("keeps the Universal Search of an app built before lookups, and allows lookups only on the current input", () => {
    const search = {
      title: "Search items",
      description: "Finds items for the global search surface.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: { tags: [{ tag: "item", title: "Items", description: "Search test items." }] },
      run: async () => ok({ data: [] }),
    };
    const send = (lookup: boolean) => {
      const manifest = compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: { search: { ...search, universalSearch: { ...search.universalSearch, lookup } } },
        }),
      ).manifest;
      const query = manifest.queries[0]!;
      // the input of the release before `refs`, as such an app declared it
      query.inputSchema = projectSchema(UniversalSearchInputSchema.omit({ refs: true }), "Universal Search input", "input");
      query.schemaHash = capabilityHash({ inputSchema: query.inputSchema, dataSchema: query.dataSchema });
      const { manifestHash: _previous, ...base } = manifest;
      return () => parseCapabilityManifest({ ...base, manifestHash: capabilityHash(base) }, "example");
    };
    expect(send(false)().queries[0]?.universalSearch).toEqual(search.universalSearch);
    // a lookup on the earlier input is a Query this release cannot use: it is left out
    expect(send(true)().queries).toEqual([]);
    // one Query per app answers lookups, so a lookup of an app's resources is one request
    const lookup = { ...search, universalSearch: { ...search.universalSearch, lookup: true } };
    expect(() =>
      compileCapabilities("example", defineCapabilities({ protocolVersion: 2, queries: { search: lookup, again: lookup } })),
    ).toThrow("Only one Universal Search Query may declare lookup; found search, again");
    const one = compileCapabilities("example", defineCapabilities({ protocolVersion: 2, queries: { search: lookup } })).manifest;
    const { manifestHash: _hash, ...twice } = { ...one, queries: [one.queries[0]!, { ...one.queries[0]!, localId: "again" }] };
    expect(() => parseCapabilityManifest({ ...twice, manifestHash: capabilityHash(twice) }, "example")).toThrow(
      "Only one Universal Search Query may declare lookup",
    );
    // the input before `refs` had exactly the four fields
    expect(Object.keys(UniversalSearchInputSchema.omit({ refs: true }).shape)).toEqual(["query", "tags", "scope", "limit"]);
  });

  test("leaves out only the entries this release cannot use", () => {
    const manifest = compileCapabilities("example", example()).manifest;
    const read = (change: (copy: CapabilityManifest) => void): CapabilityManifest => {
      const copy = structuredClone(manifest);
      change(copy);
      const { manifestHash: _previous, ...base } = copy;
      return parseCapabilityManifest({ ...base, manifestHash: capabilityHash(base) }, "example");
    };
    const schemaHash = (operation: CapabilityQueryManifest | CapabilityActionManifest) =>
      capabilityHash({
        inputSchema: operation.inputSchema,
        dataSchema: operation.dataSchema,
        ...(operation.stream ? { stream: operation.stream } : {}),
      });

    // A JSON Schema keyword this release cannot read: the Query goes, and so does the Type reader naming it.
    const unreadable = read((copy) => {
      const query = copy.queries[0]!;
      query.inputSchema = {
        ...query.inputSchema,
        properties: { id: { type: "string", description: "Stable item id.", not: { const: "x" } } },
      };
      query.schemaHash = schemaHash(query);
    });
    expect(unreadable.queries).toEqual([]);
    expect(unreadable.types).toEqual([{ localId: "item", title: "Item", description: "One test item." }]);
    expect(unreadable.actions).toEqual(manifest.actions);

    // A schema hash this release does not reproduce.
    expect(
      read((copy) => {
        copy.queries[0]!.dataSchema = { type: "string" };
      }).queries,
    ).toEqual([]);

    // A write stream this release would run without idempotency.
    const writeQuery = read((copy) => {
      const query = copy.queries[0]!;
      query.stream = { direction: "write", maxBytes: 1024 };
      query.schemaHash = schemaHash(query);
    });
    expect(writeQuery.queries).toEqual([]);
    const nonIdempotentWrite = read((copy) => {
      const action = copy.actions[0]!;
      action.stream = { direction: "write", maxBytes: 1024 };
      action.idempotency = "none";
      action.schemaHash = schemaHash(action);
    });
    expect(nonIdempotentWrite.actions).toEqual([]);
    expect(nonIdempotentWrite.queries).toEqual(manifest.queries);

    // A reader that names no Query: the Type stays without a reader.
    expect(
      read((copy) => {
        copy.types[0]!.reader = "missing";
      }).types[0],
    ).not.toHaveProperty("reader");
  });

  test("allows additive same-id evolution and reports breaking changes", () => {
    const manifest = (input: z.ZodType, data: z.ZodType, openWorld = false) =>
      compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            get: {
              title: "Get item",
              description: "Loads one item.",
              input,
              data,
              openWorld,
              run: async () => ok({ data: {} }),
            },
          },
        }),
      ).manifest;
    const previous = manifest(z.object({ id: z.string().describe("Stable item id.") }).strict(), z.object({ id: z.string() }).strict());
    const additive = manifest(
      z
        .object({
          id: z.string().describe("Stable item id."),
          locale: z.string().describe("Optional locale.").optional(),
        })
        .strict(),
      z.object({ id: z.string(), label: z.string().optional() }).strict(),
    );
    expect(capabilityManifestEvolutionIssues(previous, additive)).toEqual([]);

    const previousArrayItem = manifest(
      z.object({ id: z.string().describe("Stable item id.") }).strict(),
      z.array(z.object({ id: z.string() }).strict()),
    );
    const additiveArrayItem = manifest(
      z.object({ id: z.string().describe("Stable item id.") }).strict(),
      z.array(z.object({ id: z.string(), label: z.string().optional() }).strict()),
    );
    expect(capabilityManifestEvolutionIssues(previousArrayItem, additiveArrayItem)).toEqual([]);

    const previousUnion = manifest(
      z.object({ id: z.string().describe("Stable item id.") }).strict(),
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("first"), id: z.string() }).strict(),
        z.object({ kind: z.literal("second"), id: z.string() }).strict(),
      ]),
    );
    const additiveUnion = manifest(
      z.object({ id: z.string().describe("Stable item id.") }).strict(),
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("first"), id: z.string(), label: z.string().optional() }).strict(),
        z.object({ kind: z.literal("second"), id: z.string() }).strict(),
      ]),
    );
    expect(capabilityManifestEvolutionIssues(previousUnion, additiveUnion)).toEqual([]);

    const clarified = manifest(
      z.object({ id: z.string().describe("A clearer stable item identifier.") }).strict(),
      z.object({ id: z.string().describe("The stable item identifier.") }).strict(),
    );
    expect(capabilityManifestEvolutionIssues(previous, clarified)).toEqual([]);

    const breaking = manifest(
      z
        .object({
          id: z.string().describe("Stable item id."),
          locale: z.string().describe("Required locale."),
        })
        .strict(),
      z.object({ label: z.string() }).strict(),
      true,
    );
    expect(capabilityManifestEvolutionIssues(previous, breaking)).toEqual(
      expect.arrayContaining(["Query get openWorld changed", "Query get input.locale became required", "Query get data.id was removed"]),
    );
  });

  describe("input union evolution", () => {
    const manifest = (expression: z.ZodType) => {
      const result = compileCapabilities(
        "example",
        defineCapabilities({
          protocolVersion: 2,
          queries: {
            search: {
              title: "Search",
              description: "Search with an expression.",
              openWorld: false,
              input: z.object({ expression: z.string().describe("Search expression.") }).strict(),
              data: z.object({}).strict(),
              run: async () => ok({ data: {} }),
            },
          },
        }),
      ).manifest;
      // Compare projected schemas independently of authoring descriptions and closed-input validation.
      result.queries[0]!.inputSchema = z.toJSONSchema(z.object({ expression }).strict(), { io: "input" });
      return result;
    };
    const tagged = (kind: string) => z.object({ kind: z.literal(kind), value: z.string().max(100) }).strict();
    const first = tagged("first");
    const second = tagged("second");
    const third = tagged("third");
    const issues = (previous: z.ZodType, next: z.ZodType) => capabilityManifestEvolutionIssues(manifest(previous), manifest(next));

    test("preserves nested input branches when adding and reordering tags", () => {
      const expression = (extended: boolean) => {
        const leaf = extended ? z.discriminatedUnion("kind", [third, second, first]) : z.discriminatedUnion("kind", [first, second]);
        const group = z.object({ kind: z.literal("group"), items: z.array(leaf).min(1).max(20) }).strict();
        return extended ? z.union([third, group, second, first]) : z.union([first, second, group]);
      };
      expect(issues(expression(false), expression(true))).toEqual([]);
      expect(issues(z.discriminatedUnion("kind", [first, second]), z.discriminatedUnion("kind", [second, first]))).toEqual([]);
    });

    test("allows anyOf additions without requiring disjoint branches", () => {
      expect(issues(z.union([z.string().max(100), z.number()]), z.union([z.boolean(), z.number(), z.string().max(100)]))).toEqual([]);
      expect(issues(z.union([first, second]), z.union([first, second, first.extend({ extra: z.string().optional() })]))).toEqual([]);
    });

    test("proves disjoint required enum tags", () => {
      const multi = z.object({ kind: z.enum(["one", "two"]) }).strict();
      const other = z.object({ kind: z.enum(["three", "four"]) }).strict();
      expect(issues(z.discriminatedUnion("kind", [multi, second]), z.discriminatedUnion("kind", [other, second, multi]))).toEqual([]);
    });

    test("rejects removed branches and narrowed old constraints despite additions", () => {
      const previous = z.discriminatedUnion("kind", [first, second]);
      for (const next of [
        z.discriminatedUnion("kind", [first, third]),
        z.discriminatedUnion("kind", [first, second.extend({ value: z.string().max(10) }), third]),
        z.discriminatedUnion("kind", [first, second.extend({ extra: z.string() }), third]),
        z.discriminatedUnion("kind", [first, second.loose(), third]),
      ])
        expect(issues(previous, next)).not.toEqual([]);
      expect(issues(z.union([first, second, third]), z.union([first, second]))).not.toEqual([]);
    });

    // General JSON Schema oneOf can contain variants that Zod's discriminatedUnion rejects.
    const oneOf = (branches: z.ZodType[]) => {
      const result = manifest(z.union(branches));
      result.queries[0]!.inputSchema = {
        type: "object",
        properties: { expression: { oneOf: branches.map((branch) => z.toJSONSchema(branch, { io: "input" })) } },
        required: ["expression"],
        additionalProperties: false,
      };
      return result;
    };

    test("rejects overlapping, duplicate, optional and unknown oneOf discriminators", () => {
      for (const added of [
        first,
        z.object({ kind: z.enum(["first", "third"]), value: z.string() }).strict(),
        z.object({ kind: z.literal("third").optional(), value: z.string() }).strict(),
        z.object({ kind: z.string(), value: z.string() }).strict(),
      ])
        expect(capabilityManifestEvolutionIssues(oneOf([first, second]), oneOf([first, second, added]))).not.toEqual([]);

      const optional = z.object({ kind: z.literal("first").optional(), value: z.string() }).strict();
      expect(capabilityManifestEvolutionIssues(oneOf([optional, second]), oneOf([optional, second, third]))).not.toEqual([]);
      // Widening one existing variant may introduce an overlap even with no new branch.
      const narrow = z.object({ kind: z.literal("same"), extra: z.string() }).strict();
      const wide = narrow.partial({ extra: true });
      const empty = z.object({ kind: z.literal("same") }).strict();
      expect(capabilityManifestEvolutionIssues(oneOf([narrow, empty]), oneOf([wide, empty]))).not.toEqual([]);
    });

    test("does not confuse title or description fields with annotations", () => {
      for (const name of ["title", "description"]) {
        const withField = z.object({ kind: z.literal("same"), [name]: z.string() }).strict();
        const withoutField = z.object({ kind: z.literal("same") }).strict();
        const widened = withoutField.extend({ [name]: z.string().optional() });
        expect(capabilityManifestEvolutionIssues(oneOf([withField, withoutField]), oneOf([withField, widened]))).not.toEqual([]);
      }
    });

    test("rejects newly constrained optional properties in open variants", () => {
      const open = z.object({ kind: z.literal("first") }).loose();
      const narrowed = open.extend({ extra: z.string().optional() });
      for (const [previous, next] of [
        [z.union([open, second]), z.union([narrowed, second, third])],
        [z.discriminatedUnion("kind", [open, second]), z.discriminatedUnion("kind", [narrowed, second, third])],
      ] as const) {
        expect(previous.safeParse({ kind: "first", extra: 42 }).success).toBe(true);
        expect(next.safeParse({ kind: "first", extra: 42 }).success).toBe(false);
        expect(issues(previous, next)).not.toEqual([]);
      }
    });

    test("preserves literal object values and pattern-admitted properties", () => {
      const withBranch = (branch: Record<string, unknown>) => {
        const result = oneOf([first, second]);
        result.queries[0]!.inputSchema = { type: "object", properties: { expression: { anyOf: [branch, { type: "string" }] } } };
        return result;
      };
      for (const name of ["title", "description"]) {
        expect(
          capabilityManifestEvolutionIssues(withBranch({ enum: [{ [name]: "old" }] }), withBranch({ enum: [{ [name]: "new" }] })),
        ).not.toEqual([]);
      }
      const patterned = { type: "object", properties: {}, additionalProperties: false, patternProperties: { "^extra$": {} } };
      expect(
        capabilityManifestEvolutionIssues(withBranch(patterned), withBranch({ ...patterned, properties: { extra: { type: "string" } } })),
      ).not.toEqual([]);
    });

    test("keeps union-level constraints and output unions strict", () => {
      const previous = oneOf([first, second]);
      const changed = oneOf([first, second, third]);
      changed.queries[0]!.inputSchema.additionalProperties = true;
      expect(capabilityManifestEvolutionIssues(previous, changed)).not.toEqual([]);
      for (const [oldUnion, newUnion] of [
        [z.union([first, second]), z.union([first, second, third])],
        [z.discriminatedUnion("kind", [first, second]), z.discriminatedUnion("kind", [first, second, third])],
      ] as const) {
        const next = manifest(newUnion);
        const before = manifest(oldUnion);
        before.queries[0]!.dataSchema = z.toJSONSchema(oldUnion);
        next.queries[0]!.dataSchema = z.toJSONSchema(newUnion);
        expect(capabilityManifestEvolutionIssues(before, next).some((issue) => issue.startsWith("Query search data"))).toBe(true);
      }
    });
  });

  test("returns structured validation, schema, idempotency, and handler failures", async () => {
    const compiled = compileCapabilities("example", example());
    const query = compiled.manifest.queries[0]!;
    const action = compiled.manifest.actions[0]!;

    const stale = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: "0".repeat(64),
      context,
    });
    expect(stale).toMatchObject({
      ok: false,
      error: { code: "SCHEMA_MISMATCH", status: 409 },
    });

    const invalid = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: {},
      expectedSchemaHash: query.schemaHash,
      context,
    });
    expect(invalid).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED", status: 400 },
    });

    const missingKey = await invokeCompiledCapability({
      compiled,
      kind: "action",
      localId: "rename",
      input: { id: "one", name: "Two" },
      expectedSchemaHash: action.schemaHash,
      context,
    });
    expect(missingKey).toMatchObject({
      ok: false,
      error: { code: "IDEMPOTENCY_KEY_REQUIRED", status: 400 },
    });

    const queryWithKey = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: query.schemaHash,
      context: { ...context, idempotencyKey: "not-valid-for-queries" },
    });
    expect(queryWithKey).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_KEY_NOT_ALLOWED", status: 400 } });

    const deniedDefinitions = {
      ...example(),
      queries: {
        ...example().queries,
        get: {
          ...example().queries!.get!,
          run: async () => fail({ code: "FORBIDDEN", message: "No access", status: 403 }),
        },
      },
    };
    const denied = compileCapabilities("example", deniedDefinitions);
    const deniedResult = await invokeCompiledCapability({
      compiled: denied,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: denied.manifest.queries[0]!.schemaHash,
      context,
    });
    expect(deniedResult).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN", status: 403 },
    });
  });

  test("resolves and validates an Action review without requiring idempotency", async () => {
    const compiled = compileCapabilities("example", example());
    const action = compiled.manifest.actions[0]!;
    const reviewed = await reviewCompiledCapability({
      compiled,
      localId: "rename",
      input: { id: "one", name: "Two" },
      expectedSchemaHash: action.schemaHash,
      context,
    });

    expect(reviewed).toEqual({
      ok: true,
      data: {
        message: "This item will be renamed.",
        details: [{ label: "New name", value: "Two" }],
        links: [{ rel: "open", href: "/app/example/one" }],
        approvalScope: "item:one",
      },
    });

    expect(
      await reviewCompiledCapability({
        compiled,
        localId: "rename",
        input: { id: "one" },
        expectedSchemaHash: action.schemaHash,
        context,
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED", status: 400 } });
  });

  test("fails closed when an advertised review returns an invalid shape", async () => {
    const definitions = example();
    const compiled = compileCapabilities("example", {
      ...definitions,
      actions: {
        ...definitions.actions,
        rename: {
          ...definitions.actions!.rename!,
          review: async () => ok({ message: "", details: [] }),
        },
      },
    });
    const action = compiled.manifest.actions[0]!;

    expect(
      await reviewCompiledCapability({
        compiled,
        localId: "rename",
        input: { id: "one", name: "Two" },
        expectedSchemaHash: action.schemaHash,
        context,
      }),
    ).toEqual({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", message: "Capability review returned an invalid result", status: 500 },
    });
  });

  test("accepts a rememberable review without a scope, so that call asks every time", async () => {
    const definitions = example();
    const compiled = compileCapabilities("example", {
      ...definitions,
      actions: {
        ...definitions.actions,
        rename: {
          ...definitions.actions!.rename!,
          review: async () => ok({ message: "Rename this item." }),
        },
      },
    });
    const action = compiled.manifest.actions[0]!;

    expect(
      await reviewCompiledCapability({
        compiled,
        localId: "rename",
        input: { id: "one", name: "Two" },
        expectedSchemaHash: action.schemaHash,
        context,
      }),
    ).toEqual({ ok: true, data: { message: "Rename this item." } });
  });

  test("fails closed when a review returns a scope its Action cannot remember", async () => {
    const definitions = example();
    const { approval: _approval, ...rename } = definitions.actions!.rename!;
    const compiled = compileCapabilities("example", { ...definitions, actions: { ...definitions.actions, rename } });
    const action = compiled.manifest.actions[0]!;

    expect(
      await reviewCompiledCapability({
        compiled,
        localId: "rename",
        input: { id: "one", name: "Two" },
        expectedSchemaHash: action.schemaHash,
        context,
      }),
    ).toMatchObject({ ok: false, error: { code: "INVALID_APP_RESPONSE", status: 500 } });
  });

  test("rejects malformed provider review failures", async () => {
    const definitions = example();
    const compiled = compileCapabilities("example", {
      ...definitions,
      actions: {
        ...definitions.actions,
        rename: {
          ...definitions.actions!.rename!,
          review: async () => ({ ok: false, error: {} }) as never,
        },
      },
    });
    const action = compiled.manifest.actions[0]!;
    const reviewed = await reviewCompiledCapability({
      compiled,
      localId: "rename",
      input: { id: "one", name: "Two" },
      expectedSchemaHash: action.schemaHash,
      context,
    });
    expect(reviewed).toEqual({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", message: "Capability review returned an invalid error", status: 500 },
    });
  });

  test("reports unexpected handler failures without changing the public error", async () => {
    const base = example();
    const definitions = {
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries!.get!,
          run: async () => {
            throw new Error("database password must stay private");
          },
        },
      },
    };
    const compiled = compileCapabilities("example", definitions);
    const errors: unknown[] = [];
    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context,
      onUnexpectedError: (error) => errors.push(error),
    });
    expect(errors).toHaveLength(1);
    expect(result).toEqual({ ok: false, error: { code: "INTERNAL", message: "Capability execution failed", status: 500 } });
    expect(JSON.stringify(result)).not.toContain("password");
  });

  test("reports invalid provider results internally without exposing schema details", async () => {
    const base = example();
    const definitions = {
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries!.get!,
          run: async () => ok({ data: { id: "one", name: "Example", privateToken: "must-not-leak" } }),
        },
      },
    };
    const compiled = compileCapabilities("example", definitions);
    const errors: unknown[] = [];
    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context,
      onUnexpectedError: (error) => errors.push(error),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect((errors[0] as Error).message).toContain('"path":["data"]');
    expect((errors[0] as Error).message).toContain("privateToken");
    expect(result).toEqual({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", message: "Capability returned an invalid result", status: 500 },
    });
    expect(JSON.stringify(result)).not.toContain("privateToken");
    expect(JSON.stringify(result)).not.toContain("must-not-leak");
  });

  test("accepts one bounded provider-authored result summary", async () => {
    const base = example();
    const compiled = compileCapabilities("example", {
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries!.get!,
          run: async () => ok({ data: { id: "one", name: "Example" }, summary: "Loaded Example" }),
        },
      },
    });
    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context,
    });

    expect(result).toMatchObject({ ok: true, data: { summary: "Loaded Example" } });
  });

  test("accepts optional presentation on result references", async () => {
    const base = example();
    const compiled = compileCapabilities("example", {
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries!.get!,
          run: async () =>
            ok({
              data: { id: "one", name: "Example" },
              refs: [
                {
                  type: "example.item",
                  id: "one",
                  title: "Example",
                  preview: "Current inventory item",
                  icon: "ti ti-package",
                },
              ],
            }),
        },
      },
    });

    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context,
    });

    expect(result).toEqual({
      ok: true,
      data: {
        data: { id: "one", name: "Example" },
        refs: [
          {
            type: "example.item",
            id: "one",
            title: "Example",
            preview: "Current inventory item",
            icon: "ti ti-package",
          },
        ],
      },
    });
  });

  test("rejects empty or oversized result summaries", async () => {
    for (const summary of ["", "x".repeat(501)]) {
      const base = example();
      const compiled = compileCapabilities("example", {
        ...base,
        queries: {
          ...base.queries,
          get: {
            ...base.queries!.get!,
            run: async () => ok({ data: { id: "one", name: "Example" }, summary }),
          },
        },
      });
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: "get",
        input: { id: "one" },
        expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
        context,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "INVALID_APP_RESPONSE" } });
    }
  });

  test("rejects malformed provider failure results", async () => {
    const base = example();
    const compiled = compileCapabilities("example", {
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries!.get!,
          run: async () => ({ ok: false, error: {} }) as never,
        },
      },
    });
    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context,
    });
    expect(result).toEqual({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", message: "Capability returned an invalid error", status: 500 },
    });
  });

  test.each(["CODE_FILE_MEDIA_TYPE", "code_file_media_type"])(
    "normalizes a thrown text file media-type refusal %s to HTTP 415",
    async (code) => {
      const failure = {
        code,
        message: "Use text/plain, text/csv, text/markdown, application/xml or application/json, optionally with charset=utf-8.",
        status: 415,
      } satisfies ServiceError;
      const base = example();
      const compiled = compileCapabilities("example", {
        ...base,
        queries: {
          ...base.queries,
          get: {
            ...base.queries!.get!,
            run: async () => {
              throw failure;
            },
          },
        },
      });
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: "get",
        input: { id: "one" },
        expectedSchemaHash: compiled.queries.get("get")!.manifest.schemaHash,
        context,
      });
      expect(result).toEqual({ ok: false, error: failure });
      const serialized = serializeCapabilityProviderResult(result);
      expect(serialized.status).toBe(415);
      expect(JSON.parse(serialized.body)).toEqual({ code, message: failure.message });
    },
  );

  // Independent of Cloud's allowlist: a dependency upgrade must also update this fixture and Cloud's public type.
  const stdlibErrorStatuses = [
    400, 401, 403, 404, 405, 406, 408, 409, 410, 412, 413, 415, 416, 421, 422, 429, 500, 501, 502, 503, 504,
  ] as const satisfies readonly ServiceError["status"][];

  test("the capability error contract covers the entire stdlib status union", () => {
    expectTypeOf<Exclude<ServiceError["status"], CapabilityErrorStatus>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<MutationResult, { ok: false }>["status"]>().toEqualTypeOf<ServiceError["status"]>();
    expectTypeOf<Exclude<ServiceError["status"], (typeof stdlibErrorStatuses)[number]>>().toEqualTypeOf<never>();
  });

  test.each([...stdlibErrorStatuses, 499] as const)("preserves stdlib and cancellation provider error status %s", async (status) => {
    for (const thrown of [false, true]) {
      const failure = { code: "DOMAIN_REJECTION", message: "Application guidance", status };
      const base = example();
      const compiled = compileCapabilities("example", {
        ...base,
        queries: {
          ...base.queries,
          get: {
            ...base.queries!.get!,
            run: async () => {
              if (thrown) throw failure;
              return { ok: false, error: failure };
            },
          },
        },
      });
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: "get",
        input: { id: "one" },
        expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
        context,
      });
      expect(result).toEqual({ ok: false, error: failure });
    }
    expect(CAPABILITY_ERROR_STATUSES).toContain(status);
  });

  test.each([200, 418, 599])("rejects unsupported provider error status %s", async (status) => {
    for (const thrown of [false, true]) {
      const base = example();
      const compiled = compileCapabilities("example", {
        ...base,
        queries: {
          ...base.queries,
          get: {
            ...base.queries!.get!,
            // Deliberately invalid external provider output exercises runtime validation.
            run: async () => {
              const error = { code: "DOMAIN_REJECTION", message: "Application guidance", status };
              if (thrown) throw error;
              return { ok: false, error } as never;
            },
          },
        },
      });
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: "get",
        input: { id: "one" },
        expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
        context,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "INVALID_APP_RESPONSE", status: 500 } });
    }
  });

  test("serializes provider results once within the byte bound", () => {
    const oversized = serializeCapabilityProviderResult({
      ok: true,
      data: { data: { value: "x".repeat(CAPABILITY_MAX_RESULT_BYTES) } },
    });
    expect(oversized.status).toBe(500);
    expect(JSON.parse(oversized.body)).toMatchObject({ code: "RESPONSE_TOO_LARGE", details: { retrySafe: false } });
    expect(new TextEncoder().encode(oversized.body).byteLength).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);

    const action = serializeCapabilityProviderResult(
      { ok: true, data: { data: { value: "x".repeat(CAPABILITY_MAX_RESULT_BYTES) } } },
      { nonIdempotentAction: true },
    );
    expect(action.status).toBe(502);
    expect(JSON.parse(action.body)).toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN", details: { retrySafe: false } });

    const invalidAction = serializeCapabilityProviderResult(
      { ok: false, error: { code: "INVALID_APP_RESPONSE", message: "Invalid result", status: 500 } },
      { nonIdempotentAction: true },
    );
    expect(invalidAction.status).toBe(502);
    expect(JSON.parse(invalidAction.body)).toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN", details: { retrySafe: false } });
  });

  test("rejects undeclared refs returned by a handler", async () => {
    const base = example();
    const definitions = {
      ...base,
      queries: {
        ...base.queries,
        get: {
          ...base.queries!.get!,
          run: async (input: { id: string }) =>
            ok({
              data: { id: input.id, name: "Example" },
              refs: [{ type: "example.other", id: input.id }],
            }),
        },
      },
    };
    const compiled = compileCapabilities("example", definitions);
    const result = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_APP_RESPONSE", status: 500 },
    });
  });

  test("query, action, and review handlers receive the transported locale metadata", async () => {
    const compiled = compileCapabilities("example", example());
    const seen: string[] = [];
    compiled.queries.get("get")!.definition.run = async (input: any, executionContext: any) => {
      seen.push(executionContext.locale);
      return ok({ data: { id: input.id, name: "Example" } });
    };
    const action = compiled.actions.get("rename")!.definition as any;
    const actionRun = action.run;
    const actionReview = action.review;
    action.run = async (input: any, executionContext: any) => {
      seen.push(executionContext.locale);
      return actionRun(input, executionContext);
    };
    action.review = async (input: any, executionContext: any) => {
      seen.push(executionContext.locale);
      return actionReview(input, executionContext);
    };

    const localized = { ...context, locale: "de-CH" };
    await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "get",
      input: { id: "one" },
      expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
      context: localized,
    });
    await invokeCompiledCapability({
      compiled,
      kind: "action",
      localId: "rename",
      input: { id: "one", name: "Two" },
      expectedSchemaHash: compiled.manifest.actions[0]!.schemaHash,
      context: { ...localized, idempotencyKey: "a".repeat(24) },
    });
    await reviewCompiledCapability({
      compiled,
      localId: "rename",
      input: { id: "one", name: "Two" },
      expectedSchemaHash: compiled.manifest.actions[0]!.schemaHash,
      context: localized,
    });
    expect(seen).toEqual(["de-CH", "de-CH", "de-CH"]);
  });
});

test("semantic links cannot escape the Cloud origin through backslashes", () => {
  expect(CapabilitySemanticLinkSchema.safeParse({ rel: "open", href: "/app/demo" }).success).toBe(true);
  expect(CapabilitySemanticLinkSchema.safeParse({ rel: "open", href: "/\\\\evil.example/path" }).success).toBe(false);
});

test("search scope declarations survive localization and reject unsupported direct RPC scopes", async () => {
  let invoked = false;
  const query = {
    title: "Search notes",
    description: "Search notes within a notebook.",
    input: UniversalSearchInputSchema,
    data: UniversalSearchDataSchema,
    openWorld: false,
    universalSearch: { tags: [{ tag: "note", title: "Notes", description: "Find notes." }], scopeTypes: ["notebook"] },
    run: async () => {
      invoked = true;
      return ok({ data: [] });
    },
  };
  const definitions = defineCapabilities({
    protocolVersion: 2,
    types: { notebook: { title: "Notebook", description: "A notebook." } },
    queries: { search: query },
    presentation: {
      baseLocale: "en",
      translations: {
        de: {
          queries: {
            search: {
              title: "Notizen suchen",
              description: "Notizen in einem Notizbuch suchen.",
              searchTags: { note: { title: "Notizen", description: "Notizen finden." } },
            },
          },
        },
      },
    },
  });
  const compiled = compileCapabilities("notes", definitions);
  const localized = resolveCapabilityManifestPresentation(compiled.manifest, compiled.presentation, "de");
  expect(localized.queries[0]?.universalSearch?.scopeTypes).toEqual(["notebook"]);
  expect(localized.queries[0]?.universalSearch?.tags[0]?.title).toBe("Notizen");
  expect(parseCapabilityManifest(compiled.manifest, "notes").queries[0]?.universalSearch?.scopeTypes).toEqual(["notebook"]);
  expect(() => compileCapabilities("notes", { ...definitions, types: {} })).toThrow("unknown search scope type");
  const rejected = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: "search",
    input: { query: "", tags: [], limit: 5, scope: { type: "other.notebook", id: "AaBb12" } },
    expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
    context,
  });
  expect(rejected.ok).toBe(false);
  expect(invoked).toBe(false);
  const accepted = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: "search",
    input: { query: "", tags: [], limit: 5, scope: { type: "notes.notebook", id: "AaBb12" } },
    expectedSchemaHash: compiled.manifest.queries[0]!.schemaHash,
    context,
  });
  expect(accepted.ok).toBe(true);
  expect(invoked).toBe(true);
});

for (const kind of ["query", "action", "review"] as const) {
  test(`an aborted invocation never starts application ${kind} code`, async () => {
    const definitions = example();
    const run = mock(definitions.queries!.get!.run);
    const action = mock(definitions.actions!.rename!.run);
    const review = mock(definitions.actions!.rename!.review!);
    const compiled = compileCapabilities("example", {
      ...definitions,
      queries: { get: { ...definitions.queries!.get!, run } },
      actions: { rename: { ...definitions.actions!.rename!, run: action, review } },
    });
    const signal = AbortSignal.abort();
    const result =
      kind === "review"
        ? await reviewCompiledCapability({
            compiled,
            localId: "rename",
            input: { id: "one", name: "Two" },
            expectedSchemaHash: compiled.manifest.actions[0]!.schemaHash,
            context: { ...context, signal },
          })
        : await invokeCompiledCapability({
            compiled,
            kind,
            localId: kind === "query" ? "get" : "rename",
            input: kind === "query" ? { id: "one" } : { id: "one", name: "Two" },
            expectedSchemaHash: (kind === "query" ? compiled.manifest.queries[0] : compiled.manifest.actions[0])!.schemaHash,
            context: { ...context, signal, ...(kind === "action" ? { idempotencyKey: "cancelled-action" } : {}) },
          });
    expect(result).toMatchObject({ ok: false, error: { code: "REQUEST_CANCELLED", status: 499 } });
    expect(run).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
  });
}

test("capability execution caps credential actions even for direct and delegated callers", async () => {
  const compiled = compileCapabilities("example", example());
  for (const credentialKind of ["oauth", "invocation", "session", "api_key"] as const) {
    for (const scopes of [[], ["read"], ["write"], ["admin"]]) {
      const actor = {
        ...context.actor,
        delegation: { kind: "invocation" as const, callingAppId: "core", credentialKind: "oauth" as const, invocationId: "scope-test" },
      };
      const result = await invokeCompiledCapability({
        compiled,
        kind: "action",
        localId: "rename",
        input: { id: "one", name: "renamed" },
        expectedSchemaHash: compiled.actions.get("rename")!.manifest.schemaHash,
        context: {
          ...context,
          actor,
          idempotencyKey: "scope-test-action",
          authority: { actor, accessSubject: context.accessSubject, credentialKind, scopes },
        },
      });
      const allowed = credentialKind === "session" || scopes.includes("write") || scopes.includes("admin");
      expect(result.ok).toBe(allowed);
      if (!allowed)
        expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN", message: "Insufficient credential scope", status: 403 } });
    }
  }
});

describe("Code version call reviews", () => {
  const sentence = { action: "Change task", running: "Changing task", done: "Changed task", confirm: "Change", decline: "Cancel" };
  for (const scenario of [
    "silent",
    "call asks",
    "no scope",
    "review fails",
    "no review",
    "deletes",
    "sends",
    "unattended false",
    "routines false",
  ] as const) {
    test(`${scenario} is checked before an unattended effect and leaves chat execution unchanged`, async () => {
      const run = mock(async () => ok({ data: {} }));
      const policy: CapabilityActionPolicy =
        scenario === "deletes" || scenario === "sends"
          ? { ask: scenario }
          : { silent: "shared", ...(scenario === "routines false" ? { routines: false } : {}) };
      const reviewed: CapabilityActionCallReview = {
        locale: "en",
        sentence,
        slots: {},
        ...(scenario !== "no scope" ? { scope: "task:one" } : {}),
        ...(scenario === "call asks" ? { ask: "involves_people" } : {}),
      };
      const review = mock(async (_input: unknown, _context: unknown) =>
        scenario === "review fails" ? fail({ code: "FORBIDDEN", message: "No access", status: 403 as const }) : ok(reviewed),
      );
      const compiled = compileCapabilities("example", {
        protocolVersion: 2,
        actions: {
          change: {
            title: "Change task",
            description: "Change one task.",
            input: z.object({}).strict(),
            data: z.object({}).strict(),
            destructive: scenario === "deletes",
            openWorld: scenario === "sends",
            idempotency: "required",
            ...(scenario === "no review" ? {} : { policy, review }),
            ...(scenario === "unattended false" ? { unattended: false } : {}),
            run,
          },
        },
      });
      const args = {
        compiled,
        kind: "action" as const,
        localId: "change",
        input: {},
        expectedSchemaHash: compiled.manifest.actions[0]!.schemaHash,
      };
      const codeContext = {
        ...context,
        idempotencyKey: "one",
        actor: {
          ...context.actor,
          delegation: {
            kind: "invocation" as const,
            callingAppId: "core",
            credentialKind: "mandate" as const,
            invocationId: "invocation-one",
            workloadType: "code.version",
            workloadId: "version-one",
          },
        },
      };
      const result = await invokeCompiledCapability({ ...args, context: codeContext });
      const allowed = scenario === "silent" || scenario === "no scope";
      expect(result.ok).toBe(allowed);
      expect(run).toHaveBeenCalledTimes(allowed ? 1 : 0);
      if (scenario !== "no review") {
        if (["silent", "call asks", "no scope", "review fails"].includes(scenario)) {
          expect(review).toHaveBeenCalledTimes(1);
          expect(review.mock.calls[0]).toEqual([{}, expect.objectContaining({ idempotencyKey: undefined })]);
        }
      }
      // Interactive execution remains behind its existing Cloud approval flow.
      expect((await invokeCompiledCapability({ ...args, context: { ...context, idempotencyKey: "two" } })).ok).toBe(true);
      expect(run).toHaveBeenCalledTimes(allowed ? 2 : 1);
    });
  }
});

test("resource manager audiences use a paged app-only query without a person session", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  let page: unknown;
  const definitions = defineCapabilities({
    protocolVersion: 2,
    queries: example().queries,
    types: {
      item: {
        title: "Item",
        description: "One item.",
        reader: "get",
        access: {
          managers: (input, caller) => {
            expect(caller.actor).toEqual({ kind: "app", appId: "notice-sender" });
            expect(caller.accessSubject).toEqual({ type: "none" });
            page = input;
            return [id];
          },
        },
      },
    },
  });
  const compiled = compileCapabilities("example", definitions);
  const operation = compiled.queries.get("item.managers")!;
  expect(operation.manifest.appOnly).toBe(true);
  const result = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: "item.managers",
    expectedSchemaHash: operation.manifest.schemaHash,
    input: { id: "thing", userId: id, limit: 1 },
    context: {
      actor: { kind: "app", appId: "notice-sender" },
      accessSubject: { type: "none" },
      user: null,
      locale: "en",
      origin: "app",
      requestId: "managers",
      signal: new AbortController().signal,
    },
  });
  expect(result).toMatchObject({ ok: true, data: { data: { userIds: [id] } } });
  expect(page).toEqual({ id: "thing", userId: id, limit: 1 });
  const person = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: "item.managers",
    expectedSchemaHash: operation.manifest.schemaHash,
    input: { id: "thing" },
    context,
  });
  expect(person).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
});

test("result forms are translated, target-bound presentation for confirmed effects, including third-party Actions", () => {
  const { manifest } = compileCapabilities("example", example());
  const catalog = {
    baseLocale: "en",
    results: { rename: { text: "Updated {target}", targetType: "item", kind: "item", countText: "Items updated" } },
    translations: {
      de: {
        actions: { rename: { result: { text: "{target} geändert", targetType: "item", kind: "Eintrag", countText: "Einträge geändert" } } },
      },
    },
  };
  const compiled = compileCapabilityPresentation(manifest, catalog);
  const action = manifest.actions.find((action) => action.localId === "rename")!;
  expect(resolveCapabilityActionWording(action, compiled, "de-DE").result).toEqual(catalog.translations.de.actions.rename.result);
  expect(resolveCapabilityActionWording(action, compiled, "en").result).toEqual(catalog.results.rename);
  for (const text of ["{input.secret} changed", "{target} {target}", "Changed\n{target}"]) {
    const bad = { ...catalog, results: { rename: { ...catalog.results.rename, text } } };
    expect(() => compileCapabilityPresentation(manifest, bad)).toThrow();
    expect(compileCapabilityPresentation(manifest, bad, "reader")?.results).toBeUndefined();
  }
  expect(() => compileCapabilityPresentation(manifest, { ...catalog, results: { unknown: catalog.results.rename } })).toThrow();
  for (const countText of ["{target} changed", "", "Bad\nlabel"]) {
    expect(() =>
      compileCapabilityPresentation(manifest, { ...catalog, results: { rename: { ...catalog.results.rename, countText } } }),
    ).toThrow();
  }
  const badTranslation = {
    ...catalog,
    translations: { de: { actions: { rename: { result: { ...catalog.results.rename, targetType: "unknown" } } } } },
  };
  expect(() => compileCapabilityPresentation(manifest, badTranslation)).toThrow();
  expect(compileCapabilityPresentation(manifest, badTranslation, "reader")?.translations.de?.actions?.rename).toBeUndefined();
});
