import { describe, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import {
  type CapabilityPresentationCatalog,
  CapabilityQueryManifestSchema,
  type CapabilityWidgetDefinition,
  type CapabilityWidgetManifest,
  defineCapabilities,
} from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import {
  compileCapabilities,
  compileCapabilityPresentation,
  isPersonVisibleCapabilityQuery,
  parseCapabilityManifest,
  resolveCapabilityManifestPresentation,
} from "./capabilities";

const input = () =>
  z
    .object({
      period: z.enum(["week", "day"]).default("day").describe("Period."),
      active: z.boolean().default(false).describe("Active only."),
      title: z.string().max(200).default("Overview").describe("Title."),
      space: z.string().optional().describe("Space ID."),
    })
    .strict();
const widget = (): CapabilityWidgetDefinition => ({
  sizes: ["large", "small", "medium"],
  suggest: true,
  settings: {
    space: { label: "Space" },
    title: { label: "Title", placeholder: "Type a title" },
    active: { label: "Active only" },
    period: { label: "Period", options: { day: "Today", week: "This week" } },
  },
});
const query = (extra: Record<string, unknown> = {}) => ({
  title: "Overview",
  description: "Read a current overview.",
  input: input(),
  inputRefs: { space: "space" },
  data: z.object({}).strict(),
  openWorld: false,
  widget: widget(),
  run: async () => ok({ data: {} }),
  ...extra,
});
const definitions = (extra: Record<string, unknown> = {}, presentation?: CapabilityPresentationCatalog) =>
  defineCapabilities({
    protocolVersion: 2,
    types: { space: { title: "Space", description: "One space." } },
    queries: { overview: query(extra) },
    ...(presentation ? { presentation } : {}),
  });
const compile = (extra: Record<string, unknown> = {}, presentation?: CapabilityPresentationCatalog) =>
  compileCapabilities("example", definitions(extra, presentation));

describe("widget Query declaration", () => {
  test("rejects reserved setting names before the dashboard can discard them", () => {
    expect(() =>
      compile({
        input: z.object({ constructor: z.boolean().optional().describe("Reserved.") }).strict(),
        inputRefs: undefined,
        widget: { sizes: ["small"], settings: { constructor: { label: "Reserved" } } },
      }),
    ).toThrow("must not be an Object.prototype member");
  });
  test("compiles four setting shapes, defaults and enum options in input order; registry and catalog retain them", () => {
    const { manifest } = compile();
    const expected: CapabilityWidgetManifest = {
      sizes: ["large", "small", "medium"],
      defaultSize: "large",
      suggest: true,
      settings: [
        {
          name: "period",
          kind: "choice",
          label: "Period",
          options: [
            { value: "week", label: "This week" },
            { value: "day", label: "Today" },
          ],
          default: "day",
        },
        { name: "active", kind: "toggle", label: "Active only", default: false },
        { name: "title", kind: "text", label: "Title", maxLength: 200, placeholder: "Type a title", default: "Overview" },
        { name: "space", kind: "resource", label: "Space", type: "example.space" },
      ],
    };
    expect(manifest.queries[0]?.widget).toEqual(expected);
    const registry: CapabilityRegistryEntry = {
      appId: "example",
      appName: "Example",
      appIcon: "ti ti-box",
      appDescription: "Example app.",
      endpoint: "http://example",
      manifest,
    };
    expect(parseCapabilityManifest(registry.manifest, "example").queries.filter(isPersonVisibleCapabilityQuery)[0]?.widget).toEqual(
      expected,
    );
    expect(compile({ widget: { ...widget(), defaultSize: "small" } }).manifest.queries[0]?.widget?.defaultSize).toBe("small");
    expect(
      compile({ input: z.object({}).strict(), inputRefs: undefined, widget: { sizes: ["medium", "small"] } }).manifest.queries[0]?.widget,
    ).toEqual({ sizes: ["medium", "small"], defaultSize: "medium", suggest: false, settings: [] });
  });

  test("optional settings need no defaults, while resource defaults remain qualified metadata", () => {
    const result = compile({
      input: z
        .object({
          period: z.enum(["week", "day"]).optional().describe("Period."),
          active: z.boolean().optional().describe("Active only."),
          title: z.string().max(20).optional().describe("Title."),
          space: z.string().default("space-1").describe("Space."),
        })
        .strict(),
    }).manifest.queries[0]?.widget;
    expect(result?.settings.slice(0, 3).every((setting) => !("default" in setting))).toBe(true);
    expect(result?.settings[3]).toEqual({ name: "space", kind: "resource", label: "Space", type: "example.space", default: "space-1" });
  });

  test("shared primitive schemas retain their setting shapes through local schema references", () => {
    const title = z.string().max(30).meta({ id: "WidgetTitle" });
    const resource = z.string().meta({ id: "WidgetSpace" });
    const result = compile({
      input: z.object({ title: title.optional().describe("Title."), space: resource.optional().describe("Space.") }).strict(),
      widget: { sizes: ["small"], settings: { title: { label: "Title" }, space: { label: "Space" } } },
    }).manifest.queries[0]?.widget;
    expect(result?.settings).toEqual([
      { name: "title", kind: "text", label: "Title", maxLength: 30 },
      { name: "space", kind: "resource", label: "Space", type: "example.space" },
    ]);
  });

  const invalid: Array<[string, Record<string, unknown>, string]> = [
    ["target", { target: "space" }, "cannot declare a target"],
    ["appOnly", { appOnly: true }, "appOnly is reserved"],
    ["missing label", { widget: { ...widget(), settings: { ...widget().settings, active: undefined } } }, "widget"],
    [
      "extra label",
      { widget: { ...widget(), settings: { ...widget().settings, extra: { label: "Extra" } } } },
      'unknown input field "extra"',
    ],
    [
      "required",
      { input: input().extend({ active: z.boolean().describe("Active.") }) },
      'setting "active" must be optional or have a default',
    ],
    ["number", { input: input().extend({ active: z.number().optional().describe("Number.") }) }, 'setting "active" must be a choice'],
    [
      "array",
      { input: input().extend({ active: z.array(z.boolean()).optional().describe("Array.") }) },
      'setting "active" must be a choice',
    ],
    ["object", { input: input().extend({ active: z.object({}).optional().describe("Object.") }) }, 'setting "active" must be a choice'],
    [
      "union",
      { input: input().extend({ active: z.union([z.boolean(), z.string()]).optional().describe("Union.") }) },
      'setting "active" must be a choice',
    ],
    [
      "unbounded text",
      { input: input().extend({ title: z.string().optional().describe("Title.") }) },
      'setting "title" text requires maxLength <= 200',
    ],
    [
      "overlong text",
      { input: input().extend({ title: z.string().max(201).optional().describe("Title.") }) },
      'setting "title" text requires maxLength <= 200',
    ],
    [
      "missing enum option",
      { widget: { ...widget(), settings: { ...widget().settings, period: { label: "Period", options: { day: "Today" } } } } },
      'setting "period" options must label every enum value and nothing else',
    ],
    [
      "extra enum option",
      {
        widget: {
          ...widget(),
          settings: { ...widget().settings, period: { label: "Period", options: { day: "Today", week: "Week", month: "Month" } } },
        },
      },
      'setting "period" options must label every enum value and nothing else',
    ],
    [
      "resource without inputRefs",
      { inputRefs: undefined },
      'setting "space" text requires maxLength <= 200; resource strings must be named in inputRefs',
    ],
    ["empty sizes", { widget: { ...widget(), sizes: [] } }, "sizes"],
    ["unknown sizes", { widget: { ...widget(), sizes: ["huge"] } }, "sizes"],
    ["duplicate sizes", { widget: { ...widget(), sizes: ["small", "small"] } }, "Widget sizes must be unique"],
    ["unoffered defaultSize", { widget: { ...widget(), sizes: ["small"], defaultSize: "large" } }, "defaultSize must be one of sizes"],
    [
      "too many fields",
      {
        input: input().extend({ fifth: z.boolean().optional().describe("Fifth.") }),
        widget: { ...widget(), settings: { ...widget().settings, fifth: { label: "Fifth" } } },
      },
      "at most 4 settings",
    ],
  ];
  test.each(invalid)("rejects %s with the Query's name", (_name, extra, message) => {
    expect(() => compile(extra)).toThrow("Query overview");
    expect(() => compile(extra)).toThrow(message);
  });

  test("a missing setting, an empty label, and a non-object input are rejected", () => {
    const { active: _active, ...settings } = widget().settings!;
    expect(() => compile({ widget: { ...widget(), settings } })).toThrow('Query overview widget setting "active" needs a label');
    expect(() => compile({ widget: { ...widget(), settings: { ...widget().settings, active: { label: " " } } } })).toThrow(
      "Query overview widget",
    );
    expect(() => compile({ input: input().optional() })).toThrow("Query overview widget input must be a Zod object schema");
  });

  test("Actions cannot declare widgets and manifests strictly reject unsupported widget fields", () => {
    const action = { ...query(), inputRefs: undefined, destructive: false, idempotency: "none" as const };
    const { inputRefs: _refs, ...withoutRefs } = action;
    expect(() => compileCapabilities("example", defineCapabilities({ protocolVersion: 2, actions: { overview: withoutRefs } }))).toThrow(
      'Action overview contains unsupported field "widget"',
    );
    const manifest = compile().manifest.queries[0]!;
    expect(CapabilityQueryManifestSchema.safeParse({ ...manifest, widget: { ...manifest.widget, unknown: true } }).success).toBe(false);
    expect(
      CapabilityQueryManifestSchema.safeParse({
        ...manifest,
        widget: { ...manifest.widget, settings: [{ name: "active", kind: "toggle", label: "Active", options: [] }] },
      }).success,
    ).toBe(false);
  });
});

const presentation: CapabilityPresentationCatalog = {
  baseLocale: "en",
  translations: {
    de: {
      queries: {
        overview: {
          title: "Overview translated",
          widget: {
            settings: {
              period: { label: "Period translated", options: { week: "Week translated", day: "Day translated" } },
              active: { label: "Active translated" },
              title: { label: "Title translated", placeholder: "Hint translated" },
              space: { label: "Space translated" },
            },
          },
        },
      },
    },
    "de-CH": { queries: { overview: { widget: { settings: { period: { options: { day: "Regional day" } } } } } } },
  },
};

describe("widget presentation", () => {
  test("compiles and resolves labels, choices and placeholders with regional overlays, preserving stable metadata", () => {
    const { manifest, presentation: compiled } = compile({}, presentation);
    const localized = resolveCapabilityManifestPresentation(manifest, compiled, "de-CH");
    expect(localized.queries[0]?.widget?.settings).toEqual([
      {
        name: "period",
        kind: "choice",
        label: "Period translated",
        options: [
          { value: "week", label: "Week translated" },
          { value: "day", label: "Regional day" },
        ],
        default: "day",
      },
      { name: "active", kind: "toggle", label: "Active translated", default: false },
      { name: "title", kind: "text", label: "Title translated", placeholder: "Hint translated", maxLength: 200, default: "Overview" },
      { name: "space", kind: "resource", label: "Space translated", type: "example.space" },
    ]);
    expect(localized.queries[0]?.schemaHash).toBe(manifest.queries[0]?.schemaHash);
    expect(manifest.queries[0]?.widget?.settings[0]?.label).toBe("Period");
  });

  test.each([
    [{ settings: { missing: { label: "Unknown" } } }, 'unknown setting "missing"'],
    [{ settings: { period: { options: { missing: "Unknown" } } } }, 'unknown option "missing"'],
  ])("strict producers reject unknown copy and readers skip the unusable operation translation: %j", (widget, message) => {
    const { manifest } = compile();
    const value = { baseLocale: "en", translations: { de: { queries: { overview: { title: "Translated", widget } } } } };
    expect(() => compileCapabilityPresentation(manifest, value)).toThrow(message);
    expect(compileCapabilityPresentation(manifest, value, "reader")?.translations.de?.queries?.overview).toBeUndefined();
  });

  test("readers skip widget copy on ordinary Queries and ignore newer presentation fields", () => {
    const { manifest } = compile();
    const value = {
      baseLocale: "en",
      translations: {
        de: {
          queries: {
            overview: { title: "Translated", widget: { future: true, settings: { active: { label: "Active translated", future: true } } } },
          },
        },
      },
    };
    expect(() => compileCapabilityPresentation(manifest, value)).toThrow("Query overview.widget");
    expect(compileCapabilityPresentation(manifest, value, "reader")?.translations.de?.queries?.overview?.widget).toEqual({
      settings: { active: { label: "Active translated" } },
    });
    const ordinary = compile({ widget: undefined, inputRefs: undefined }).manifest;
    expect(() => compileCapabilityPresentation(ordinary, value)).toThrow("requires a widget Query");
    expect(compileCapabilityPresentation(ordinary, value, "reader")?.translations.de?.queries?.overview).toEqual({ title: "Translated" });
  });
});
