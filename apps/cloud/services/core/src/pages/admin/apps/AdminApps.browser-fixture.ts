/** Synthetic admin and fictional apps; the real AdminLayout, Apps view, islands and styles. No live services. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, RuntimeAppMeta, User } from "@k2b/cloud/contracts";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { checkFixtureSessionOrigin } from "../../../../../../../../scripts/fixtures/session-origin";
import { adminShellAsset, adminShellRuntime } from "../admin-v2.shell-fixture";
import {
  ADMIN_ID,
  FIXTURE_NOW,
  fixtureApps,
  fixtureDetails,
  fixtureDomains,
  fixtureKeys,
  fixtureRejection,
  fixtureReplacementKey,
} from "./AdminApps.fixture-data";
import type { AppInput } from "./model";

/** States the captures and tests switch with `?state=`, next to the page's own `app`, `view`, `window` and `moved`. */
export type AdminAppsFixtureState =
  | "normal"
  | "empty"
  | "failed"
  | "rejected"
  | "removed"
  | "provider"
  | "core-fail"
  | "router-unknown"
  | "added"
  | "keys-off"
  | "keys-error"
  | "keys-late"
  | "start-replaced"
  | "keys-two"
  | "start-disabled"
  | "slow"
  | "domains-empty"
  | "domains-error"
  | "domains-partial"
  | "revoke-fail"
  // break-ui: realistic worst-case values in the first rows, and an installation with very many apps
  | "worst"
  | "many";

const rejectionFor = (state: AdminAppsFixtureState, id: string) =>
  fixtureRejection(id, state === "start-disabled" ? "disabled" : "revoked");
const keysFor = (state: AdminAppsFixtureState, id: string) =>
  state === "start-replaced" && id === "pulse" ? [fixtureReplacementKey(), ...fixtureKeys(id)] : fixtureKeys(id);

const user: User = {
  id: ADMIN_ID,
  uid: "alex",
  roles: ["admin", "user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Alex",
  sn: "Berger",
  displayName: "Alex Berger",
  mail: "alex.berger@example.test",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};

export async function adminAppsBrowserFixture(options: { port?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "core-admin-apps-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  const { AdminLayout } = await import("@k2b/cloud/ssr");
  const { default: AppsScreen } = await import("./AppsScreen");
  const { adminNavFixture } = await import("../admin-v2.fixture");
  const { toJSON } = await import("seroval");
  const { deriveApp, parseAppsQuery, sortApps } = await import("./model");
  const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", `${ui}/`));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", `${ui}/`))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", `${ui}/`))).default;
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "AdminApps.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-admin-apps-fixture",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const transformed = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: transformed.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "Could not compile the Apps page islands");
  const script = await bundle.outputs[0]!.text();
  const styles = await Promise.all(
    [
      resolve(import.meta.dir, "../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })),
  );
  for (const build of styles) if (!build.success) throw new AggregateError(build.logs, "Could not compile page styles");
  const css = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(styles.map((build) => build.outputs[0]!.text()))),
  ].join("\n");
  const publicDir = join(root, "public");
  await (await import("../../../../scripts/font-assets")).buildFontAssets(publicDir);
  await (await import("../../../../scripts/tabler-assets")).buildTablerIconAssets(publicDir);

  let removed = new Set<string>();
  let domains = fixtureDomains();
  let partialFailed = false;
  const pages = new Hono<{
    Variables: {
      runtime: CloudRuntime;
      user: User;
      settings: Record<string, unknown>;
      actor: undefined;
      panelConsent: undefined;
      railPreferences: undefined;
      announcements: undefined;
      page: { title?: string; theme: "light" | "dark" };
    };
  }>();
  pages.get("/admin/apps", (c) => {
    c.header("Set-Cookie", "session_token=fixture-session; Path=/; HttpOnly; SameSite=Lax");
    const locale = c.req.query("locale") === "en" ? "en" : "de";
    const theme = c.req.query("theme") === "dark" ? "dark" : "light";
    const state = (c.req.query("state") ?? "normal") as AdminAppsFixtureState;
    c.req.raw.headers.set("x-cloud-locale", locale);
    // the shell as in a running Cloud: Core's own meta first (it tints the page), then the live apps in the rail
    c.set("runtime", {
      apps: [
        adminShellRuntime().apps[0]!,
        ...fixtureApps()
          .filter((app) => app.live)
          .map(
            (app) =>
              ({
                id: app.id,
                name: app.name,
                description: app.description,
                icon: app.icon,
                routes: [...app.routes],
                nav: { href: app.routes[0] ?? `/${app.id}`, section: "primary" as const },
                ...(app.accent ? { appearance: { accent: app.accent, background: { from: app.accent, to: app.accent, angle: 135 } } } : {}),
              }) as RuntimeAppMeta,
          ),
      ],
    });
    c.set("user", user);
    c.set("settings", { app: { name: "Cloud", locale } });
    c.set("page", { title: "Apps", theme });
    const query = parseAppsQuery(c.req.query());
    const inputs = fixtureApps()
      // Without its provider, an app only the provider knows is not listed at all.
      .filter((app) => !removed.has(app.id) && !(state === "removed" && app.id === "pulse") && !(state === "provider" && !app.coreKnows))
      .map((app) => (state === "provider" ? { ...app, numbers: [], numbersUnavailable: true } : app))
      .map((app) =>
        state === "start-disabled" && app.id === "pulse"
          ? { ...app, startRejected: rejectionFor(state, app.id), keys: { ...app.keys, accountStatus: "disabled" as const } }
          : state === "start-replaced" && app.id === "pulse"
            ? { ...app, keys: { ...app.keys, active: 1 } }
            : app,
      );
    const worst = (app: AppInput): AppInput =>
      app.id === "chat"
        ? {
            ...app,
            name: "Zeiterfassung und Abwesenheitsplanung Werkstatt Nord-Ost",
            routes: [
              "/zeiterfassung-und-abwesenheitsplanung",
              "/api/zeiterfassung-und-abwesenheitsplanung/v2/export/csv",
              "/public/zeiterfassung",
            ],
            numbers: [{ ...app.numbers[0]!, traffic: { requests: 12_345_678, errors: 98_765, avgMs: 12_840 } }],
          }
        : app.id === "files"
          ? { ...app, name: "Ö", accent: null, release: null, instances: null }
          : app.id === "grids"
            ? { ...app, name: "📊 Kennzahlen 2027 – Vertrieb & Controlling" }
            : app.id === "lager"
              ? { ...app, name: "Λογιστήριο" }
              : app;
    // the realistic upper bound of deployed services; the list is not virtualized (k2b-ui gap, lane MW)
    const many = Array.from({ length: 150 }, (_, index) => ({
      ...fixtureApps()[index % 3]!,
      id: `app-${String(index + 1).padStart(4, "0")}`,
      name: `Werkstatt-App ${index + 1}`,
      routes: [`/app-${index + 1}`],
    }));
    const listed = state === "worst" ? inputs.map(worst) : state === "many" ? [...inputs, ...many] : inputs;
    const apps = sortApps(listed.map(deriveApp), locale);
    const entry = apps.find((app) => app.id === query.app);
    const details = entry && state !== "core-fail" && entry.coreKnows && !entry.neverStarted ? fixtureDetails(entry.id, entry.name) : null;
    const keys = entry ? keysFor(state, entry.id) : [];
    const view = query.view;
    const detail = (() => {
      if (!entry || !view) return null;
      if (view === "access")
        return {
          view,
          rule:
            entry.accessKind === "noGuests"
              ? "Alle außer Gästen"
              : entry.accessKind === "resources"
                ? "Ressourcenberechtigungen"
                : "Alle angemeldeten Personen",
          editor:
            entry.accessKind === "grants"
              ? { app: { id: entry.id, name: entry.name, access: { kind: "grants" as const } }, repair: true, initial: undefined }
              : null,
        } as const;
      if (view === "keys")
        return {
          view,
          keys: {
            app: { id: entry.id, name: entry.name },
            neverStarted: entry.neverStarted,
            initialKeys: state === "keys-error" || state === "keys-late" ? null : keys,
            initialRejection: rejectionFor(state, entry.id),
            people: { [ADMIN_ID]: "Alex Berger" },
            accountStatus: state === "keys-off" || state === "start-disabled" ? ("disabled" as const) : ("active" as const),
            tokens: {
              items: entry.neverStarted
                ? []
                : [
                    {
                      id: "55555555-5555-4555-8555-555555555555",
                      name: "host-override",
                      tokenPrefix: "cst_7f3k",
                      state: state === "keys-off" ? ("account_disabled" as const) : ("active" as const),
                      expiresAt: "2026-12-31T23:00:00.000Z",
                      lastUsedAt: "2026-10-27T10:00:00.000Z",
                    },
                  ],
              total: entry.neverStarted ? 0 : 1,
              hasNext: false,
            },
            docsHref: "/docs/en/operations/app-keys",
            timeZone: "Europe/Berlin",
          },
        } as const;
      if (view === "domains")
        return entry.id === "lager"
          ? ({
              view,
              domains: {
                app: { id: entry.id, name: entry.name },
                initial: state === "domains-error" ? null : state === "domains-empty" ? [] : domains,
                timeZone: "Europe/Berlin",
                serverNow: FIXTURE_NOW,
              },
            } as const)
          : null;
      if (view === "events") return details ? ({ view } as const) : null;
      if (view === "routes") {
        const traffic = entry.numbers[0]?.traffic;
        const down = state === "provider";
        return {
          view,
          window: query.window,
          tables: [
            {
              provider: down ? null : "Gateway",
              rows: entry.routes.map((prefix, index) => {
                const missing = entry.missingRoutes.find((route) => route.prefix === prefix);
                const share = [0.73, 0.25, 0.012, 0.008][index] ?? 0.01;
                return {
                  prefix,
                  requests: down || missing || !traffic ? null : Math.round(traffic.requests * share),
                  errors: down || missing || !traffic ? null : Math.round(traffic.errors * (index === 1 ? 0.6 : 0.4)),
                  router: missing ? ("missing" as const) : state === "router-unknown" ? ("unknown" as const) : ("active" as const),
                  owner: missing?.owner ?? null,
                };
              }),
            },
          ],
          failures: down ? ["Gateway"] : [],
          routerKnown: state !== "router-unknown",
          avgMs: down ? null : (traffic?.avgMs ?? null),
          telemetryHref: "/admin/observability/telemetry?app=" + entry.id,
          routesHref: "/admin/observability/gateway/routes",
        } as const;
      }
      if (view === "runtime")
        return {
          view,
          release: entry.release,
          build: "7f3c2a1",
          sync: entry.id === "grids" ? "6.3.2" : "6.4.0",
          baseUrl: `http://app-${entry.id}:3000`,
          heartbeatAt: new Date(FIXTURE_NOW - 8000).toISOString(),
          startedAt: "2026-10-27T08:14:00.000Z",
          issues:
            entry.id === "grids"
              ? [
                  {
                    severity: "warn" as const,
                    message:
                      "Sync-Version weicht ab: Grids nutzt 6.3.2, die anderen Apps 6.4.0. Aktualisiere Grids auf die Cloud-Version der anderen.",
                  },
                ]
              : [],
          instances: [
            { hostname: `app-${entry.id}-7c9d`, startedAt: "2026-10-27T08:14:00.000Z", via: "key" as const, keyName: "produktion-2026-10" },
            { hostname: `app-${entry.id}-k2p1`, startedAt: "2026-10-27T08:15:00.000Z", via: "unknown" as const, keyName: null },
          ],
          inRail: true,
          adminHref: entry.adminHref,
          capabilities: 4,
          capabilitiesHref: "/admin/observability/capabilities?app=" + entry.id,
        } as const;
      return {
        view,
        groups: [
          {
            provider: "Gateway",
            failedRequests:
              entry.id === "grids"
                ? [
                    ["12:58:12", "POST", "/api/grids/rows", 500],
                    ["12:41:03", "POST", "/api/grids/rows", 500],
                    ["12:12:47", "GET", "/api/grids/export", 504],
                    ["11:55:30", "PATCH", "/api/grids/rows", 500],
                    ["11:40:02", "POST", "/api/grids/rows", 500],
                  ].map(([time, method, path, status]) => ({
                    at: `2026-10-30T${time}.000Z`,
                    method: String(method),
                    path: String(path),
                    status: Number(status),
                  }))
                : [],
            total: entry.id === "grids" ? 18 : 0,
          },
        ],
        failures: [],
        telemetryHref: "/admin/observability/telemetry?app=" + entry.id,
        logsHref: "/admin/observability/logs",
      } as const;
    })();
    const props = {
      nav: adminNavFixture("/admin/apps", [
        { label: "Registrierte Apps", icon: "apps", href: "/admin/apps", nested: true, current: true },
        { label: "Navigation", icon: "layout-sidebar", href: "/admin/apps/navigation", nested: true },
      ]),
      data: {
        locale,
        dateConfig: { locale, timeZone: "Europe/Berlin" },
        now: FIXTURE_NOW,
        query,
        list:
          state === "failed"
            ? { state: "failed" }
            : {
                state: "ok",
                // "added": the open app was just added under "Add app" and is not in any list yet.
                apps: state === "empty" ? [] : state === "added" ? apps.filter((app) => app.id !== query.app) : apps,
                issues: state === "rejected" ? [{ key: "apps/maps", reason: "routes fehlt" }] : [],
                unchecked: 0,
                logsHref: "/admin/observability/logs",
              },
        app: entry
          ? {
              entry,
              details,
              revokedKeyName: keys.find((item) => item.status === "revoked")?.name ?? null,
              startKeyReady: keys.some((item) => item.status === "active" && item.keyId !== rejectionFor(state, entry.id)?.keyId),
              providerFailures: state === "provider" ? ["Gateway"] : [],
              keysSupported: entry.id !== "core",
              docs: {
                recover: "/docs/en/operations/app-keys#rotate-or-recover-a-key",
                migrate: "/docs/en/operations/app-keys#use-the-key-at-start",
              },
              accessRule: entry.accessKind === "noGuests" ? "Alle außer Gästen" : "Alle angemeldeten Personen",
              domains: entry.id !== "lager" ? null : state === "domains-error" ? "failed" : state === "domains-empty" ? [] : domains,
              appNames: new Map([
                ["contacts", "Kontakte"],
                ["files", "Dateien"],
                ["core", "Cloud"],
              ]),
            }
          : null,
        detail,
      },
    } satisfies Parameters<typeof AppsScreen>[0];
    const body = renderToString(() =>
      createComponent(AdminLayout, {
        c,
        ui: "v2",
        title: entry?.name ?? "Apps",
        get children() {
          return createComponent(AppsScreen, props);
        },
      }),
    );
    return c.html(
      `<!doctype html><html lang="${locale}" class="${theme}" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/public/fonts.css"><link rel="stylesheet" href="/public/tabler-icons.css"><style>${css}</style></head><body class="k2b-ui">${body}<script type="application/json" id="screen-props">${JSON.stringify(toJSON(props)).replaceAll("<", "\\u003c")}</script><script src="/fixture.js"></script></body></html>`,
    );
  });

  const api = async (request: Request, url: URL): Promise<Response> => {
    const state = (new URL(request.headers.get("referer") ?? "http://x/").searchParams.get("state") ?? "normal") as AdminAppsFixtureState;
    if (state === "slow") await Bun.sleep(1500);
    const listing = url.pathname.match(/^\/api\/admin\/apps\/([^/]+)\/listing$/);
    if (listing && request.method === "DELETE") {
      if (state === "core-fail") return Response.json({ code: "forget_failed" }, { status: 502 });
      removed.add(listing[1]!);
      return Response.json({ removed: true });
    }
    const status = url.pathname.match(/^\/api\/admin\/apps\/([^/]+)\/status$/);
    if (status) return Response.json({ traffic: "12.400 · 0,2 % Fehler · 48 ms", errors: "24 in 24 h", unavailable: false });
    const domainPath = url.pathname.match(/^\/api\/admin\/apps\/lager\/domains(?:\/([^/]+)(\/check)?)?$/);
    if (domainPath) {
      const host = domainPath[1] ? decodeURIComponent(domainPath[1]) : null;
      const fail = (status: number, code: string) => Response.json({ message: code, code }, { status });
      if (request.method === "GET" && !host) return state === "domains-error" ? fail(503, "unavailable") : Response.json({ domains });
      if (request.method === "POST" && !host) {
        const body = (await request.json()) as { host: string; redirectTo?: string };
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(body.host)) return fail(400, "APP_DOMAIN_INVALID_HOST");
        if (body.host === "mail.example.de" || domains.some((domain) => domain.host === body.host)) return fail(409, "APP_DOMAIN_ASSIGNED");
        const added = {
          host: body.host,
          redirectTo: body.redirectTo ?? null,
          createdAt: new Date(FIXTURE_NOW).toISOString(),
          active: true,
          status: null,
        };
        domains = [...domains, added];
        return Response.json(added, { status: 201 });
      }
      const target = domains.find((domain) => domain.host === host);
      if (!target) return fail(404, "APP_DOMAIN_NOT_FOUND");
      if (request.method === "PATCH") {
        const body = (await request.json()) as { redirectTo: string | null };
        if (state === "domains-partial" && host === "lager.example.de" && !partialFailed) {
          partialFailed = true;
          return fail(503, "unavailable");
        }
        if (body.redirectTo && domains.some((domain) => domain.redirectTo === host)) return fail(409, "APP_DOMAIN_REFERENCED");
        domains = domains.map((domain) => (domain.host === host ? { ...domain, redirectTo: body.redirectTo } : domain));
        return Response.json({ ...target, redirectTo: body.redirectTo });
      }
      if (request.method === "DELETE") {
        if (domains.some((domain) => domain.redirectTo === host)) return fail(409, "APP_DOMAIN_REFERENCED");
        domains = domains.filter((domain) => domain.host !== host);
        return Response.json({ deleted: true });
      }
      if (request.method === "POST" && domainPath[2]) return Response.json({ status: target.status });
    }
    const keyList = url.pathname.match(/^\/api\/admin\/apps\/([^/]+)\/keys$/);
    if (keyList && request.method === "GET") {
      if (state === "keys-error") return Response.json({ message: "unavailable" }, { status: 503 });
      return Response.json({
        installationId: "66666666-6666-4666-8666-666666666666",
        items: keysFor(state, keyList[1]!),
        lastRejectedStart: rejectionFor(state, keyList[1]!),
        page: 1,
        perPage: 100,
        total: 2,
        hasNext: false,
      });
    }
    if (keyList && request.method === "POST")
      return Response.json({
        keyId: "77777777-7777-4777-8777-777777777777",
        installationId: "66666666-6666-4666-8666-666666666666",
        fingerprint: "3f9ac21e77b05d14e8a2c6b09d31f7a4",
        status: "active",
        accountStatus: "active",
      });
    if (/^\/api\/admin\/apps\/[^/]+\/keys\/[^/]+$/.test(url.pathname) && request.method === "DELETE")
      return state === "revoke-fail" ? Response.json({ message: "Synthetic fixture: refused" }, { status: 500 }) : Response.json(null);
    if (/^\/api\/admin\/identity\/workloads\/[^/]+\/credentials$/.test(url.pathname) && request.method === "POST")
      return Response.json({ token: "cloud-credential-v1.fixture.0000000000000000000000000000000000000000" }, { status: 201 });
    if (/^\/api\/admin\/identity\/workloads\/[^/]+\/credentials$/.test(url.pathname) && request.method === "GET")
      return Response.json({ items: [], page: 1, perPage: 20, total: 0, hasNext: false });
    return Response.json({ message: "Synthetic fixture: not available" }, { status: 503 });
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    async fetch(request) {
      const refused = await checkFixtureSessionOrigin(request);
      if (refused) return refused;
      const url = new URL(request.url);
      const shellAsset = adminShellAsset(url.pathname);
      if (shellAsset) return shellAsset;
      if (url.pathname === "/fixture.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
      if (url.pathname.startsWith("/public/")) {
        const path = resolve(root, `.${url.pathname}`);
        return path.startsWith(`${publicDir}/`) ? new Response(Bun.file(path)) : new Response(null, { status: 404 });
      }
      if (url.pathname.startsWith("/api/")) return api(request, url);
      return pages.fetch(request);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/admin/apps`,
    reset() {
      removed = new Set();
      domains = fixtureDomains();
      partialFailed = false;
    },
    close() {
      server.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

if (import.meta.main) {
  const fixture = await adminAppsBrowserFixture({ port: Number(Bun.argv[2] ?? 0) });
  console.log(fixture.url);
}
