/** Synthetic admin and settings; the real AdminLayout, Base settings area, registry form islands and styles. No live services. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type CloudRuntime, DEFAULT_LINUX_IDENTITY_CONFIGURATION, type LinuxIdentityConfiguration, type User } from "@k2b/cloud/contracts";
import type { PosixCandidate } from "@k2b/cloud/services";
import { type Context, Hono } from "hono";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { checkFixtureSessionOrigin } from "../../../../../../../../scripts/fixtures/session-origin";
import { adminShellAsset, adminShellRuntime } from "../admin-v2.shell-fixture";
import type { SettingFieldDef } from "../settings/_components/setting-field";

/** States the captures and tests switch with `?state=`. */
export type BaseFixtureState = "normal" | "conflict" | "conflictgone" | "unreadable" | "savefail" | "legacy" | "testfail" | "worst";

/** Stored settings no app declares any more, worded as the server sends them. */
const legacyRows = [
  { key: "mail.old_relay_host", updatedAt: "2025-03-02T08:00:00.000Z", decryptable: true, updated: "02.03.2025, 09:00" },
  { key: "ai.retired_provider_secret", updatedAt: "2025-06-11T12:30:00.000Z", decryptable: false, updated: "11.06.2025, 14:30" },
];

const user: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "demo-admin",
  roles: ["admin", "user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Mia",
  sn: "Muster",
  displayName: "Mia Muster",
  mail: "mia.muster@example.test",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};

const entry = (
  group: string,
  key: string,
  kind: SettingFieldDef["kind"],
  value: unknown,
  extra: Partial<SettingFieldDef> = {},
): SettingFieldDef => ({
  key,
  label: key,
  description: "",
  kind,
  value,
  default: value,
  resetValue: value,
  valueSource: "custom",
  resetValueSource: "default",
  isCustom: true,
  unreadable: false,
  group,
  updatedAt: "2026-10-27T08:00:00.000Z",
  updatedBy: null,
  ...extra,
});

export const fixtureEntries = (state: BaseFixtureState): SettingFieldDef[] => [
  entry("app", "app.name", "string", "Beispiel Cloud", {
    label: "Name",
    description: "Shown in the browser tab, in mails and on the sign-in page.",
    updatedBy: { id: "u-ada", name: "Ada Renz" },
  }),
  // the defaults of a fresh installation: no reset, no change by a person
  entry("app", "app.logo", "image", "", { isCustom: false, valueSource: "default" }),
  entry("app", "app.favicon", "image", "", { isCustom: false, valueSource: "default" }),
  entry("app", "app.locale", "enum", "de", {
    label: "Language for new people",
    options: [
      { value: "de", label: "Deutsch" },
      { value: "en", label: "English" },
    ],
    isCustom: false,
    valueSource: "default",
  }),
  entry("app", "app.timezone", "timezone", "Europe/Berlin", {
    label: "Time zone",
    unreadable: state === "unreadable",
    valueSource: state === "unreadable" ? "default" : "custom",
    updatedAt: "2026-10-20T07:45:00.000Z",
    updatedBy: { id: "u-tom", name: "Tom Oswald" },
  }),
  entry("app", "app.url", "url", "https://cloud.example.org", {
    label: "Address",
    updatedAt: "2026-10-26T16:05:00.000Z",
    updatedBy: { id: "u-mira", name: "Mira Solberg" },
  }),
  entry("app", "app.home_path", "string", "/", { label: "Start page", isCustom: false, valueSource: "default" }),
  entry("app", "app.contact_email", "email", "it@example.org", { label: "Contact address" }),
  entry("app", "app.copyright", "string", "© 2026 Beispiel GmbH", {
    label: "Copyright",
    updatedAt: "2026-11-18T14:47:00.000Z",
    updatedBy: { id: "u-ada", name: "Ada Renz" },
  }),
  entry("app", "app.documentation_url", "url", "https://docs.example.org", { label: "Documentation website" }),
  entry("app", "app.cleanup_schedule", "cron", "0 3 * * *", { label: "Cleanup schedule", isCustom: false, valueSource: "default" }),
  entry("rsql", "rsql.url", "string", "http://rsql:8080", { label: "Datenbankserver für Apps" }),
  entry("rsql", "rsql.api_token", "secret", "", { label: "Datenbanktoken für Apps" }),
  entry("rsql", "rsql.allowed_targets", "string_list", ["rsql"], { label: "Erlaubte Datenbankziele für Apps" }),
  entry("cli", "cli.plugins.access", "enum", "full_users", {
    label: "Who may install cld plugins",
    options: [
      { value: "full_users", label: "Full accounts" },
      { value: "all_users", label: "All accounts, including guests" },
    ],
  }),
  entry("gotenberg", "gotenberg.url", "url", "http://gotenberg:3000", { label: "Gotenberg address" }),
  entry("gotenberg", "gotenberg.username", "string", "", { label: "User name", isCustom: false, valueSource: "default" }),
  entry("gotenberg", "gotenberg.password", "secret", "", { label: "Password", isCustom: false, valueSource: "default" }),
  entry("gotenberg", "gotenberg.timeout_ms", "number", 30000, {
    label: "Timeout (ms)",
    min: 1000,
    max: 120000,
    isCustom: false,
    valueSource: "default",
  }),
  entry("gotenberg", "gotenberg.max_html_bytes", "number", 5000000, {
    label: "Largest page (bytes)",
    isCustom: false,
    valueSource: "default",
  }),
  entry("gotenberg", "gotenberg.max_pdf_bytes", "number", 20000000, {
    label: "Largest PDF (bytes)",
    isCustom: false,
    valueSource: "default",
  }),
  entry("user", "user.category.guest.enabled", "boolean", false, { label: "Guest accounts" }),
  entry("user", "user.category.guest.visible", "boolean", true, { label: "Show guest sign-in", isCustom: false, valueSource: "default" }),
  entry("user", "user.category.login.enabled", "boolean", true, { label: "Login accounts", isCustom: false, valueSource: "default" }),
  entry("user", "user.category.login.label", "string", "Login", {
    label: "Name of the login option",
    isCustom: false,
    valueSource: "default",
  }),
  entry("user", "user.category.login.visible", "boolean", true, { label: "Show login sign-in", isCustom: false, valueSource: "default" }),
  entry("user", "user.category.freeipa.enabled", "boolean", true, { label: "FreeIPA accounts" }),
  entry("user", "user.category.freeipa.visible", "boolean", true, {
    label: "Show FreeIPA sign-in",
    isCustom: false,
    valueSource: "default",
  }),
  entry("user", "user.session.expiry_hours", "number", 24, { label: "Session length (hours)" }),
  entry("freeipa", "freeipa.enable", "boolean", true, { label: "Use FreeIPA" }),
  entry("freeipa", "freeipa.url", "url", "https://ipa.example.org", { label: "FreeIPA address" }),
  entry("freeipa", "freeipa.service_user", "string", "cloud-sync", { label: "Service user" }),
  entry("freeipa", "freeipa.service_password", "secret", "", { label: "Service password" }),
  entry("freeipa", "freeipa.admin_groups", "string_list", ["admins"], { label: "Administrator groups" }),
];

const linuxUser = (id: string, uid: string): PosixCandidate => ({
  id,
  uid,
  displayName: uid,
  provider: "local",
  profile: "user",
  state: "ready",
  identity: null,
});

const ui = new URL("../../../../../../../../packages/ui/", import.meta.url).pathname;
const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));

export async function baseAreaBrowserFixture(options: { port?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "core-base-area-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  const { AdminLayout } = await import("@k2b/cloud/ssr");
  const { default: BaseScreen } = await import("./BaseScreen");
  const { adminNavFixture } = await import("../admin-v2.fixture");
  const { cliSections, generalSections, pdfSections } = await import("./sections");
  const { SigninFormScreen, LinuxScreen } = await import("../signin/SigninScreen");
  const { linuxQuery, parseLinuxAddress } = await import("../signin/linux-query");
  const { freeipaSections, signinSections } = await import("../signin/sections");
  const { recentChanges } = await import("../_area/RecentChanges");
  const { formatDateTime } = await import("@k2b/cloud/shared");
  const worded = (locale: string) => (iso: string) => formatDateTime(iso, { locale, timeZone: "Europe/Berlin" });

  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "BaseArea.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-base-area-fixture",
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
  if (!bundle.success) throw new AggregateError(bundle.logs, "Could not compile the Base area islands");
  const script = await bundle.outputs[0]!.text();
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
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
    await Bun.file(resolve(import.meta.dir, "../../../../../../../../packages/ui/src/v2/v2.css")).text(),
  ].join("\n");
  const icons = await Bun.file(resolve(uiDist, "tabler.css")).text();
  const fontCss =
    (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "/fonts/") +
    icons.replace(/\.\/tabler-icons-[\w-]+\.woff2(\?[^)]*)?/, "/tabler-icons.woff2");
  const iconFile = resolve(uiDist, /tabler-icons-[\w-]+\.woff2/.exec(icons)![0]);

  let stored = fixtureEntries("normal");
  let saves = 0;
  let legacyDeletes = 0;
  const linuxStart = () => ({
    config: { ...DEFAULT_LINUX_IDENTITY_CONFIGURATION, enabled: true, rangeStart: 200000, rangeEnd: 299999 },
    items: [linuxUser("aaaaaaaa-1111-4111-8111-111111111111", "alice"), linuxUser("bbbbbbbb-2222-4222-8222-222222222222", "bob")],
    nextCursor: null,
  });
  let linux: { config: LinuxIdentityConfiguration & { unreadable?: boolean }; items: PosixCandidate[]; nextCursor: string | null } =
    linuxStart();
  const linuxRequests: string[] = [];
  // Whether FreeIPA determines administrators; a preview that changes once makes the switch ask again.
  const ADA = "aaaaaaaa-0000-4000-8000-00000000000a";
  const BERT = "bbbbbbbb-0000-4000-8000-00000000000b";
  const CORA = "cccccccc-0000-4000-8000-00000000000c";
  const names: Record<string, { uid: string; displayName: string }> = {
    [ADA]: { uid: "ada", displayName: "Ada Admin" },
    [BERT]: { uid: "bert", displayName: "Bert Basis" },
    [CORA]: { uid: "cora", displayName: "Cora Neu" },
  };
  let maySetAdmin = false;
  let previewChangesOnce = false;
  const sourcePuts: unknown[] = [];
  const preview = () => (previewChangesOnce ? { granted: [ADA], revoked: [BERT] } : { granted: [ADA, CORA], revoked: [BERT] });
  const adminSource = (url: URL) => ({
    sources: [
      { id: "core", maySetAdmin: false },
      { id: "freeipa", maySetAdmin: maySetAdmin || url.searchParams.get("sourceManagedAdmins") === "true" },
    ],
    protectedReports:
      url.searchParams.get("held") === "true"
        ? [{ id: BERT, source: "freeipa", uid: "bert", displayName: "Bert Basis", observedAt: "2026-12-01T08:00:00.000Z" }]
        : [],
    noneLeft: url.searchParams.get("noneLeft") === "true",
    upgradePending: url.searchParams.get("upgradePending") === "true",
  });
  let linuxGate: Promise<void> = Promise.resolve();
  type Variables = {
    runtime: CloudRuntime;
    user: User;
    settings: Record<string, unknown>;
    actor: undefined;
    panelConsent: undefined;
    railPreferences: undefined;
    announcements: undefined;
    page: { title?: string; theme: "light" | "dark" };
  };
  const pages = new Hono<{ Variables: Variables }>();
  pages.use("*", async (c, next) => {
    await next();
    c.header("Set-Cookie", "session_token=fixture-session; Path=/; HttpOnly; SameSite=Lax");
  });
  const render = (section: "general" | "pdf" | "cli", groups: string[]) => (c: Context<{ Variables: Variables }>) => {
    const url = new URL(c.req.url);
    const locale = url.searchParams.get("locale") === "en" ? "en" : "de";
    const state = (url.searchParams.get("state") ?? "normal") as BaseFixtureState;
    c.req.raw.headers.set("x-cloud-locale", locale);
    c.set("runtime", adminShellRuntime());
    c.set("user", user);
    c.set("settings", { app: { name: "Cloud", locale } });
    c.set("page", { title: "Base settings", theme: "light" });
    // break-ui: the longest realistic values of an installation, an unbreakable address and a person with a long name
    const worstValues: Record<string, unknown> = {
      "app.name": "Cloud der Werkstatt Nord-Ost GmbH & Co. KG – Verwaltung und Betrieb",
      "app.url": "https://cloud.werkstatt-nord-ost.northwind-industries-holdings.example.com",
      "app.contact_email": "bartholomew.fitzgerald@northwind-industries-holdings.example.com",
      "app.copyright": "© 2019–2026 Werkstatt Nord-Ost GmbH & Co. KG, Λογιστήριο, 東京支社",
      "app.documentation_url": "https://docs.werkstatt-nord-ost.northwind-industries-holdings.example.com/cloud/handbuch",
    };
    const entries = (state === "normal" ? stored : fixtureEntries(state === "worst" ? "normal" : state))
      .map((item) =>
        state === "worst" && item.key in worstValues
          ? { ...item, value: worstValues[item.key], updatedBy: { id: "u-a", name: "Aleksandra Wiśniewska-Kowalczyk" } }
          : item,
      )
      .filter((item) => groups.includes(item.group));
    const sections = section === "general" ? generalSections(locale) : section === "cli" ? cliSections(locale) : pdfSections(locale);
    const nav = adminNavFixture("/admin/base", [
      { label: "Allgemein", icon: "adjustments", href: "/admin/base", nested: true, current: section === "general" },
      { label: "PDF-Erstellung", icon: "file-type-pdf", href: "/admin/base/pdf", nested: true, current: section === "pdf" },
      { label: "CLI", icon: "terminal-2", href: "/admin/base/cli", nested: true, current: section === "cli" },
    ]);
    const legacy = section === "general" ? (state === "legacy" ? legacyRows : []) : undefined;
    const recent = recentChanges(entries, locale, worded(locale));
    const screen = { nav, section, groups, sections, entries, legacy, recent, documentationHref: "https://docs.example.org/en/docs/x" };
    const body = renderToString(() =>
      createComponent(AdminLayout, {
        c,
        ui: "v2",
        title: "Base settings",
        get children() {
          return createComponent(BaseScreen, screen);
        },
      }),
    );
    return c.html(
      `<!doctype html><html lang="${locale}" class="light" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fonts.css"><style>${css}</style></head><body class="k2b-ui">${body}<script type="application/json" id="screen-props" data-screen="base">${JSON.stringify(screen).replaceAll("<", "\\u003c")}</script><script src="/fixture.js"></script></body></html>`,
    );
  };
  const renderSignin = (section: "signin" | "freeipa", group: string) => (c: Context<{ Variables: Variables }>) => {
    const url = new URL(c.req.url);
    const locale = url.searchParams.get("locale") === "en" ? "en" : "de";
    c.req.raw.headers.set("x-cloud-locale", locale);
    c.set("runtime", adminShellRuntime());
    c.set("user", user);
    c.set("settings", { app: { name: "Cloud", locale } });
    c.set("page", { title: "Sign-in & security", theme: "light" });
    const sections = section === "signin" ? signinSections(locale) : freeipaSections(locale);
    const keys = new Set(sections.flatMap((item) => item.keys));
    const entries = stored.filter((item) => item.group === group && keys.has(item.key));
    const screen = {
      nav: adminNavFixture("/admin/signin"),
      section,
      sourceManagedAdmins: url.searchParams.get("sourceManagedAdmins") === "true",
      adminSource: section === "freeipa" ? adminSource(url) : undefined,
      groups: [group],
      sections,
      entries,
      recent: recentChanges(entries, locale, worded(locale)),
    };
    const body = renderToString(() =>
      createComponent(AdminLayout, {
        c,
        ui: "v2",
        title: "Sign-in & security",
        get children() {
          return createComponent(SigninFormScreen, screen);
        },
      }),
    );
    return c.html(
      `<!doctype html><html lang="${locale}" class="light" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fonts.css"><style>${css}</style></head><body class="k2b-ui">${body}<script type="application/json" id="screen-props" data-screen="signin">${JSON.stringify(screen).replaceAll("<", "\\u003c")}</script><script src="/fixture.js"></script></body></html>`,
    );
  };
  pages.get("/admin/signin/linux", (c) => {
    const url = new URL(c.req.url);
    const locale = url.searchParams.get("locale") === "en" ? "en" : "de";
    c.req.raw.headers.set("x-cloud-locale", locale);
    c.set("runtime", adminShellRuntime());
    c.set("user", user);
    c.set("settings", { app: { name: "Cloud", locale } });
    c.set("page", { title: "Linux", theme: "light" });
    if (url.searchParams.get("state") === "off") linux.config = { ...linux.config, enabled: false };
    if (url.searchParams.get("state") === "empty") linux.items = [];
    if (url.searchParams.get("state") === "pages") {
      linux.items = Array.from({ length: 50 }, (_, i) =>
        linuxUser("aaaaaaaa-1111-4111-8111-" + String(i + 1).padStart(12, "0"), "account" + (i + 1)),
      );
      linux.nextCursor = linux.items.at(-1)!.id;
    }
    const { state, after } = parseLinuxAddress(linuxQuery(locale), url.searchParams);
    const screen = {
      nav: adminNavFixture("/admin/signin"),
      linux: { initial: structuredClone(linux), state, after },
    };
    const body = renderToString(() =>
      createComponent(AdminLayout, {
        c,
        ui: "v2",
        title: "Linux",
        get children() {
          return createComponent(LinuxScreen, screen);
        },
      }),
    );
    return c.html(
      `<!doctype html><html lang="${locale}" class="light" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fonts.css"><style>${css}</style></head><body class="k2b-ui">${body}<script type="application/json" id="screen-props" data-screen="linux">${JSON.stringify(screen).replaceAll("<", "\\u003c")}</script><script src="/fixture.js"></script></body></html>`,
    );
  });
  pages.get("/admin/signin", renderSignin("signin", "user"));
  pages.get("/admin/signin/freeipa", renderSignin("freeipa", "freeipa"));
  pages.get("/admin/base", render("general", ["app", "rsql"]));
  pages.get("/admin/base/pdf", render("pdf", ["gotenberg"]));
  pages.get("/admin/base/cli", render("cli", ["cli"]));

  const stateOf = (request: Request) =>
    (new URL(request.headers.get("referer") ?? "http://x/").searchParams.get("state") ?? "normal") as BaseFixtureState;
  const api = async (request: Request, url: URL): Promise<Response> => {
    const state = stateOf(request);
    if (url.pathname === "/api/admin/core/settings/entries") {
      const group = url.searchParams.get("group");
      return Response.json({ items: stored.filter((item) => item.group === group) });
    }
    if (url.pathname === "/api/admin/core/settings" && request.method === "PUT") {
      const body = (await request.json()) as {
        updates: Record<string, unknown>;
        resets: string[];
        replaceUnreadable: string[];
        expectedUpdatedAt: Record<string, string | null>;
      };
      saves += 1;
      if (state === "savefail")
        return Response.json({ message: "Save failed", errors: { "app.name": "The name could not be saved." } }, { status: 500 });
      if (state === "conflict" && body.expectedUpdatedAt["app.name"] !== "2026-10-28T09:41:00.000Z")
        return Response.json(
          {
            code: "conflict",
            key: "app.name",
            current: "Andere Cloud",
            changedBy: { id: "22222222-2222-4222-8222-222222222222", name: "Mara Beispiel" },
            changedAt: "2026-10-28T09:41:00.000Z",
          },
          { status: 409 },
        );
      // Someone removed the stored name: the server reports the epoch, and only "no row" is the right version.
      if (state === "conflictgone" && body.expectedUpdatedAt["app.name"] !== null)
        return Response.json(
          { code: "conflict", key: "app.name", current: "Cloud", changedBy: null, changedAt: new Date(0).toISOString() },
          { status: 409 },
        );
      if (state === "unreadable" && "app.timezone" in body.updates && !body.replaceUnreadable.includes("app.timezone"))
        return Response.json(
          { message: "Not saved", errors: { "app.timezone": "Unreadable" }, code: "setting_unreadable" },
          { status: 409 },
        );
      stored = stored.map((item) =>
        item.key in body.updates
          ? {
              ...item,
              value: item.kind === "secret" ? "" : body.updates[item.key],
              isCustom: true,
              valueSource: "custom",
              updatedAt: "2026-10-28T10:00:00.000Z",
              unreadable: false,
            }
          : body.resets.includes(item.key)
            ? { ...item, value: item.resetValue, isCustom: false, valueSource: "default", updatedAt: null }
            : item,
      );
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/admin/core/settings/legacy" && request.method === "DELETE") {
      legacyDeletes += 1;
      return Response.json({ deleted: legacyRows.map((row) => row.key) });
    }
    if (url.pathname === "/api/admin/core/settings/legacy") return Response.json([]);
    if (url.pathname === "/api/admin/core/settings/cache") return Response.json({ success: true });
    if (url.pathname === "/api/admin/core/linux-identities") {
      linuxRequests.push(`GET ${url.search}`);
      if (linux.nextCursor && url.searchParams.get("after") === linux.nextCursor)
        return Response.json({
          config: linux.config,
          items: [linuxUser("bbbbbbbb-1111-4111-8111-000000000051", "account51")],
          nextCursor: null,
        });
      return Response.json(linux);
    }
    if (url.pathname === "/api/admin/core/linux-identities/configuration" && request.method === "PUT") {
      const body = (await request.json()) as { config: typeof linux.config; rangeReserved: boolean };
      linuxRequests.push(`PUT reserved=${body.rangeReserved}`);
      linux = { ...linux, config: body.config };
      return Response.json(body.config);
    }
    const prepared = /^\/api\/admin\/core\/linux-identities\/users\/([^/]+)$/.exec(url.pathname);
    if (prepared && request.method === "POST") {
      linuxRequests.push(`POST ${prepared[1]}`);
      await linuxGate;
      linux = {
        ...linux,
        items: linux.items.map((item) =>
          item.id === prepared[1]
            ? {
                ...item,
                state: "prepared" as const,
                identity: {
                  userId: item.id,
                  managedBy: "local" as const,
                  uidNumber: 200001,
                  primaryGidNumber: 200001,
                  homeDirectory: `/home/${item.uid}`,
                  loginShell: "/bin/bash",
                },
              }
            : item,
        ),
      };
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/admin/core/settings/account-sources")
      return Response.json(adminSource(new URL(request.headers.get("referer") ?? "http://x/")));
    if (url.pathname === "/api/admin/core/settings/account-sources/freeipa/preview") return Response.json(preview());
    if (url.pathname === "/api/admin/core/settings/account-sources/freeipa" && request.method === "PUT") {
      const body = (await request.json()) as { enabled: boolean; confirmed?: unknown };
      sourcePuts.push(body);
      if (body.enabled && previewChangesOnce) {
        previewChangesOnce = false;
        return Response.json(
          { code: "ADMIN_PREVIEW_CHANGED", message: "The administrator list changed. Review the current list before confirming." },
          { status: 409 },
        );
      }
      maySetAdmin = body.enabled;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/accounts/entities") {
      const ids = (url.searchParams.get("user_ids") ?? "").split(",").filter((id) => id in names);
      return Response.json({
        items: ids.map((id) => ({ kind: "user", user: { id, ...names[id] } })),
        pagination: { page: 1, perPage: ids.length, total: ids.length, totalPages: 1 },
      });
    }
    if (state === "testfail" && url.pathname.startsWith("/api/admin/core/settings/test-"))
      return Response.json({ message: "Gotenberg did not answer within 10 s (http://gotenberg:3000)." }, { status: 502 });
    if (url.pathname === "/api/admin/core/settings/test-freeipa") return Response.json({ ok: true });
    if (url.pathname === "/api/admin/core/settings/test-pdf") return Response.json({ bytes: 18234, contentType: "application/pdf" });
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
      if (url.pathname === "/fonts.css") return new Response(fontCss, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/tabler-icons.woff2") return new Response(Bun.file(iconFile));
      if (url.pathname.startsWith("/fonts/")) return new Response(Bun.file(resolve(uiDist, `.${url.pathname}`)));
      if (url.pathname.startsWith("/api/")) return api(request, url);
      return pages.fetch(request);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    saves: () => saves,
    legacyDeletes: () => legacyDeletes,
    linuxRequests,
    /** The bodies the administrator switch sent, oldest first. */
    sourcePuts,
    /** The next confirmation meets a list that changed since it was shown. */
    changePreviewOnce() {
      previewChangesOnce = true;
    },
    /** Holds account backfills until the returned release runs. */
    holdLinux() {
      let release = () => {};
      linuxGate = new Promise<void>((done) => (release = done));
      return () => {
        release();
        linuxGate = Promise.resolve();
      };
    },
    reset() {
      stored = fixtureEntries("normal");
      saves = 0;
      linux = linuxStart();
      linuxRequests.length = 0;
      maySetAdmin = false;
      previewChangesOnce = false;
      sourcePuts.length = 0;
    },
    close() {
      server.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

if (import.meta.main) {
  const fixture = await baseAreaBrowserFixture({ port: Number(Bun.argv[2] ?? 0) });
  console.log(fixture.url);
}
