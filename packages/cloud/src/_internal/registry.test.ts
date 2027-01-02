import { describe, expect, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { futureLibrary } from "../../test/future-capability-manifest";
import { CAPABILITY_PROTOCOL_VERSION, defineCapabilities } from "../contracts/capabilities";
import type { AppRegistryEntry } from "../contracts/registry";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { capabilityHash, compileCapabilities, resolveCapabilityManifestPresentation } from "./capabilities";
import { type AppRegistrySnapshot, dashboardWidgetsOf, requireUsableAppRegistry, resolveLiveCapabilityRegistryEntry } from "./registry";

const compiled = compileCapabilities(
  "demo",
  defineCapabilities({
    protocolVersion: 3,
    queries: {
      ping: {
        title: "Ping",
        description: "Returns one bounded value.",
        input: z.object({ value: z.string().describe("Value to return.") }).strict(),
        data: z.string(),
        openWorld: false,
        run: async ({ value }) => ok({ data: value }),
      },
    },
  }),
);

const liveApp = {
  id: "demo",
  name: "Demo",
  icon: "box",
  description: "Demo app",
  appearance: { accent: "#0f766e" as const },
  baseUrl: "http://demo:3000/custom/path",
  routes: ["/app/demo"],
  invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
  capabilities: { protocolVersion: 3, manifestHash: compiled.manifest.manifestHash },
};

describe("requireUsableAppRegistry", () => {
  test("keeps valid entries when another record is malformed", () => {
    const app = {
      id: "core",
      name: "Core",
      icon: "cloud",
      description: "Core",
      baseUrl: "http://core:3000",
      routes: ["/"],
      createdAt: 1,
      updatedAt: 2,
      expiresAt: 3,
      version: "1",
    };
    const snapshot = { apps: [app], issues: [{ key: "apps/broken", version: "2", reason: "invalid" }] } satisfies AppRegistrySnapshot;
    expect(requireUsableAppRegistry(snapshot)).toEqual([app]);
  });

  test("does not replace the last good consumer state with an all-invalid snapshot", () => {
    const snapshot = {
      apps: [],
      issues: [{ key: "apps/core", version: "2", reason: "entry must be an object" }],
    } satisfies AppRegistrySnapshot;
    expect(() => requireUsableAppRegistry(snapshot)).toThrow("no valid entries");
  });
});

describe("resolveLiveCapabilityRegistryEntry", () => {
  test("both protocol numbers count", () => {
    const record = { appId: "demo", manifest: compiled.manifest };
    const read = (app: AppRegistryEntry) => resolveLiveCapabilityRegistryEntry("capabilities/demo", record, app);
    expect(read(liveApp)).not.toBeNull();
    expect(read({ ...liveApp, invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION - 1 })).toBeNull();
    const { invocationVersion: _none, ...without } = liveApp;
    expect(read(without)).toBeNull();
    const protocolVersion = CAPABILITY_PROTOCOL_VERSION - 1;
    expect(read({ ...liveApp, capabilities: { ...liveApp.capabilities, protocolVersion } as AppRegistryEntry["capabilities"] })).toBeNull();
  });

  test("derives metadata and the fixed endpoint from the matching live app", () => {
    expect(resolveLiveCapabilityRegistryEntry("capabilities/demo", { appId: "demo", manifest: compiled.manifest }, liveApp)).toMatchObject({
      appId: "demo",
      appName: "Demo",
      appIcon: "box",
      appAccent: "#0f766e",
      endpoint: "http://demo:3000/api/_internal/capabilities/v1",
    });
  });

  test("drops an invalid app accent from capability presentation metadata", () => {
    const invalidAppearance = { ...liveApp, appearance: { accent: "not-a-color" as `#${string}` } };
    expect(
      resolveLiveCapabilityRegistryEntry("capabilities/demo", { appId: "demo", manifest: compiled.manifest }, invalidAppearance),
    ).toMatchObject({
      appAccent: undefined,
    });
  });

  test("rejects mismatches and stale summaries", () => {
    const record = { appId: "demo", manifest: compiled.manifest };
    expect(resolveLiveCapabilityRegistryEntry("capabilities/other", record, liveApp)).toBeNull();
    expect(resolveLiveCapabilityRegistryEntry("capabilities/demo", record, { ...liveApp, id: "other" })).toBeNull();
    expect(
      resolveLiveCapabilityRegistryEntry("capabilities/demo", record, {
        ...liveApp,
        capabilities: { ...liveApp.capabilities, manifestHash: "0".repeat(64) },
      }),
    ).toBeNull();
  });

  test("ignores record fields from a newer release and never dispatches to a registry-selected endpoint", () => {
    const record = { appId: "demo", manifest: compiled.manifest, endpoint: "https://attacker.invalid/steal", providers: { files: "ping" } };
    const entry = resolveLiveCapabilityRegistryEntry("capabilities/demo", record, liveApp);
    expect(entry?.endpoint).toBe("http://demo:3000/api/_internal/capabilities/v1");
    expect(entry).not.toHaveProperty("providers");
  });

  test("reads a manifest registered by a newer release without losing the app's other capabilities", () => {
    const { manifest, presentation } = futureLibrary();
    const libraryApp = {
      ...liveApp,
      id: "library",
      // The newer app announces the hash of what it sent.
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash },
    };
    const entry = resolveLiveCapabilityRegistryEntry("capabilities/library", { appId: "library", manifest, presentation }, libraryApp);
    expect(entry).not.toBeNull();
    expect(entry!.manifest.manifestHash).toBe(manifest.manifestHash);
    expect(entry!.manifest).not.toHaveProperty("fileProvider");
    expect(entry!.manifest).not.toHaveProperty("calendarSource");
    expect(entry!.manifest).not.toHaveProperty("futureSignals");
    expect(entry!.manifest.queries.map((query) => query.localId)).toEqual(["book.read"]);
    expect(entry!.manifest.actions.map((action) => action.localId)).toEqual(["book.rename"]);
    expect(entry!.manifest.commands.map((command) => command.localId)).toEqual(["book.open"]);
    // Translations of left-out entries and of newer fields are skipped; the rest still applies.
    expect(entry!.presentation?.translations.de).toEqual({
      types: { book: { title: "Buch" } },
      queries: { "book.read": { title: "Buch lesen" } },
      actions: {},
      commands: { "book.open": { title: "Buch öffnen" } },
    });
    const german = resolveCapabilityManifestPresentation(entry!.manifest, entry!.presentation, "de");
    expect(german.queries[0]?.title).toBe("Buch lesen");
  });

  test("checks a newer manifest's hash against what the app sent, including ignored fields", () => {
    const { manifest } = futureLibrary();
    const libraryApp = { ...liveApp, id: "library", capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash } };
    const tampered = { ...manifest, fileProvider: { list: "book.read", read: "book.read" } };
    expect(resolveLiveCapabilityRegistryEntry("capabilities/library", { appId: "library", manifest: tampered }, libraryApp)).toBeNull();

    // Rehashing only what this release understood would never match the app's own summary.
    const understood = resolveLiveCapabilityRegistryEntry("capabilities/library", { appId: "library", manifest }, libraryApp)!.manifest;
    const { manifestHash: _sent, ...understoodBase } = understood;
    expect(capabilityHash(understoodBase)).not.toBe(manifest.manifestHash);
  });

  test("keeps an app whose newer manifest has an operation this release cannot use", () => {
    const { manifest } = futureLibrary();
    const { manifestHash: _sent, ...base } = manifest;
    // A newer schema keyword this release's JSON Schema reader does not support.
    const queries = base.queries.map((query) => {
      if (query.localId !== "book.read") return query;
      const inputSchema = { ...query.inputSchema, properties: { id: { type: "string", description: "Stable id.", not: { const: "x" } } } };
      return { ...query, inputSchema, schemaHash: capabilityHash({ inputSchema, dataSchema: query.dataSchema }) };
    });
    const sent = { ...base, queries, manifestHash: capabilityHash({ ...base, queries }) };
    const libraryApp = { ...liveApp, id: "library", capabilities: { protocolVersion: 3, manifestHash: sent.manifestHash } };
    const entry = resolveLiveCapabilityRegistryEntry("capabilities/library", { appId: "library", manifest: sent }, libraryApp);
    expect(entry?.manifest.manifestHash).toBe(sent.manifestHash);
    expect(entry?.manifest.queries.map((query) => query.localId)).toEqual([]);
    expect(entry?.manifest.actions.map((action) => action.localId)).toEqual(["book.rename"]);
    expect(entry?.manifest.types.find((type) => type.localId === "book")).not.toHaveProperty("reader");
  });

  test("names left-out entries once per registered manifest", () => {
    // An app id of its own, so no other test has logged this manifest already.
    const { manifestHash: _library, ...base } = { ...futureLibrary().manifest, appId: "archive" };
    const manifest = { ...base, manifestHash: capabilityHash(base) };
    const archiveApp = { ...liveApp, id: "archive", capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash } };
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let read = 0; read < 3; read += 1) {
        expect(resolveLiveCapabilityRegistryEntry("capabilities/archive", { appId: "archive", manifest }, archiveApp)).not.toBeNull();
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
        level: "warn",
        source: "capability-registry",
        appId: "archive",
        manifestHash: manifest.manifestHash,
        leftOutCount: 6,
        // The file provider names a function this release does not know, so the app no longer offers files.
        leftOut: ["types/shelf", "queries/author.read", "queries/book.search", "actions/book.archive", "calendarSource", "fileProvider"],
      });

      // An app whose manifest this release reads completely logs nothing.
      resolveLiveCapabilityRegistryEntry("capabilities/demo", { appId: "demo", manifest: compiled.manifest }, liveApp);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("dashboardWidgetsOf", () => {
  test("projects localized widget Queries beside legacy widgets and ignores apps outside the snapshot", () => {
    const widgetCapabilities = compileCapabilities(
      "demo",
      defineCapabilities({
        protocolVersion: 3,
        queries: {
          weather: {
            title: "Weather",
            description: "Current weather.",
            input: z.object({ place: z.enum(["berlin", "hamburg"]).default("berlin").describe("Place to show.") }).strict(),
            data: z.object({}),
            openWorld: false,
            widget: {
              sizes: ["medium", "large"],
              settings: { place: { label: "Place", options: { berlin: "Berlin", hamburg: "Hamburg" } } },
            },
            run: async () => ok({ data: {} }),
          },
        },
      }),
    );
    const entry = resolveLiveCapabilityRegistryEntry(
      "capabilities/demo",
      {
        appId: "demo",
        manifest: widgetCapabilities.manifest,
        presentation: {
          baseLocale: "en",
          translations: {
            de: {
              queries: {
                weather: {
                  title: "Wetter",
                  description: "Aktuelles Wetter.",
                  widget: { settings: { place: { label: "Ort", options: { berlin: "Berlin DE", hamburg: "Hamburg DE" } } } },
                },
              },
            },
          },
        },
      },
      { ...liveApp, capabilities: { protocolVersion: 3, manifestHash: widgetCapabilities.manifest.manifestHash } },
    );
    expect(entry).not.toBeNull();
    expect(dashboardWidgetsOf([liveApp], "de", [entry!])).toMatchObject([
      {
        appId: "demo",
        widgetId: "weather",
        capability: true,
        title: "Wetter",
        description: "Aktuelles Wetter.",
        sizes: ["medium", "large"],
        defaultSize: "large",
        suggest: false,
        settings: {
          place: {
            kind: "choice",
            label: "Ort",
            options: [
              { value: "berlin", label: "Berlin DE" },
              { value: "hamburg", label: "Hamburg DE" },
            ],
            default: "berlin",
          },
        },
      },
    ]);
    expect(dashboardWidgetsOf([], "de", [entry!])).toEqual([]);
    expect(
      dashboardWidgetsOf(
        [
          {
            ...liveApp,
            widgets: [
              { id: "weather", path: "/app/demo/widget" },
              { id: "older", path: "/app/demo/older" },
            ],
          },
        ],
        "en",
        [entry!],
      ).map((widget) => [widget.widgetId, widget.capability]),
    ).toEqual([
      ["weather", true],
      ["older", undefined],
    ]);
  });
  const app = {
    ...liveApp,
    presentation: {
      baseLocale: "en",
      translations: { de: { name: "Lager", widgets: { stock: { title: "Bestand" } } } },
    },
    widgets: [
      {
        id: "stock",
        path: "/api/demo/widget/stock",
        title: "Stock",
        description: "Low stock across warehouses.",
        sizes: ["large", "small"] as const,
        defaultSize: "small" as const,
        suggest: true,
        requiresRoles: ["admin" as const],
      },
      // An app from before sizes existed declares only id and path.
      { id: "legacy", path: "widget/legacy", presentation: { defaultZone: "focus" as const } },
    ],
  };

  test("resolves every optional field so readers see one shape, translated for the reader", () => {
    expect(dashboardWidgetsOf([app], "de-CH")).toEqual([
      {
        appId: "demo",
        appName: "Lager",
        appIcon: "box",
        widgetId: "stock",
        url: "http://demo:3000/custom/path/api/demo/widget/stock",
        title: "Bestand",
        description: "Low stock across warehouses.",
        sizes: ["small", "large"],
        defaultSize: "small",
        suggest: true,
        requiresRoles: ["admin"],
      },
      {
        appId: "demo",
        appName: "Lager",
        appIcon: "box",
        widgetId: "legacy",
        url: "http://demo:3000/custom/path/widget/legacy",
        title: "Lager",
        description: "Demo app",
        sizes: ["large"],
        defaultSize: "large",
        suggest: false,
        requiresRoles: [],
        // Still carried, so the dashboard can convert boards saved before sizes existed.
        presentation: { defaultZone: "focus" },
      },
    ]);
    expect(dashboardWidgetsOf([app]).map((widget) => [widget.title, widget.appName])).toEqual([
      ["Stock", "Demo"],
      ["Demo", "Demo"],
    ]);
  });

  test("drops what a registry record from another release declares wrongly instead of the widget", () => {
    const broken = {
      ...liveApp,
      widgets: [
        {
          id: "odd",
          path: "/odd",
          title: " ",
          sizes: ["huge"],
          defaultSize: "huge",
          suggest: "yes",
          requiresRoles: ["root"],
          presentation: { defaultZone: "middle", defaultSpan: "wide" },
        },
      ],
    } as unknown as typeof liveApp;
    expect(dashboardWidgetsOf([broken])[0]).toMatchObject({
      title: "Demo",
      sizes: ["large"],
      defaultSize: "large",
      suggest: false,
      requiresRoles: [],
      presentation: { defaultSpan: "wide" },
    });
    expect(dashboardWidgetsOf([broken])[0]!.presentation?.defaultZone).toBeUndefined();
  });
});

test("registry settings resolve labels and options, falling back or dropping invalid declarations", () => {
  const app: AppRegistryEntry = {
    ...liveApp,
    widgets: [
      {
        id: "stock",
        path: "/stock",
        settings: {
          mode: {
            kind: "choice",
            label: "Mode",
            options: [
              { label: "All", value: "all" },
              { label: "Low", value: "low" },
            ],
            default: "all",
          },
          text: { kind: "text", label: "Text", placeholder: "Search" },
        },
      },
    ],
    presentation: {
      baseLocale: "en",
      translations: {
        de: {
          widgets: {
            stock: {
              settings: {
                mode: { label: "Modus", options: { all: "Alle", low: "Wenig" } },
                text: { label: "Text DE", placeholder: "Suchen" },
              },
            },
          },
        },
        "de-CH": { widgets: { stock: { settings: { mode: { options: { low: "Knapp" } } } } } },
        fr: { widgets: { stock: { settings: { mode: { label: " " } } } } },
      },
    },
  };
  expect(dashboardWidgetsOf([app], "de-CH")[0]?.settings).toEqual({
    mode: {
      kind: "choice",
      label: "Modus",
      options: [
        { label: "Alle", value: "all" },
        { label: "Knapp", value: "low" },
      ],
      default: "all",
    },
    text: { kind: "text", label: "Text DE", placeholder: "Suchen" },
  });
  expect(dashboardWidgetsOf([app], "fr")[0]?.settings).toEqual(app.widgets?.[0]?.settings);
  const repaired: AppRegistryEntry = {
    ...app,
    widgets: [
      {
        id: "stock",
        path: "/stock",
        settings: {
          mode: { kind: "choice", label: "", options: [{ label: "All", value: "all" }] },
        },
      },
    ],
  };
  expect(dashboardWidgetsOf([repaired], "de")[0]?.settings?.mode?.label).toBe("Modus");
  for (const settings of [
    null,
    { field: null },
    { field: { kind: "unknown", label: "Field" } },
    { field: { kind: "resource", label: "Space" } },
    { toString: { kind: "text", label: "Text" } },
  ]) {
    const broken = {
      ...app,
      widgets: [Object.defineProperty({ id: "stock", path: "/stock" }, "settings", { value: settings, enumerable: true })],
    };
    expect(dashboardWidgetsOf([broken])[0]).not.toHaveProperty("settings");
    expect(dashboardWidgetsOf([broken], "de-CH")[0]).not.toHaveProperty("settings");
  }
});
