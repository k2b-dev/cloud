import { describe, expect, mock, spyOn, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { generateKeyPair } from "jose";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { person } from "../_internal/define-app.test-fixture";
import type { DashboardWidget } from "../_internal/registry";
import { appAccess } from "../contracts/app-access";
import { CAPABILITY_QUALIFIED_ID_MAX_LENGTH, CLOUD_RESOURCE_ID_MAX_LENGTH } from "../contracts/capabilities";
import type { AppRegistryEntry } from "../contracts/registry";
import {
  WIDGET_ID_MAX_LENGTH,
  WIDGET_KEY_MAX_LENGTH,
  WIDGET_REQUEST_MAX_BYTES,
  WIDGET_REQUEST_MAX_ENTRIES,
  WIDGET_REQUEST_MAX_ID_LENGTH,
  WIDGET_SETTING_NAME_MAX_LENGTH,
  WIDGET_SETTINGS_MAX_FIELDS,
  WidgetResponseSchema,
  type WidgetStreamLine,
  widgetKey,
} from "../contracts/widgets";
import { sql } from "../runtime/clients";
import type { AuthContext } from "../server";
import { AppAccessDeniedError } from "../server/middleware/app-access";
import { WIDGET_SETTINGS_PARAM, WIDGET_SETTINGS_PARAM_MAX_LENGTH } from "../server/widget-request";
import * as appAccessService from "../services/app-access";
import { type signInvocationToken, signInvocationToken as signRealInvocation } from "../services/identity/invocation-token";
import { prepareFanoutIssuance } from "../services/identity/issue-invocation";
import type { withActiveIdentitySigner } from "../services/identity/key-ring";
import { createWidgetRoutes as buildWidgetRoutes, WIDGET_CONCURRENCY, WIDGET_TIMEOUT_MS } from "./widgets";

useUnitClients();

const user = person;
const authenticate: MiddlewareHandler<AuthContext> = async (c, next) => {
  c.set("actor", { kind: "user", user });
  c.set("accessSubject", { type: "user", userId: user.id });
  c.set("user", user);
  c.set("credentialKind", "session");
  c.set("credentialScopes", []);
  await next();
};

const authenticateWorkload =
  (scope: "identity:invoke" | "identity:oauth-issue"): MiddlewareHandler<AuthContext> =>
  async (c, next) => {
    const serviceAccountId = "22222222-2222-4222-8222-222222222222";
    c.set("actor", {
      kind: "service_account",
      serviceAccount: {
        id: serviceAccountId,
        name: "App workload",
        owner: { kind: "resource", ref: { type: "cloud.app", id: "assistant" } },
        access: "own",
        managedBy: { appId: "assistant", for: null },
        status: "active",
        appId: "assistant",
        resourceType: "cloud.app",
        resourceId: "assistant",
        createdBy: null,
        createdAt: "2026-09-02T00:00:00.000Z",
      },
      delegatedUser: null,
      scopes: [scope],
    });
    c.set("accessSubject", { type: "service_account", serviceAccountId });
    c.set("credentialKind", "api_key");
    c.set("credentialScopes", [scope]);
    await next();
  };

const widget: DashboardWidget = {
  appId: "weather",
  appName: "Weather",
  appIcon: "ti ti-cloud",
  widgetId: "current",
  url: "http://app-weather:3000/api/weather/widget/current",
  title: "Weather",
  description: "Current weather",
  sizes: ["small", "medium"],
  defaultSize: "small",
  suggest: true,
  requiresRoles: [],
};

let signerKey: CryptoKey | undefined;
const withActiveSigner: typeof withActiveIdentitySigner = async (_purpose, callback) => {
  signerKey ??= (await generateKeyPair("RS256")).privateKey;
  return callback(
    { kid: "33333333-3333-4333-8333-333333333333", key: signerKey, issuer: "https://cloud.test", signUntil: new Date(Date.now() + 60_000) },
    sql,
  );
};

const createWidgetRoutes = (dependencies: Parameters<typeof buildWidgetRoutes>[0] = {}) => {
  let entries: DashboardWidget[] = [];
  return buildWidgetRoutes({
    withActiveSigner,
    signInvocation: async () => ({ token: "target-token" }) as Awaited<ReturnType<typeof signInvocationToken>>,
    prepareFanout: (params, options) =>
      prepareFanoutIssuance(params, {
        ...options,
        resolve: async () => ({
          actor: { kind: "user", user },
          accessSubject: { type: "user", userId: user.id },
          credentialKind: "session",
          scopes: [],
        }),
      }),
    ...dependencies,
    listWidgets: async () => {
      entries = (await dependencies.listWidgets?.()) ?? [];
      return entries;
    },
    listApps:
      dependencies.listApps ??
      (async () =>
        entries.map(
          (entry): AppRegistryEntry => ({
            id: entry.appId,
            name: entry.appName,
            description: entry.description,
            icon: entry.appIcon,
            routes: [],
            baseUrl: "http://test.invalid",
          }),
        )),
  });
};

describe("Core widget proxy", () => {
  test("requires an OAuth read scope before registry lookup or invocation issuance", async () => {
    for (const scopes of [[], ["openid", "profile"], ["write"], ["read"], ["admin"]]) {
      let registryCalls = 0;
      let signingCalls = 0;
      let providerCalls = 0;
      const routes = createWidgetRoutes({
        authenticate: async (c, next) => {
          c.set("actor", { kind: "user", user });
          c.set("accessSubject", { type: "user", userId: user.id });
          c.set("credentialKind", "oauth");
          c.set("credentialScopes", scopes);
          c.set("oauthScopes", scopes);
          await next();
        },
        listWidgets: async () => {
          registryCalls += 1;
          return [widget];
        },
        signInvocation: async () => {
          signingCalls += 1;
          return { token: "target-token" } as Awaited<ReturnType<typeof signInvocationToken>>;
        },
        fetch: async () => {
          providerCalls += 1;
          return Response.json({ title: "Weather", blocks: [] });
        },
      });
      const allowed = scopes.includes("read") || scopes.includes("admin");
      const response = await routes.request("/widgets/v1/weather/current");
      expect(response.status).toBe(allowed ? 200 : 403);
      expect([registryCalls, signingCalls, providerCalls]).toEqual(allowed ? [1, 1, 1] : [0, 0, 0]);
    }
  });

  test("drops invalid optional request ids before signing and forwarding", async () => {
    {
      for (const requestId of ["two words", "ümlaut", "x".repeat(201)]) {
        let called = false;
        const routes = createWidgetRoutes({
          authenticate,
          listWidgets: async () => [widget],
          withActiveSigner,
          signInvocation: async (params) => {
            called = true;
            expect(params.requestId).toBeUndefined();
            return { token: "target-token" } as Awaited<ReturnType<typeof signInvocationToken>>;
          },
          fetch: async (_input, init) => {
            expect(new Headers(init?.headers).has("x-request-id")).toBeFalse();
            return Response.json({ title: "Weather", blocks: [] });
          },
        });
        const response = await routes.request("/widgets/v1/weather/current", { headers: { "x-request-id": requestId } });
        expect(response.status).toBe(200);
        expect(called).toBeTrue();
      }
    }
  });

  test("always uses the invocation-only target, even for a browser cookie", async () => {
    {
      const captured: { target?: URL; headers?: Headers } = {};
      const routes = createWidgetRoutes({
        authenticate,
        listWidgets: async () => [widget],
        fetch: async (input, init) => {
          captured.target = new URL(input instanceof Request ? input.url : input);
          captured.headers = new Headers(init?.headers);
          return new Response(null, { status: 204 });
        },
      });

      const response = await routes.request("/widgets/v1/weather/current", { headers: { cookie: "theme=dark; session_token=session" } });
      expect(response.status).toBe(204);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(captured.target?.href).toBe("http://app-weather:3000/api/_internal/widgets/v1/current?size=small");
      expect(captured.headers?.get("cookie")).toBeNull();
      expect(captured.headers?.get("authorization")).toBe("Bearer target-token");
    }
  });

  test("JWT mode issues an exact target token and never forwards the source credential", async () => {
    {
      let signed: Parameters<typeof signInvocationToken>[0] | null = null;
      let receivedSigner = false;
      let guardCalls = 0;
      const captured: { headers?: Headers } = {};
      const capturedTarget: { url?: URL } = {};
      const routes = createWidgetRoutes({
        authenticate,
        listWidgets: async () => [widget],
        withActiveSigner: async (purpose, callback, options) => {
          guardCalls += 1;
          return withActiveSigner(purpose, callback, options);
        },
        signInvocation: (async (params) => {
          signed = params;
          receivedSigner = params.signer !== undefined;
          return { token: "target-token" } as Awaited<ReturnType<typeof signInvocationToken>>;
        }) as typeof signInvocationToken,
        fetch: async (input, init) => {
          capturedTarget.url = new URL(input instanceof Request ? input.url : input);
          captured.headers = new Headers(init?.headers);
          return Response.json({ title: "Weather", blocks: [] });
        },
      });

      const response = await routes.request("/widgets/v1/weather/current", {
        headers: { authorization: "Bearer source-oauth", cookie: "cloud_session=session", "x-cloud-locale": "de-CH" },
      });

      expect(response.status).toBe(200);
      expect(guardCalls).toBe(1);
      expect(response.headers.get("content-type")).toStartWith("application/json");
      expect(capturedTarget.url?.href).toBe("http://app-weather:3000/api/_internal/widgets/v1/current?size=small");
      expect(signed).toMatchObject({
        targetAppId: "weather",
        callingAppId: "core",
        operation: "widget.read:current",
        schemaHash: null,
        authority: {
          sub: user.id,
          access_subject_id: user.id,
          credential_kind: "session",
        },
      });
      expect(receivedSigner).toBeTrue();
      expect(captured.headers?.get("authorization")).toBe("Bearer target-token");
      expect(captured.headers?.get("cookie")).toBeNull();
      expect(captured.headers?.get("x-cloud-locale")).toBe("de-CH");
      expect(captured.headers?.get("x-cloud-invocation-operation")).toBe("widget.read:current");
    }
  });

  test("does not proxy undeclared widget targets", async () => {
    const routes = createWidgetRoutes({ authenticate, listWidgets: async () => [widget] });
    expect((await routes.request("/widgets/v1/weather/missing")).status).toBe(404);
    expect((await routes.request("/widgets/v1/other/current")).status).toBe(404);
  });

  for (const scope of ["identity:invoke", "identity:oauth-issue"] as const) {
    test(`rejects ${scope} before public widget proxy dispatch`, async () => {
      let fetched = false;
      const routes = createWidgetRoutes({
        authenticate: authenticateWorkload(scope),
        listWidgets: async () => [widget],
        fetch: async () => {
          fetched = true;
          return Response.json({ title: "Unsafe", blocks: [] });
        },
      });
      const response = await routes.request("/widgets/v1/weather/current");
      expect(response.status).toBe(403);
      expect(fetched).toBeFalse();
    });
  }

  test("validates and reserializes provider JSON without forwarding foreign response metadata", async () => {
    {
      const routes = createWidgetRoutes({
        authenticate,
        listWidgets: async () => [widget],
        fetch: async () =>
          new Response(JSON.stringify({ title: "Weather", href: "/app/weather", blocks: [] }), {
            headers: { "content-type": "text/html", "set-cookie": "foreign=secret" },
          }),
      });
      const response = await routes.request("/widgets/v1/weather/current");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toStartWith("application/json");
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(await response.json()).toEqual({ title: "Weather", href: "/app/weather", blocks: [] });
    }
  });

  test("rejects unsafe links and oversized bodies instead of forwarding them", async () => {
    const providers = [
      () => Response.json({ title: "Unsafe", href: "javascript:alert(1)", blocks: [] }),
      () => new Response(JSON.stringify({ title: "Huge", blocks: [], padding: "x".repeat(140 * 1024) })),
    ];
    for (const provider of providers) {
      const routes = createWidgetRoutes({ authenticate, listWidgets: async () => [widget], fetch: async () => provider() });
      const response = await routes.request("/widgets/v1/weather/current");
      expect(response.status).toBe(502);
      expect(response.headers.get("content-type")).toStartWith("application/json");
    }
  });

  test("bounds registry and invocation signing inside the proxy deadline", async () => {
    {
      const routes = createWidgetRoutes({
        authenticate,
        timeoutMs: 5,
        listWidgets: async () => [widget],
        withActiveSigner,
        signInvocation: (() => new Promise(() => {})) as typeof signInvocationToken,
      });
      const response = await routes.request("/widgets/v1/weather/current");
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({ message: "Widget deadline exceeded" });
    }
  });

  test("preserves safe external links while stripping provider extension fields", async () => {
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [widget],
      fetch: async () => Response.json({ title: "Weather", href: "https://weather.example/forecast", blocks: [], extension: "ignored" }),
    });
    const response = await routes.request("/widgets/v1/weather/current");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ title: "Weather", href: "https://weather.example/forecast", blocks: [] });
  });

  test("logs bounded rejection reasons without provider bodies or thrown error details", async () => {
    const warnings: unknown[][] = [];
    const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args);
    });
    try {
      const routes = createWidgetRoutes({
        authenticate,
        listWidgets: async () => [widget],
        fetch: async () => Response.json({ title: "Private provider payload", blocks: [{ kind: "unknown" }] }),
      });
      expect((await routes.request("/widgets/v1/weather/current")).status).toBe(502);
      expect(warnings).toEqual([
        [
          "[widgets]",
          "Widget proxy rejected response",
          {
            appId: "weather",
            widgetId: "current",
            phase: "response",
            reason: "invalid_schema",
          },
        ],
      ]);
      expect(JSON.stringify(warnings)).not.toContain("Private provider payload");
    } finally {
      warn.mockRestore();
    }
  });

  test("preserves timeout classification for provider TimeoutError and HTTP 504", async () => {
    for (const fetch of [
      async () => {
        throw new DOMException("private timeout detail", "TimeoutError");
      },
      async () => new Response("private timeout detail", { status: 504 }),
    ]) {
      const routes = createWidgetRoutes({ authenticate, listWidgets: async () => [widget], fetch });
      const response = await routes.request("/widgets/v1/weather/current");
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({ message: "Widget deadline exceeded" });
    }
  });
});

const widgetsFor = (count: number): DashboardWidget[] =>
  Array.from({ length: count }, (_, index) => ({
    appId: `app-${index}`,
    appName: `App ${index}`,
    appIcon: "ti ti-box",
    widgetId: "summary",
    url: `http://app-${index}:3000/api/app-${index}/widget/summary`,
    title: "Summary",
    description: `App ${index} summary`,
    sizes: ["small", "medium", "large"],
    defaultSize: "medium",
    suggest: false,
    requiresRoles: [],
  }));

const appOf = (input: string | URL | Request) => new URL(input instanceof Request ? input.url : input).hostname.split(":")[0]!;

for (const method of ["GET", "POST"]) {
  test.each([1, 15])(`widget ${method} resolves issuance once for %i admitted apps without per-target app access`, async (count) => {
    const admitted = widgetsFor(count);
    const hidden = widget;
    const resolve = mock(async () => ({
      actor: { kind: "user" as const, user },
      accessSubject: { type: "user" as const, userId: user.id },
      credentialKind: "session" as const,
      scopes: [],
    }));
    const sign = mock((params: Parameters<typeof signInvocationToken>[0]) =>
      signRealInvocation({
        ...params,
        issuedAt: new Date("2026-11-03T00:00:00Z"),
        jti: "22222222-2222-4222-8222-222222222222",
      }),
    );
    const access = spyOn(appAccessService, "canUseApp");
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [...admitted, hidden],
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
      fetch: async () => Response.json({ title: "Summary", blocks: [] }),
    });
    try {
      const response = await routes.request(
        "/widgets/v1",
        method === "GET"
          ? undefined
          : {
              method,
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                widgets: [...admitted, hidden].map((entry) => ({ id: entry.appId, key: widgetKey(entry.appId, entry.widgetId) })),
              }),
            },
      );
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

/** Reads the NDJSON stream and records when each line arrived relative to the others. */
const readLines = async (response: Response): Promise<WidgetStreamLine[]> =>
  (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as WidgetStreamLine);

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

describe("capability widgets", () => {
  const queryWidget: DashboardWidget = {
    ...widget,
    capability: true,
    appPrefixes: ["/app/weather"],
    settings: {
      place: { kind: "choice", label: "Place", options: [{ value: "berlin", label: "Berlin" }], default: "berlin" },
      done: { kind: "toggle", label: "Done", default: false },
      note: { kind: "text", label: "Note", maxLength: 20 },
      space: { kind: "resource", label: "Space", type: "weather.space" },
    },
  };
  const payload = {
    data: { private: "must not leave Core", facts: [{ label: "Sky", value: "Clear" }] },
    summary: `  ${"Sunny ".repeat(20)}  `,
    view: { version: 1, blocks: [{ kind: "Detail", title: "Weather", items: { from: ["facts"] } }] },
  };
  test("dispatches as the person with validated settings, size and locale, returning only the bound view and headline", async () => {
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [queryWidget],
      withActiveSigner: async () => {
        throw new Error("Legacy signing must not run");
      },
      dispatch: async (params) => {
        expect(params).toMatchObject({
          kind: "queries",
          appId: "weather",
          capabilityId: "current",
          origin: "http",
          locale: "de",
          widget: { size: "medium" },
          viewLevel: 2, // a page that names no level
          input: { place: "berlin", done: false, note: "Hello", space: "one" },
          authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } },
        });
        expect(params.request.signal.aborted).toBeFalse();
        return Response.json(payload);
      },
    });
    const lines = await readLines(
      await routes.request("/widgets/v1", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cloud-locale": "de" },
        body: JSON.stringify({
          widgets: [
            {
              id: "tile",
              key: "weather/current",
              size: "medium",
              settings: { place: "invalid", note: " Hello ", space: { type: "weather.space", id: "one" }, unknown: true },
            },
          ],
        }),
      }),
    );
    expect(lines[1]).toMatchObject({
      type: "widget",
      id: "tile",
      status: "ok",
      widget: {
        title: "Weather",
        headline: payload.summary.trim().slice(0, 80).trimEnd(),
        view: { version: 1, blocks: [{ kind: "Detail", title: "Weather", items: payload.data.facts }] },
      },
    });
    // a page opened before views reads `blocks` by the old contract: it says how to see the tile
    const answered = (lines[1] as { widget: unknown }).widget;
    expect(WidgetResponseSchema.parse(answered).blocks).toEqual([
      {
        kind: "status",
        tone: "info",
        title: "Lade die Seite neu",
        message: "Diese Kachel braucht die aktuelle Version der Startseite.",
        icon: "ti ti-refresh",
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain("must not leave Core");
    expect(JSON.stringify(lines)).not.toContain('"data"');
  });
  test("a tile takes its own title, sign and note and opens the answer's link; a bad title fails the tile", async () => {
    const answer = async (extra: Record<string, unknown>) => {
      const routes = createWidgetRoutes({
        authenticate,
        listWidgets: async () => [queryWidget],
        dispatch: async () => Response.json({ ...payload, ...extra }),
      });
      return (await readLines(await routes.request("/widgets/v1")))[1] as { status: string; widget: Record<string, unknown> };
    };
    const links = [
      { rel: "edit", href: "/app/weather/edit" },
      { rel: "open", href: "/app/weather/hamburg" },
    ];
    expect((await answer({ widget: { title: "Hamburg", note: "1 of 3", icon: "ti ti-cloud-rain" }, links })).widget).toMatchObject({
      title: "Hamburg",
      icon: "ti ti-cloud-rain",
      meta: "1 of 3",
      href: "/app/weather/hamburg",
    });
    const { widget } = await answer({});
    expect(widget.title).toBe("Weather");
    expect(widget).not.toHaveProperty("meta");
    expect(widget).not.toHaveProperty("href");
    expect((await answer({ widget: { title: "x".repeat(81) } })).status).toBe("error");
  });
  test("uses the existing empty, forbidden, timeout and error states", async () => {
    for (const [response, status] of [
      [Response.json({ data: {} }), "empty"],
      [Response.json({ data: {}, view: { version: 1, blocks: [] } }), "empty"],
      [new Response(null, { status: 403 }), "forbidden"],
      [new Response(null, { status: 504 }), "timeout"],
      [new Response(null, { status: 500 }), "error"],
      [Response.json({ data: {}, view: { version: 1, blocks: [{ kind: "Button", label: "Go", action: "/go" }] } }), "error"],
    ] as const) {
      const routes = createWidgetRoutes({ authenticate, listWidgets: async () => [queryWidget], dispatch: async () => response });
      expect((await readLines(await routes.request("/widgets/v1")))[1]).toMatchObject({ status });
    }
  });
  test("starts at most eight calls and gives every started call its own eight-second budget", async () => {
    expect(WIDGET_TIMEOUT_MS).toBe(8_000);
    const first = gate(),
      release = gate();
    let active = 0,
      peak = 0,
      started = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => Array.from({ length: 10 }, (_, index) => ({ ...queryWidget, widgetId: `query-${index}` })),
      dispatch: async () => {
        started++;
        active++;
        peak = Math.max(peak, active);
        if (started === 8) first.open();
        await release.opened;
        active--;
        return Response.json(payload);
      },
    });
    const response = await routes.request("/widgets/v1");
    await first.opened;
    expect(started).toBe(8);
    release.open();
    const lines = await readLines(response);
    expect(peak).toBe(WIDGET_CONCURRENCY);
    expect(lines.filter((line) => line.type === "widget" && line.status === "ok")).toHaveLength(10);
    const timeouts = createWidgetRoutes({
      authenticate,
      timeoutMs: 10,
      listWidgets: async () => [queryWidget],
      dispatch: async ({ request }) =>
        new Promise((_resolve, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true })),
    });
    expect((await readLines(await timeouts.request("/widgets/v1")))[1]).toMatchObject({ status: "timeout" });
  });
  test("hides capability entries for apps the person cannot use before dispatch", async () => {
    let calls = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [queryWidget],
      listApps: async () => [
        {
          id: "weather",
          name: "Weather",
          icon: "cloud",
          description: "Weather",
          baseUrl: "http://weather",
          routes: [],
          access: { kind: "roles", roles: ["admin"] },
        },
      ],
      dispatch: async () => {
        calls++;
        return Response.json(payload);
      },
    });
    expect(await readLines(await routes.request("/widgets/v1"))).toEqual([
      { type: "start", widgets: [] },
      { type: "done", status: "complete" },
    ]);
    expect((await routes.request("/widgets/v1/weather/current")).status).toBe(404);
    expect(calls).toBe(0);
  });
  test("keeps timeout classification when the response body rejects on cancellation", async () => {
    const routes = createWidgetRoutes({
      authenticate,
      timeoutMs: 10,
      listWidgets: async () => [queryWidget],
      dispatch: async ({ request }) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              request.signal.addEventListener("abort", () => controller.error(request.signal.reason), { once: true });
            },
          }),
        ),
    });
    expect((await readLines(await routes.request("/widgets/v1")))[1]).toMatchObject({ status: "timeout" });
  });
});

describe("Core widget stream", () => {
  test("streams each widget as it finishes so a slow widget never holds back the others", async () => {
    const slow = gate();
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => widgetsFor(3),
      fetch: async (input) => {
        const app = appOf(input);
        if (app === "app-0") await slow.opened;
        return Response.json({ title: app, blocks: [] });
      },
    });
    const response = await routes.request("/widgets/v1");
    expect(response.headers.get("content-type")).toStartWith("application/x-ndjson");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (text.split("\n").filter(Boolean).length < 3) text += (await reader.read()).value ?? "";
    const early = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as WidgetStreamLine);
    expect(early[0]).toEqual({ type: "start", widgets: ["app-0/summary", "app-1/summary", "app-2/summary"] });
    expect(early.slice(1).map((line) => (line.type === "widget" ? line.key : line.type))).toEqual(["app-1/summary", "app-2/summary"]);

    slow.open();
    while (!text.includes('"done"')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += chunk.value;
    }
    const lines = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as WidgetStreamLine);
    expect(lines.at(-2)).toMatchObject({ type: "widget", key: "app-0/summary", status: "ok", widget: { title: "app-0", blocks: [] } });
    expect(lines.at(-1)).toEqual({ type: "done", status: "complete" });
  });

  test("gives each widget its own budget and reports a slow or failing app only on its own line", async () => {
    const routes = createWidgetRoutes({
      authenticate,
      timeoutMs: 50,
      listWidgets: async () => widgetsFor(4),
      fetch: async (input, init) => {
        const app = appOf(input);
        if (app === "app-0")
          return new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }),
          );
        if (app === "app-1") return new Response("boom", { status: 500 });
        if (app === "app-2") return new Response(null, { status: 403 });
        return new Response(null, { status: 204 });
      },
    });
    const lines = await readLines(await routes.request("/widgets/v1"));
    const byKey = Object.fromEntries(lines.flatMap((line) => (line.type === "widget" ? [[line.key, line.status]] : [])));
    expect(byKey).toEqual({
      "app-0/summary": "timeout",
      "app-1/summary": "error",
      "app-2/summary": "forbidden",
      "app-3/summary": "empty",
    });
    expect(lines.at(-1)).toEqual({ type: "done", status: "partial" });
  });

  test("asks only the requested widgets, in registry order, and ignores unknown or repeated keys", async () => {
    const asked: string[] = [];
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => widgetsFor(4),
      fetch: async (input) => {
        asked.push(appOf(input));
        return Response.json({ title: "ok", blocks: [] });
      },
    });
    const lines = await readLines(
      await routes.request("/widgets/v1?widget=app-3/summary&widget=app-1/summary&widget=app-3/summary&widget=missing/summary"),
    );
    expect(lines[0]).toEqual({ type: "start", widgets: ["app-1/summary", "app-3/summary"] });
    expect(asked.sort()).toEqual(["app-1", "app-3"]);
    expect(lines.filter((line) => line.type === "widget")).toHaveLength(2);
  });

  test("asks each widget for the size the board shows it in, and its default size for a size it does not offer", async () => {
    const asked: Record<string, string | null> = {};
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [...widgetsFor(3), widget],
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        asked[url.hostname] = url.searchParams.get("size");
        return Response.json({ title: "ok", blocks: [] });
      },
    });
    const lines = await readLines(
      await routes.request(
        "/widgets/v1?widget=app-0/summary@large&widget=app-1/summary&widget=app-2/summary@huge&widget=weather/current@large",
      ),
    );
    // `@huge` is not a size, so it is part of the key and asks no widget.
    expect(lines[0]).toEqual({ type: "start", widgets: ["app-0/summary", "app-1/summary", "weather/current"] });
    expect(asked).toEqual({ "app-0": "large", "app-1": "medium", "app-weather": "small" });

    // An app from before sizes existed may declare an ID that ends in a size suffix. It is still asked by its whole
    // ID, and when it also declares the ID without the suffix, the suffix asks that widget for a size.
    const legacyAsked: string[] = [];
    const legacyWidget = (widgetId: string): DashboardWidget => ({
      ...widget,
      appId: "legacy",
      widgetId,
      url: "http://app-legacy:3000/widget",
    });
    const legacy = (widgets: DashboardWidget[]) =>
      createWidgetRoutes({
        authenticate,
        listWidgets: async () => widgets,
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : input);
          legacyAsked.push(`${decodeURIComponent(url.pathname.split("/").at(-1)!)}?${url.searchParams.get("size")}`);
          return Response.json({ title: "ok", blocks: [] });
        },
      });
    expect((await readLines(await legacy([legacyWidget("stats@small")]).request("/widgets/v1?widget=legacy/stats@small")))[0]).toEqual({
      type: "start",
      widgets: ["legacy/stats@small"],
    });
    const both = legacy([legacyWidget("stock"), legacyWidget("stock@small")]);
    expect((await readLines(await both.request("/widgets/v1?widget=legacy/stock@small&widget=legacy/stock@small@medium")))[0]).toEqual({
      type: "start",
      widgets: ["legacy/stock", "legacy/stock@small"],
    });
    expect(legacyAsked.slice(1).sort()).toEqual(["stock?small", "stock@small?medium"]);

    const single = await routes.request("/widgets/v1/weather/current?size=medium");
    expect(single.status).toBe(200);
    expect(asked["app-weather"]).toBe("medium");
  });

  test("runs at most eight providers at once and signs the whole dashboard under one guard", async () => {
    let running = 0;
    let peak = 0;
    let guardCalls = 0;
    let signed = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => widgetsFor(20),
      withActiveSigner: async (purpose, callback, options) => {
        guardCalls += 1;
        return withActiveSigner(purpose, callback, options);
      },
      signInvocation: async () => {
        signed += 1;
        return { token: "target-token" } as Awaited<ReturnType<typeof signInvocationToken>>;
      },
      fetch: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await Bun.sleep(5);
        running -= 1;
        return Response.json({ title: "ok", blocks: [] });
      },
    });
    const lines = await readLines(await routes.request("/widgets/v1"));
    expect(lines.filter((line) => line.type === "widget" && line.status === "ok")).toHaveLength(20);
    expect(peak).toBe(WIDGET_CONCURRENCY);
    expect([guardCalls, signed]).toEqual([1, 20]);
  });

  test("never forwards the browser credential and validates every provider answer", async () => {
    const headers: Headers[] = [];
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => widgetsFor(2),
      fetch: async (input, init) => {
        headers.push(new Headers(init?.headers));
        return appOf(input) === "app-0"
          ? Response.json({ title: "Unsafe", href: "javascript:alert(1)", blocks: [] })
          : Response.json({ title: "Fine", blocks: [], extension: "ignored" });
      },
    });
    const lines = await readLines(
      await routes.request("/widgets/v1", { headers: { cookie: "cloud_session=session", "x-cloud-locale": "de-CH" } }),
    );
    const byKey = Object.fromEntries(lines.flatMap((line) => (line.type === "widget" ? [[line.key, line]] : [])));
    expect(byKey["app-0/summary"]).toMatchObject({ status: "error" });
    expect(byKey["app-1/summary"]).toMatchObject({ status: "ok", widget: { title: "Fine", blocks: [] } });
    expect(JSON.stringify(byKey["app-1/summary"])).not.toContain("extension");
    for (const header of headers) {
      expect(header.get("cookie")).toBeNull();
      expect(header.get("authorization")).toBe("Bearer target-token");
      expect(header.get("x-cloud-locale")).toBe("de-CH");
    }
  });

  test("stops every provider it still waits for when the browser stops reading, without logging a failure", async () => {
    const warnings: unknown[][] = [];
    const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args);
    });
    try {
      const aborted: string[] = [];
      let started = 0;
      const running = gate();
      const routes = createWidgetRoutes({
        authenticate,
        // Eight run, two wait for a free place.
        listWidgets: async () => widgetsFor(WIDGET_CONCURRENCY + 2),
        fetch: async (input, init) =>
          new Promise<Response>((_resolve, reject) => {
            started += 1;
            if (started === WIDGET_CONCURRENCY) running.open();
            init?.signal?.addEventListener(
              "abort",
              () => {
                aborted.push(appOf(input));
                reject(init.signal!.reason);
              },
              { once: true },
            );
          }),
      });
      const response = await routes.request("/widgets/v1");
      const reader = response.body!.getReader();
      await reader.read();
      await running.opened;
      await reader.cancel();
      await Bun.sleep(5);
      expect(aborted).toHaveLength(WIDGET_CONCURRENCY);
      expect(started).toBe(WIDGET_CONCURRENCY);
      // Leaving the dashboard is not a widget failure, so it leaves no warning that could hide a real one.
      expect(warnings).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test("answers 503 without a stream when the invocation authority is unavailable", async () => {
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => widgetsFor(2),
      withActiveSigner: async () => {
        throw new Error("signing keys unavailable");
      },
    });
    const response = await routes.request("/widgets/v1");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "Widget invocation authority is currently unavailable" });
  });

  test("requires an OAuth read scope for the stream too", async () => {
    let registryCalls = 0;
    const routes = createWidgetRoutes({
      authenticate: async (c, next) => {
        c.set("actor", { kind: "user", user });
        c.set("accessSubject", { type: "user", userId: user.id });
        c.set("credentialKind", "oauth");
        c.set("credentialScopes", ["write"]);
        c.set("oauthScopes", ["write"]);
        await next();
      },
      listWidgets: async () => {
        registryCalls += 1;
        return widgetsFor(1);
      },
    });
    expect((await routes.request("/widgets/v1")).status).toBe(403);
    expect(registryCalls).toBe(0);
  });
});

describe("widget entry stream", () => {
  test("accepts the exact maximal compact body and rejects one extra byte", async () => {
    const type = `a.${"b".repeat(CAPABILITY_QUALIFIED_ID_MAX_LENGTH - 2)}`;
    const names = Array.from({ length: WIDGET_SETTINGS_MAX_FIELDS }, (_, i) => `s${"a".repeat(WIDGET_SETTING_NAME_MAX_LENGTH - 2)}${i}`);
    const declared: DashboardWidget = {
      ...widget,
      appId: "a".repeat(80),
      widgetId: "b".repeat(WIDGET_ID_MAX_LENGTH),
      settings: Object.fromEntries(names.map((name) => [name, { kind: "resource", label: "Resource", type }])),
    };
    const key = widgetKey(declared.appId, declared.widgetId);
    expect(key.length).toBe(WIDGET_KEY_MAX_LENGTH);
    const body = JSON.stringify({
      widgets: Array.from({ length: WIDGET_REQUEST_MAX_ENTRIES }, (_, i) => ({
        // These controls all require six JSON bytes, including the two that make each entry unique.
        id: "\u001f".repeat(WIDGET_REQUEST_MAX_ID_LENGTH - 2) + String.fromCharCode(16 + Math.floor(i / 16), 16 + (i % 16)),
        key,
        size: "medium",
        settings: Object.fromEntries(names.map((name) => [name, { type, id: "\u001f".repeat(CLOUD_RESOURCE_ID_MAX_LENGTH) }])),
      })),
    });
    expect(new TextEncoder().encode(body).byteLength).toBe(WIDGET_REQUEST_MAX_BYTES);
    let calls = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [declared],
      fetch: async () => {
        calls += 1;
        return Response.json({ title: "Resource", blocks: [] });
      },
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await routes.request("/widgets/v1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(200);
      const lines = await readLines(response);
      expect(lines.filter((line) => line.type === "widget")).toHaveLength(WIDGET_REQUEST_MAX_ENTRIES);
      expect(calls).toBe(0);
      // Trailing JSON whitespace adds one byte without changing the parsed body.
      const oversized = await routes.request("/widgets/v1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: `${body} `,
      });
      expect(oversized.status).toBe(400);
      expect(await oversized.json()).toEqual({ message: "Widget request is too large" });
    } finally {
      warn.mockRestore();
    }
  });

  test("skips malformed undeclared keys while streaming valid entries", async () => {
    let calls = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [widget],
      fetch: async () => {
        calls += 1;
        return Response.json({ title: "Weather", blocks: [] });
      },
    });
    const response = await routes.request("/widgets/v1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgets: [
          { id: "slashes", key: "a/b/c" },
          { id: "no-slash", key: "nokey" },
          { id: "valid", key: "weather/current" },
        ],
      }),
    });
    expect(response.status).toBe(200);
    const lines = await readLines(response);
    expect(lines[0]).toEqual({ type: "start", widgets: ["valid"] });
    expect(lines.filter((line) => line.type === "widget")).toEqual([
      {
        type: "widget",
        id: "valid",
        key: "weather/current",
        status: "ok",
        widget: { title: "Weather", blocks: [] },
        ms: expect.any(Number),
      },
    ]);
    expect(calls).toBe(1);
  });

  test("rejects oversized encoded settings per entry and forwards plain resource ids intact", async () => {
    const names = ["one", "two", "three", "four"];
    const type = "spaces.space";
    const declared: DashboardWidget = {
      ...widget,
      settings: Object.fromEntries(names.map((name) => [name, { kind: "resource", label: "Space", type }])),
    };
    const settings = (id: string) => Object.fromEntries(names.map((name) => [name, { type, id }]));
    const plain = settings("a".repeat(CLOUD_RESOURCE_ID_MAX_LENGTH));
    const escaped = settings('"\\'.repeat(CLOUD_RESOURCE_ID_MAX_LENGTH / 2));
    const encodedLength = (values: unknown) =>
      new URLSearchParams([[WIDGET_SETTINGS_PARAM, JSON.stringify(values)]]).toString().length - WIDGET_SETTINGS_PARAM.length - 1;
    expect(encodedLength(escaped)).toBeGreaterThan(WIDGET_SETTINGS_PARAM_MAX_LENGTH);
    let calls = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [declared],
      fetch: async (input) => {
        calls += 1;
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.searchParams.get(WIDGET_SETTINGS_PARAM)).toBe(JSON.stringify(plain));
        expect(encodedLength(plain)).toBeLessThanOrEqual(WIDGET_SETTINGS_PARAM_MAX_LENGTH);
        return Response.json({ title: "Space", blocks: [] });
      },
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await routes.request("/widgets/v1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          widgets: [
            { id: "escaped", key: "weather/current", settings: escaped },
            { id: "plain", key: "weather/current", settings: plain },
          ],
        }),
      });
      const lines = await readLines(response);
      expect(lines.find((line) => line.type === "widget" && line.id === "escaped")).toMatchObject({ status: "error" });
      expect(lines.find((line) => line.type === "widget" && line.id === "plain")).toMatchObject({ status: "ok" });
      expect(calls).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[2]).toMatchObject({ phase: "provider", reason: "settings_too_large" });
    } finally {
      warn.mockRestore();
    }
  });

  test("asks the same widget per entry with validated settings and distinct invocations", async () => {
    const seen: { settings: unknown; token: string | null; size: string | null }[] = [];
    let signed = 0;
    const declared: DashboardWidget = {
      ...widget,
      settings: {
        space: { kind: "resource", label: "Space", type: "spaces.space" },
        enabled: { kind: "toggle", label: "Enabled", default: true },
      },
    };
    const routes = createWidgetRoutes({
      authenticate,
      withActiveSigner,
      listWidgets: async () => [declared],
      signInvocation: async (params) => {
        signed += 1;
        return signRealInvocation(params);
      },
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const settings: unknown = JSON.parse(url.searchParams.get("settings")!);
        seen.push({ settings, token: new Headers(init?.headers).get("authorization"), size: url.searchParams.get("size") });
        return Response.json({ title: JSON.stringify(settings), blocks: [] });
      },
    });
    const response = await routes.request("/widgets/v1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        widgets: [
          {
            id: "second",
            key: "weather/current",
            size: "medium",
            settings: { space: { type: "spaces.space", id: "two" }, enabled: false, extra: true },
          },
          { id: "unknown", key: "missing/current" },
          { id: "first", key: "weather/current", size: "huge", settings: { space: { type: "spaces.space", id: "one" }, enabled: "no" } },
          { id: "defaults", key: "weather/current" },
          { id: "invalid", key: "weather/current", settings: { space: { type: "files.file", id: "one" } } },
        ],
      }),
    });
    const lines = await readLines(response);
    expect(lines[0]).toEqual({ type: "start", widgets: ["second", "first", "defaults", "invalid"] });
    expect(signed).toBe(4);
    expect(new Set(seen.map((entry) => entry.token)).size).toBe(4);
    expect(seen).toEqual([
      { settings: { space: { type: "spaces.space", id: "two" }, enabled: false }, token: expect.any(String), size: "medium" },
      { settings: { space: { type: "spaces.space", id: "one" }, enabled: true }, token: expect.any(String), size: "small" },
      { settings: { enabled: true }, token: expect.any(String), size: "small" },
      { settings: { enabled: true }, token: expect.any(String), size: "small" },
    ]);
    for (const [index, id] of ["second", "first", "defaults", "invalid"].entries()) {
      const line = lines.find((line) => line.type === "widget" && line.id === id);
      expect(line).toMatchObject({
        type: "widget",
        id,
        key: "weather/current",
        status: "ok",
        widget: { title: JSON.stringify(seen[index]!.settings), blocks: [] },
      });
    }
    expect(lines.at(-1)).toEqual({ type: "done", status: "complete" });
  });

  test("never forwards settings to an undeclared widget in GET or POST", async () => {
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => [widget],
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.searchParams.has("settings")).toBe(false);
        return Response.json({ title: "Weather", blocks: [] });
      },
    });
    const get = await readLines(await routes.request('/widgets/v1?settings={"extra":true}'));
    expect(get[0]).toEqual({ type: "start", widgets: ["weather/current"] });
    expect(get.find((line) => line.type === "widget")).not.toHaveProperty("id");
    await readLines(
      await routes.request("/widgets/v1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ widgets: [{ id: "entry", key: "weather/current", settings: { extra: true } }] }),
      }),
    );
    expect((await routes.request('/widgets/v1/weather/current?settings={"extra":true}')).status).toBe(200);
  });

  test("always forwards defaults or an empty object when settings are declared, including GET", async () => {
    const declarations: NonNullable<DashboardWidget["settings"]>[] = [{ enabled: { kind: "toggle", label: "Enabled", default: true } }, {}];
    for (const settings of declarations) {
      const routes = createWidgetRoutes({
        authenticate,
        listWidgets: async () => [{ ...widget, settings }],
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : input);
          expect(url.searchParams.get("settings")).toBe(JSON.stringify("enabled" in settings ? { enabled: true } : {}));
          return Response.json({ title: "Weather", blocks: [] });
        },
      });
      await readLines(await routes.request("/widgets/v1"));
      expect((await routes.request("/widgets/v1/weather/current")).status).toBe(200);
    }
  });

  test("rejects invalid, duplicate and oversized bodies before looking up providers", async () => {
    let lookups = 0;
    const routes = createWidgetRoutes({
      authenticate,
      listWidgets: async () => {
        lookups += 1;
        return [widget];
      },
    });
    const entry = { id: "entry", key: "weather/current" };
    for (const body of [
      "{",
      JSON.stringify({ widgets: [] }),
      JSON.stringify({ widgets: [entry, entry] }),
      JSON.stringify({ widgets: Array.from({ length: 101 }, (_, i) => ({ ...entry, id: String(i) })) }),
      JSON.stringify({ widgets: [{ ...entry, settings: { one: true, two: true, three: true, four: true, five: true } }] }),
      JSON.stringify({ widgets: [{ ...entry, settings: { text: "x".repeat(WIDGET_REQUEST_MAX_BYTES) } }] }),
      JSON.stringify({ widgets: [{ ...entry, id: "x".repeat(121) }] }),
      JSON.stringify({ widgets: [{ ...entry, key: "x".repeat(WIDGET_KEY_MAX_LENGTH + 1) }] }),
      JSON.stringify({ widgets: [{ ...entry, settings: [] }] }),
      JSON.stringify({ widgets: [{ ...entry, unknown: true }] }),
      JSON.stringify({ widgets: [entry], unknown: true }),
    ]) {
      const response = await routes.request("/widgets/v1", { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: expect.any(String) });
    }
    expect(lookups).toBe(0);
  });

  test("POST uses the same authentication and setup failures as GET", async () => {
    const request = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ widgets: [{ id: "entry", key: "weather/current" }] }),
    };
    const denied = createWidgetRoutes({ authenticate: async (c) => c.json({ message: "No access" }, 403) });
    expect((await denied.request("/widgets/v1", request)).status).toBe(403);
    for (const dependencies of [
      {
        listWidgets: async () => {
          throw new Error("registry unavailable");
        },
      },
      {
        listWidgets: async () => [widget],
        withActiveSigner: async () => {
          throw new Error("signer unavailable");
        },
      },
    ]) {
      const routes = createWidgetRoutes({ authenticate, ...dependencies });
      expect((await routes.request("/widgets/v1", request)).status).toBe(503);
    }
  });
});

test("app access removes widgets from GET and POST and hides direct widgets before signing", async () => {
  let signed = 0;
  let called = 0;
  const routes = createWidgetRoutes({
    authenticate,
    listWidgets: async () => [widget],
    listApps: async () => [
      {
        id: widget.appId,
        name: "Hidden widget app",
        icon: widget.appIcon,
        description: "Secret",
        baseUrl: "http://secret.invalid",
        routes: [],
        access: { kind: "roles", roles: ["admin"] },
      },
    ],
    signInvocation: async () => {
      signed++;
      throw new Error("Hidden widget must not be signed");
    },
    fetch: async () => {
      called++;
      throw new Error("Hidden widget must not be called");
    },
  });
  for (const init of [
    undefined,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ widgets: [{ id: "secret", key: "weather/current" }] }),
    },
  ]) {
    const response = await routes.request("/widgets/v1", init);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("weather");
    expect(text).not.toContain("secret");
  }
  expect((await routes.request("/widgets/v1/weather/current")).status).toBe(404);
  expect(signed).toBe(0);
  expect(called).toBe(0);
});

test("a grant revoked after widget discovery returns app_access_denied before provider execution", async () => {
  let dispatched = false;
  const routes = createWidgetRoutes({
    authenticate: async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("accessSubject", { type: "user", userId: user.id });
      c.set("credentialKind", "session");
      await next();
    },
    listWidgets: async () => [widget],
    signInvocation: async () => {
      throw new AppAccessDeniedError({ id: widget.appId });
    },
    fetch: async () => {
      dispatched = true;
      return Response.json({});
    },
  });
  const response = await routes.request(`/widgets/v1/${widget.appId}/${widget.widgetId}`);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "app_access_denied", app: widget.appId });
  expect(dispatched).toBe(false);
});
