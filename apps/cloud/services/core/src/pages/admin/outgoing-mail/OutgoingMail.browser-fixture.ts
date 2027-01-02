/** Synthetic admin authority and mail data; the real AdminLayout, the v2 section screens and styles. No live services. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AdminMailApp, AdminMailProfile, AdminMailRecord, CloudRuntime, User } from "@k2b/cloud/contracts";
import tailwind from "bun-plugin-tailwind";
import { type Context, Hono } from "hono";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { plexPreloads } from "../../../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { adminShellAsset, adminShellRuntime } from "../admin-v2.shell-fixture";
import type { SettingFieldDef } from "../settings/_components/setting-field";

const profile = (key: string, name: string, extra: Partial<AdminMailProfile> = {}): AdminMailProfile => ({
  key,
  name,
  fromAddress: `${key}@example.test`,
  fromName: null,
  smtpHost: "smtp.example.test",
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: "cloud",
  hasPassword: true,
  pacePerMinute: 60,
  dailyRecipientLimit: null,
  maxAttachmentBytes: 15 * 1024 * 1024,
  imap: null,
  bounces: null,
  isDefault: false,
  revision: 3,
  createdAt: "2026-10-01T08:00:00.000Z",
  updatedAt: "2026-10-01T08:00:00.000Z",
  updatedBy: null,
  appCount: 2,
  usedLast24h: 312,
  ...extra,
});
const app = (appId: string, name: string, extra: Partial<AdminMailApp> = {}): AdminMailApp => ({
  appId,
  name,
  registered: true,
  declared: true,
  readDeclared: false,
  mode: "default",
  profiles: [],
  logApps: [],
  ...extra,
});
const record = (id: string, subject: string, extra: Partial<AdminMailRecord> = {}): AdminMailRecord => ({
  id,
  appId: "invoices",
  profile: "system",
  to: ["kunde@example.test"],
  subject,
  status: "sent",
  attempts: 1,
  createdAt: "2026-11-24T08:00:00.000Z",
  sentAt: "2026-11-24T08:00:05.000Z",
  failures: [],
  attachments: [],
  ...extra,
});

/** The starting data; each page load starts again from it. */
export const outgoingMailStart = () => ({
  profiles: [profile("system", "System", { isDefault: true }), profile("newsletter", "Newsletter", { fromName: "Rundbrief" })],
  apps: [
    app("backoffice", "Backoffice", {
      declared: false,
      readDeclared: true,
      logApps: ["invoices", "legacy-crm"],
      logContentApps: ["invoices"],
    }),
    app("invoices", "Invoices"),
    app("core", "Cloud"),
  ],
  messages: [
    record("aaaaaaaa-0000-4000-8000-000000000001", "Rechnung 2026-114", {
      sentBy: {
        person: { id: "dddddddd-0000-4000-8000-000000000001", name: "Anna Beispiel" },
        account: { id: "dddddddd-0000-4000-8000-000000000002", name: "Monatsabschluss" },
      },
    }),
    record("aaaaaaaa-0000-4000-8000-000000000002", "Mahnung 2026-099", {
      status: "queued",
      sentAt: undefined,
      batchId: "bbbbbbbb-0000-4000-8000-000000000001",
    }),
    record("aaaaaaaa-0000-4000-8000-000000000003", "Zustellung fehlgeschlagen", {
      appId: "backoffice",
      status: "failed",
      error: "550 mailbox unavailable",
    }),
  ],
  retention: { contentDays: 30, recordDays: 365 },
});

/**
 * The worst realistic data (break-ui): a long company profile with an unbreakable sender and relay host, a one-letter
 * profile, a failing bounce mailbox, long and emoji subjects, a mail to many recipients and a long refusal, in a log
 * of 60 entries.
 */
export const outgoingMailWorst = () => {
  const start = outgoingMailStart();
  const subjects = [
    "Ihre Rechnung RE-2026-000114 über 12.345.678,90 € für Wartungsarbeiten Werkstatt Nord-Ost, Halle 7",
    "🎉 Einladung: Jahresabschluss 2026",
    "Ö",
    "Λογαριασμός Νοεμβρίου",
  ];
  return {
    ...start,
    profiles: [
      ...start.profiles,
      profile("buchhaltung-werkstatt-nord-ost", "Rechnungsversand Buchhaltung Werkstatt Nord-Ost GmbH & Co. KG", {
        fromAddress: "bartholomew.fitzgerald@northwind-industries-holdings.example.com",
        fromName: "Buchhaltung Werkstatt Nord-Ost GmbH & Co. KG",
        smtpHost: "smtp-relay.eu-central-1.mailservice.northwind-industries-holdings.example.com",
        smtpPort: 587,
        dailyRecipientLimit: 1_000_000,
        bounces: { checkedAt: "2026-11-24T07:55:00.000Z", error: "open_failed" },
      }),
      profile("o", "Ö"),
    ],
    apps: [...start.apps, app("zeiterfassung-und-abwesenheitsplanung", "Zeiterfassung und Abwesenheitsplanung Werkstatt Nord-Ost")],
    messages: Array.from({ length: 60 }, (_, index) =>
      record(`cccccccc-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, subjects[index % subjects.length]!, {
        appId: index % 3 === 0 ? "zeiterfassung-und-abwesenheitsplanung" : "invoices",
        profile: index % 2 ? "buchhaltung-werkstatt-nord-ost" : "system",
        to:
          index === 1
            ? Array.from({ length: 48 }, (_, n) => `empfaenger.${n + 1}@northwind-industries-holdings.example.com`)
            : ["bartholomew.fitzgerald@northwind-industries-holdings.example.com"],
        status: index % 7 === 3 ? "failed" : index % 11 === 5 ? "bounced" : index % 5 === 4 ? "queued" : "sent",
        ...(index % 7 === 3
          ? {
              error:
                "554 5.7.1 Message rejected: sender address bartholomew.fitzgerald@northwind-industries-holdings.example.com is not authorized for this relay",
            }
          : {}),
      }),
    ),
  };
};

/** Email templates stored before Cloud checked them: one names a placeholder that its email does not know. */
export const BROKEN_PASSWORD_RESET = '<p>{{ APP_NAME }}</p><p><a href="{{ RESET_LNK }}">Choose a password</a></p>';
const storedTemplates = (): Record<string, string> => ({ "mail.password_reset": BROKEN_PASSWORD_RESET });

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

export async function outgoingMailBrowserFixture() {
  const root = mkdtempSync(join(tmpdir(), "core-outgoing-mail-v2-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  const { AdminLayout } = await import("@k2b/cloud/ssr");
  const { default: ProfilesScreen } = await import("./ProfilesScreen");
  const { default: AppsScreen } = await import("./AppsScreen");
  const { default: LogScreen } = await import("./LogScreen");
  const { default: TemplatesScreen } = await import("./TemplatesScreen");
  const { SETTINGS, SETTINGS_MAP, validateSettingInput } = await import("@k2b/cloud/services/settings/defaults");
  const { templateProblem, templateProblemMessage } = await import("@k2b/cloud/shared");
  const { logQuery, parseLogAddress } = await import("./log-query");
  const { adminNavFixture } = await import("../admin-v2.fixture");
  const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", `${ui}/`));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", `${ui}/`))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", `${ui}/`))).default;
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "OutgoingMail.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-outgoing-mail-fixture",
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
  if (!bundle.success) throw new AggregateError(bundle.logs, "Could not compile the outgoing mail screens");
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

  let data = outgoingMailStart();
  let templates = storedTemplates();
  const templateEntries = (locale: string): SettingFieldDef[] =>
    SETTINGS.flatMap((def) => {
      if (def.kind !== "template" || !def.key.startsWith("mail.")) return [];
      const value = templates[def.key] ?? def.default;
      const problem = templateProblem(String(value), def.templateVars);
      const entry: SettingFieldDef = {
        key: def.key,
        label: def.label ?? def.key,
        description: def.description ?? "",
        kind: "template",
        value,
        default: def.default,
        resetValue: def.default,
        valueSource: def.key in templates ? "custom" : "default",
        resetValueSource: "default",
        isCustom: def.key in templates,
        unreadable: false,
        templateProblem: problem ? templateProblemMessage(problem, locale) : undefined,
        group: "mail",
        templateVars: def.templateVars,
        updatedAt: null,
      };
      return [entry];
    });
  const requests: { method: string; path: string; body: unknown }[] = [];
  type Variables = {
    runtime: CloudRuntime;
    user: User;
    settings: Record<string, unknown>;
    actor: undefined;
    panelConsent: undefined;
    railPreferences: undefined;
    announcements: undefined;
    page: { title?: string; theme: "light" };
  };
  const pages = new Hono<{ Variables: Variables }>();
  /** The page as the server sends it: the real AdminLayout around one section screen, its props for the harness. */
  const respond = (c: Context<{ Variables: Variables }>, screen: string, props: object, view: () => JSX.Element) => {
    const body = renderToString(() =>
      createComponent(AdminLayout, {
        c,
        ui: "v2",
        title: "Outgoing mail",
        get children() {
          return view();
        },
      }),
    );
    return c.html(
      `<!doctype html><html lang="${localeOf(c)}" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${plexPreloads("/public/fonts/").links}<link rel="stylesheet" href="/public/fonts.css"><link rel="stylesheet" href="/public/tabler-icons.css"><style>${css}</style></head><body class="k2b-ui">${body}<script type="application/json" id="screen-props" data-screen="${screen}">${JSON.stringify(props).replaceAll("<", "\\u003c")}</script><script src="/fixture.js"></script></body></html>`,
    );
  };
  const localeOf = (c: Context<{ Variables: Variables }>) => (new URL(c.req.url).searchParams.get("locale") === "en" ? "en" : "de");
  pages.use("*", async (c, next) => {
    if (c.req.query("state") === "worst") data = outgoingMailWorst();
    const locale = localeOf(c);
    c.req.raw.headers.set("x-cloud-locale", locale);
    c.set("runtime", adminShellRuntime());
    c.set("user", user);
    c.set("settings", { app: { name: "Cloud", locale } });
    c.set("page", { title: "Outgoing mail", theme: "light" });
    await next();
  });
  // The sections of Outgoing mail under their entry in the admin bar, as the real pages pass them.
  const nav = (current: string) =>
    adminNavFixture("/admin/outgoing-mail", [
      { label: "Absenderprofile", icon: "mail-cog", href: "/admin/outgoing-mail", nested: true, current: current === "profiles" },
      { label: "Apps", icon: "apps", href: "/admin/outgoing-mail/apps", nested: true, current: current === "apps" },
      { label: "Versandprotokoll", icon: "list-search", href: "/admin/outgoing-mail/log", nested: true, current: current === "log" },
      {
        label: "E-Mail-Vorlagen",
        icon: "template",
        href: "/admin/outgoing-mail/templates",
        nested: true,
        current: current === "templates",
      },
    ]);
  pages.get("/admin/outgoing-mail", (c) => {
    const props = {
      nav: nav("profiles"),
      profiles: data.profiles.map((item) => ({
        ...item,
        bounceText: item.bounces?.error ? "Bounce mailbox could not be opened" : "Bounce check off",
        bounceFailed: Boolean(item.bounces?.error),
      })),
      open: c.req.query("profile") ?? null,
    };
    return respond(c, "profiles", props, () => createComponent(ProfilesScreen, props));
  });
  pages.get("/admin/outgoing-mail/apps", (c) => {
    const props = { nav: nav("apps"), profiles: data.profiles, apps: data.apps, open: c.req.query("app") ?? null };
    return respond(c, "apps", props, () => createComponent(AppsScreen, props));
  });
  pages.get("/admin/outgoing-mail/log", (c) => {
    const apps = data.apps.map((item) => ({ appId: item.appId, name: item.name }));
    const params = new URL(c.req.url).searchParams;
    params.delete("locale");
    const address = parseLogAddress(logQuery(localeOf(c), apps), params);
    const props = {
      nav: nav("log"),
      apps,
      state: address.state,
      page: {
        items: data.messages,
        page: 1,
        perPage: 25,
        total: data.messages.length,
        hasNext: c.req.query("more") === "1",
        nextCursor: c.req.query("more") === "1" ? "next-page" : undefined,
      },
      retention: data.retention,
      message: data.messages.find((item) => item.id === address.message) ?? null,
      timeZone: "Europe/Berlin",
    };
    return respond(c, "log", props, () => createComponent(LogScreen, props));
  });

  pages.get("/admin/outgoing-mail/templates", (c) => {
    const entries = templateEntries(localeOf(c));
    const props = { nav: nav("templates"), sections: [{ title: "", keys: entries.map((entry) => entry.key) }], entries };
    return respond(c, "templates", props, () => createComponent(TemplatesScreen, props));
  });

  // The settings API refuses and words a template with the check that the real one uses.
  const pageLocale = (c: Context) => (c.req.header("referer")?.includes("locale=de") ? "de" : "en");
  const settingsApi = new Hono().basePath("/api/admin/core/settings");
  settingsApi.get("/entries", (c) => c.json({ items: templateEntries(pageLocale(c)) }));
  settingsApi.put("/", async (c) => {
    const body = (await c.req.json()) as { updates: Record<string, unknown> };
    requests.push({ method: "PUT", path: c.req.path, body });
    const locale = pageLocale(c);
    const errors: Record<string, string> = {};
    for (const [key, value] of Object.entries(body.updates)) {
      const checked = validateSettingInput(SETTINGS_MAP.get(key)!, value, locale);
      if (checked.ok) templates[key] = String(checked.value);
      else errors[key] = checked.error;
    }
    if (Object.keys(errors).length > 0) return c.json({ message: locale === "de" ? "Ungültige Werte." : "Invalid values.", errors }, 400);
    return c.body(null, 204);
  });

  const api = new Hono().basePath("/api/admin/core/outgoing-mail");
  api.use(async (c, next) => {
    requests.push({
      method: c.req.method,
      path: c.req.path,
      body:
        c.req.method === "GET"
          ? undefined
          : await c.req.raw
              .clone()
              .json()
              .catch(() => undefined),
    });
    await next();
  });
  api.put("/profiles/:key", async (c) => {
    const body = (await c.req.json()) as Partial<AdminMailProfile>;
    if (body.name === "Fehler") return c.json({ code: "revision_conflict", message: "conflict" }, 409);
    const key = c.req.param("key");
    const known = data.profiles.find((item) => item.key === key);
    const next = { ...(known ?? profile(key, body.name ?? key)), ...body, key, revision: (known?.revision ?? 0) + 1 } as AdminMailProfile;
    data = { ...data, profiles: known ? data.profiles.map((item) => (item.key === key ? next : item)) : [...data.profiles, next] };
    return c.json(next);
  });
  api.post("/profiles/:key/test", (c) => c.json({ ok: true }));
  api.post("/profiles/:key/default", (c) => {
    data = { ...data, profiles: data.profiles.map((item) => ({ ...item, isDefault: item.key === c.req.param("key") })) };
    return c.json({ ok: true });
  });
  api.delete("/profiles/:key", (c) => {
    data = { ...data, profiles: data.profiles.filter((item) => item.key !== c.req.param("key")) };
    return c.json({ ok: true });
  });
  api.put("/apps/:appId", (c) => c.json({ ok: true }));
  // A refused log grant answers with the only code the server has for it.
  api.put("/apps/:appId/log-access", (c) =>
    c.req.param("appId") === "backoffice" ? c.json({ code: "bad_input", message: "Synthetic rejection" }, 400) : c.json({ ok: true }),
  );
  // The page after the address's "more=1" first page: older mail, and the end of the log.
  api.get("/messages", (c) =>
    c.req.query("cursor") === "next-page"
      ? c.json({
          items: Array.from({ length: 30 }, (_, index) =>
            record(`dddddddd-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, `Ältere Rechnung ${index + 1}`),
          ),
        })
      : c.json({ items: data.messages.filter((item) => !c.req.query("app") || item.appId === c.req.query("app")) }),
  );
  api.get("/messages/:id/content", (c) => c.json({ purged: false, text: "Guten Tag, anbei Ihre Rechnung.", html: null }));
  api.post("/messages/:id/cancel", (c) => {
    const id = c.req.param("id");
    data = { ...data, messages: data.messages.map((item) => (item.id === id ? { ...item, status: "cancelled" as const } : item)) };
    return c.json(data.messages.find((item) => item.id === id));
  });
  api.put("/retention", async (c) => {
    const body = (await c.req.json()) as { contentDays?: number; recordDays?: number };
    data = { ...data, retention: { ...data.retention, ...body } };
    return c.json(data.retention);
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const shellAsset = adminShellAsset(url.pathname);
      if (shellAsset) return shellAsset;
      if (url.pathname === "/fixture.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
      if (url.pathname.startsWith("/public/")) {
        const path = resolve(root, `.${url.pathname}`);
        return path.startsWith(`${publicDir}/`) ? new Response(Bun.file(path)) : new Response(null, { status: 404 });
      }
      if (url.pathname.startsWith("/api/admin/core/outgoing-mail")) return api.fetch(request);
      if (url.pathname.startsWith("/api/admin/core/settings")) return settingsApi.fetch(request);
      if (url.pathname.startsWith("/api/")) return Response.json({ message: "Synthetic fixture: service unavailable" }, { status: 503 });
      return pages.fetch(request);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    /** A sign-in mail that waits and one that was sent, both without content for anybody. */
    addAccessMail() {
      const mail = { appId: "core", to: ["mia.muster@example.test"], carriesAccess: true };
      data = {
        ...data,
        messages: [
          record("eeeeeeee-0000-4000-8000-000000000001", "Anmeldecode für Cloud", {
            ...mail,
            status: "queued",
            attempts: 0,
            sentAt: undefined,
          }),
          record("eeeeeeee-0000-4000-8000-000000000002", "Anmeldecode für Cloud", {
            ...mail,
            response: "250 2.0.0",
            contentPurgedAt: "2026-11-24T08:00:05.000Z",
          }),
          ...data.messages,
        ],
      };
    },
    reset() {
      data = outgoingMailStart();
      templates = storedTemplates();
      requests.length = 0;
    },
    close() {
      server.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
