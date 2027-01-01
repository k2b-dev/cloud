import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as cloud from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { DEFAULT_ACCOUNT_CATEGORY_POLICY } from "@k2b/cloud/contracts";
import { defaultRailPreferences } from "@k2b/cloud/contracts/rail-preferences";
import { defaultScreenPreferences } from "@k2b/cloud/contracts/screen-preferences";
import * as server from "@k2b/cloud/server";
import * as requestContext from "@k2b/cloud/server/request-context";
import * as services from "@k2b/cloud/services";
import * as approvalService from "@k2b/cloud/services/approvals";
import { railPreferences } from "@k2b/cloud/services/rail-preferences";
import { screenPreferences } from "@k2b/cloud/services/screen-preferences";
import * as sharedWorkstation from "@k2b/cloud/services/session/shared-workstation";
import { appAppearanceStyle } from "@k2b/cloud/ssr/app-appearance";
import { LocaleProvider } from "@k2b/ui";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { createComponent, type JSX } from "solid-js";
import { launchBrowser, settled } from "../../../../../../../packages/ui/test/browser";
import { plexPreloads } from "../../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { searchAccountSettings } from "./account-search";
import { ACCOUNT_SETTINGS } from "./account-settings";

// The account pages on v2 as the server renders them, before any island hydrates: the v2 rules (outline and measured
// layout), no loading state in the first picture, and what the address keeps. Only a real engine lays them out.
const root = mkdtempSync(join(tmpdir(), "core-account-pages-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

const cloudSsr = await import("@k2b/cloud/ssr");
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

// Core's canvas paint. The tests render the pages in a stand-in for the page shell without
// the rail and header, which have tests of their own, and measure what the pages put into it.
const CORE_CANVAS = appAppearanceStyle({
  accent: "#0284c7",
  background: { from: "#3b82f6", via: "#ffffff", to: "#60a5fa", angle: 135, strength: 20 },
});

const pages = {
  "/me": (await import("./page")).default,
  "/me/security": (await import("./security.page")).default,
  "/me/notifications": (await import("./notifications.page")).default,
  "/me/activity": (await import("./activity.page")).default,
} as const;
const { createPagesRouter } = await import("../create");
const fixture = await import("./account-pages.test-fixture");
type Path = keyof typeof pages;
const { buildFontAssets } = await import("../../../scripts/font-assets");
const { buildTablerIconAssets } = await import("../../../scripts/tabler-assets");
const publicDir = join(root, "public");
const origin = "https://cloud.example.test";

/** Invented demo account. */
const localUser: User = {
  id: "00000000-0000-4000-8000-000000000042",
  uid: "jbeispiel",
  roles: ["local", "user", "admin", "group-manager"],
  provider: "local",
  profile: "user",
  givenname: "Jonas",
  sn: "Beispiel",
  displayName: "Jonas Beispiel",
  mail: "jonas.beispiel@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: "2027-03-31T00:00:00.000Z",
  lastLoginLocal: null,
  memberofGroup: [
    "team-design",
    "team-events",
    "summer-party-2026",
    "projekt-umzug",
    "redaktion",
    "it-support",
    "fachschaft-informatik",
    "betriebsrat-wahl",
  ],
  memberofGroupIds: [],
  manages: ["team-events", "projekt-umzug", "redaktion"],
  managesGroupIds: [],
};
const now = "2026-09-30T10:00:00.000Z";

/** The same person as a FreeIPA account with a long name, which fills the profile actions. */
const ipaUser: User = {
  ...localUser,
  provider: "ipa",
  roles: ["user"],
  displayName: "Maximiliane Sonnenschein-Beispielhausen",
  ipa: {
    uidNumber: 10_042,
    phone: "+49 30 1234567",
    employeeType: null,
    mobile: null,
    address: { street: "Musterweg 1", postalCode: "10115", city: "Berlin", state: null },
    passwordExpires: null,
    lastLoginIpa: null,
    syncedAt: now,
    sshPublicKeys: [],
    sshFingerprints: [],
  },
};

/** Who is signed in and what the installation offers; each test starts from the local account. */
let user: User = localUser;
let freeIpaEnabled = false;
let requestsEnabled = false;
/** A FreeIPA account request that waits, or none. */
let pending: { id: string; createdAt: Date } | null = null;
/** The first page of the open approvals. */
let approvalsPage = fixture.openApprovals;
/** The apps that run; without the mobile app unless a test adds it. */
let runtimeApps = fixture.runtimeApps;

/** The browsers the account signed in with; null for a request without a sign-in in a browser. */
let signIns: services.BrowserSignIn[] | null = null;

/** The groups the directory read answers with, in no particular order, as the database gives them. */
let memberships: { id: string; name: string; label?: string }[] = [];
const named = (names: readonly string[]) => names.map((name, index) => ({ id: `group-${index}`, name }));

const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  setSystemTime(new Date(now));
  user = localUser;
  memberships = named([...localUser.memberofGroup, "inherited-fixture-team"]);
  freeIpaEnabled = false;
  requestsEnabled = false;
  pending = null;
  approvalsPage = fixture.openApprovals;
  runtimeApps = fixture.runtimeApps;
  signIns = fixture.browserSignIns;
  spies.push(
    spyOn(cloudSsr, "Layout").mockImplementation(((props: { c: Parameters<typeof server.getLocale>[0]; children: JSX.Element }) => {
      return createComponent(LocaleProvider, {
        locale: server.getLocale(props.c),
        get children() {
          return props.children;
        },
      });
    }) as never),
    spyOn(services, "readAccountCategoryPolicy").mockResolvedValue(DEFAULT_ACCOUNT_CATEGORY_POLICY),
    spyOn(services.coreSettings, "get").mockImplementation(
      async (key) =>
        (key === "app.name"
          ? "Cloud"
          : key === "app.url"
            ? origin
            : key === "freeipa.enable"
              ? freeIpaEnabled
              : key === "ai.openai_api_enabled"
                ? true
                : undefined) as never,
    ),
    spyOn(services.accountsAppService.accountRequest, "getPendingForUser").mockImplementation(async () => pending as never),
    spyOn(services.accountsAppService.accountRequest, "isEnabled").mockImplementation(async () => requestsEnabled),
    // the directory's groups, direct and inherited; the session's projection also holds an internal one
    spyOn(services.accountsAppService.user.group, "named").mockImplementation(async () => memberships),
    spyOn(services.serviceAccountCredentials, "listForDelegatedUser").mockResolvedValue(fixture.apiKeys),
    spyOn(services.webauthn, "listForUser").mockResolvedValue(fixture.passkeys(localUser.id)),
    spyOn(services.audit, "listSelfServiceActivity").mockResolvedValue({
      items: fixture.accountEvents,
      page: 1,
      perPage: 25,
      total: fixture.accountEvents.length,
      hasNext: false,
      outcomes: {
        denied: fixture.accountEvents.filter((entry) => entry.outcome === "denied").length,
        failed: fixture.accountEvents.filter((entry) => entry.outcome === "failed").length,
      },
    }),
    spyOn(services.notifications.user.preferences, "list").mockResolvedValue(fixture.notificationPreferences),
    // a page of the deliveries with the state the page asked for, as the service filters them
    spyOn(services.notifications.user.history, "list").mockImplementation(async ({ status }) => {
      const items = fixture.deliveries.filter((item) => status === undefined || item.status === status);
      const failed = fixture.deliveries.filter((item) => item.status === "failed").length;
      return { items, total: items.length, failed, page: 1, perPage: 25, totalPages: 1 };
    }),
    spyOn(services.notifications.user.quiet, "get").mockResolvedValue({
      doNotDisturbUntil: null,
      quietHours: { timeZone: "Europe/Berlin", periods: [{ days: [1, 2, 3, 4, 5], start: "22:00", end: "07:00" }] },
      state: { active: false, reason: null, until: null, nextStart: null },
    }),
    spyOn(services.appApproval, "config").mockResolvedValue({
      issuer: origin,
      appOrigin: "https://auth.example.test",
      enabled: true,
      adminPairing: false,
    }),
    spyOn(server, "loadPendingApprovals").mockImplementation(async () => approvalsPage),
    spyOn(approvalService, "countPending").mockImplementation(async () => ({
      total: approvalsPage.count + approvalsPage.elsewhere,
      apps: {},
    })),
    spyOn(services.appApproval, "listDevices").mockResolvedValue({ items: fixture.appDevices, nextCursor: null }),
    spyOn(server.auth.session, "getToken").mockReturnValue("demo-session" as never),
    spyOn(server.auth.session, "authenticateRequest").mockImplementation(async () => ({ user, data: { sid: "demo-session" } }) as never),
    spyOn(server.auth.session, "usesBrowserCookie").mockImplementation(() => signIns !== null),
    spyOn(server.auth, "browserSignIn").mockResolvedValue({ userId: localUser.id, sid: "demo-session", authEpoch: 1 }),
    spyOn(requestContext, "getGeoIp").mockReturnValue({
      ...requestContext.createGeoIp({ cityPath: "/none", asnPath: "/none" }),
      country: () => ({ country: null, available: true, attribution: requestContext.DBIP_ATTRIBUTION }),
    }),
    spyOn(services.knownBrowsers, "listBrowsers").mockImplementation(async () => signIns ?? []),
    // The page shell's own reads.
    spyOn(railPreferences, "get").mockResolvedValue(defaultRailPreferences()),
    spyOn(screenPreferences, "get").mockResolvedValue(defaultScreenPreferences()),
    spyOn(sharedWorkstation, "sharedWorkstationIdleSeconds").mockResolvedValue(600),
    spyOn(services.railShortcuts, "forUser").mockResolvedValue([]),
    spyOn(services.announcements.active, "forState").mockResolvedValue({
      banners: [],
      announcements: [],
      latestAnnouncementVersion: null,
    } as never),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  setSystemTime();
});

let browser: Browser;
let css: string;
/** The page template's two stylesheets, for pictures of the whole page in its shell. */
let pageCss: { app: string; global: string; v2: string };
beforeAll(async () => {
  // As the page template does: the layer order first, then Core's stylesheet, then the global one.
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  pageCss = { app: appCss!, global: globalCss!, v2: v2Css };
  if (shots) mkdirSync(shots, { recursive: true });
  await buildFontAssets(publicDir);
  await buildTablerIconAssets(publicDir);
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

/** The server-rendered content of one account page. */
const content = async (path: Path, locale: "en" | "de", query = "") => {
  const response = await request(path, locale, query);
  expect(response.status).toBe(200);
  return /<body[^>]*>([\s\S]*)<\/body>/.exec(await response.text())![1]!;
};
const request = (path: Path, locale: "en" | "de", query = "") =>
  new Hono()
    .use("*", async (c, next) => {
      c.set("user" as never, user as never);
      c.set("actor" as never, { kind: "user", user } as never);
      c.set("accessSubject" as never, { type: "user", userId: user.id } as never);
      c.set("credentialKind" as never, "session" as never);
      c.set("runtime" as never, { apps: runtimeApps } as never);
      await next();
    })
    .get(path, ...(pages[path] as (typeof pages)["/me"]))
    .request(`${origin}${path}${query}`, { headers: { Cookie: `cloud.locale=${locale}` } });

test("an unread devices result does not render a failed read", async () => {
  spyOn(server.auth.session, "getToken").mockReturnValue(null);
  const devices = spyOn(services.appApproval, "listDevices");
  devices.mockClear();
  const html = await content("/me/security", "en");
  expect(devices).not.toHaveBeenCalled();
  expect(html).not.toContain('data-k2-part="Failed"');
});

type View = { width: number; height: number; touch: boolean; name: string };
const desktop: View = { width: 1440, height: 900, touch: false, name: "1440" };
const tablet: View = { width: 1024, height: 768, touch: false, name: "1024" };
const phone: View = { width: 390, height: 844, touch: true, name: "390" };
const shots = process.env.CLOUD_ACCOUNT_SHOTS;

/**
 * A tab with the server-rendered page in the v2 scope that `Layout ui="v2"` gives it, before any island hydrates:
 * what a person sees first. The caller closes it.
 */
const open = async (view: View, path: Path, locale: "en" | "de", query = "") => {
  const tab = await browser.newPage({
    // JavaScript runs for the measurement only: the page has no island scripts, so it stays the server's picture.
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
  });
  const plex = plexPreloads(`${origin}/public/fonts/`);
  await tab.route(`${origin}/public/**`, (route) => plex.fulfill(route, join(root, new URL(route.request().url()).pathname)));
  await plex.show(
    tab,
    `${origin}/`,
    `<!doctype html><html lang="${locale}" class="light"><head><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `${plex.links}<link rel="stylesheet" href="${origin}/public/fonts.css"><link rel="stylesheet" href="${origin}/public/tabler-icons.css"><style>${css}</style>` +
      `<style>html,body{height:100%;margin:0}main{position:fixed;inset:0;display:flex}</style></head>` +
      `<body class="k2b-ui"><main class="layout-content-main k2-ui" data-k2-host-navigation style="${CORE_CANVAS}">${await content(path, locale, query)}</main></body></html>`,
  );
  await tab.evaluate(() => document.fonts.ready);
  return tab;
};

const screens: { path: Path; query?: string; name: string }[] = [
  { path: "/me", name: "profile" },
  { path: "/me/security", name: "security" },
  { path: "/me/security", query: "?view=keys", name: "keys" },
  { path: "/me/notifications", name: "notifications" },
  { path: "/me/activity", name: "activity-open" },
  { path: "/me/activity", query: "?kind=deliveries", name: "activity-deliveries" },
  { path: "/me/activity", query: "?kind=sign-ins", name: "activity-sign-ins" },
];

/** What a setting's place on its page looks like for a person who came from the search. */
const placeOf = async (tab: Page, id: string) => {
  await tab.evaluate((place) => {
    location.hash = "";
    location.hash = `#${place}`;
  }, id);
  await settled(tab);
  return tab.evaluate((place) => {
    const found = document.querySelectorAll(`[id="${place}"]`);
    const box = found[0]?.getBoundingClientRect();
    return {
      count: found.length,
      text: found[0]?.textContent ?? "",
      inView: !!box && box.height > 0 && box.top > -1 && box.top < innerHeight - 40 && box.left >= 0 && box.right <= innerWidth + 1,
    };
  }, id);
};

/** What the page marks as open, without the numbers beside it: the area in the navigation, then the tab if it has tabs. */
const opened = (tab: Page) =>
  tab.locator('main [aria-current="page"]').evaluateAll((marked) =>
    marked.map((entry) => {
      const name = entry.cloneNode(true) as Element;
      for (const count of name.querySelectorAll(".k2-ni-count, .k2-tab-count")) count.remove();
      return name.textContent?.trim();
    }),
  );

describe("the settings of the account in the Cloud search", () => {
  const people: { name: string; user: User; freeIpa?: boolean; requests?: boolean }[] = [
    { name: "FreeIPA account", user: ipaUser, freeIpa: true },
    { name: "local account", user: localUser, freeIpa: true, requests: true },
    { name: "guest", user: { ...localUser, roles: ["local", "guest"], profile: "guest" } },
  ];
  const seen = new Set<string>();
  for (const [index, person] of people.entries())
    test(`a ${person.name} finds every setting of the own pages, and each result opens at it`, async () => {
      user = person.user;
      freeIpaEnabled = person.freeIpa ?? false;
      requestsEnabled = person.requests ?? false;
      const apps = [...fixture.runtimeApps, { ...fixture.runtimeApps[0]!, id: "pwa", routes: ["/pwa"] }];
      runtimeApps = apps;
      spies.push(spyOn(cloud, "listApps").mockResolvedValue(apps as never), spyOn(services.pwaDevices, "list").mockResolvedValue([]));
      const findings: string[] = [];
      for (const [view, locale] of [
        [desktop, "de"],
        [phone, "en"],
      ] as const) {
        const items = await searchAccountSettings(
          {
            actor: {
              kind: "user",
              user,
              delegation: { kind: "invocation", callingAppId: "core", credentialKind: "session", invocationId: "test" },
            },
            origin: "http",
            via: null,
            locale,
          },
          { query: "", tags: ["profile"], limit: 31 },
        );
        const byPage = Map.groupBy(items, (item) => item.links[0]!.href.split("#")[0]!);
        for (const [address, settings] of byPage) {
          const { pathname, search } = new URL(address, origin);
          const tab = await open(view, pathname as Path, locale, search);
          try {
            const marked = await opened(tab);
            for (const { ref, title, context, links } of settings) {
              seen.add(ref.id);
              const id = new URL(links[0]!.href, origin).hash.slice(1);
              const say = (what: string) => findings.push(`${view.name} ${locale} ${title} (${links[0]!.href}): ${what}`);
              if (context?.split(" · ").at(-1) !== marked[0]) say(`${marked[0]} is open, not its page`);
              // without a place, the setting is the open area or the open tab itself: the others are named there as well
              if (!id) {
                if (marked.at(-1) !== title) say(`${marked.at(-1)} is open`);
                continue;
              }
              const place = await placeOf(tab, id);
              if (place.count !== 1) say(`its place stands ${place.count} times on the page`);
              else if (!place.text.toLowerCase().includes(title.toLowerCase())) say("its place does not name it");
              else if (!place.inView) say("its place is not in view");
            }
            // the other way round: a place the page shows this person is one the search finds
            const shown = await tab.evaluate(() =>
              [...document.querySelectorAll("section[id]")].filter((section) => section.checkVisibility()).map((section) => section.id),
            );
            const places = items
              .map((item) => new URL(item.links[0]!.href, origin))
              .filter((place) => place.pathname + place.search === address);
            for (const id of shown)
              if (!places.some((place) => place.hash === `#${id}`))
                findings.push(`${view.name} ${address}: the search finds nothing at #${id}`);
          } finally {
            await tab.close();
          }
        }
      }
      expect(findings).toEqual([]);
      if (index === people.length - 1) expect([...seen].sort()).toEqual(ACCOUNT_SETTINGS.map((setting) => setting.id).sort());
    }, 60_000);
});

describe("account pages on v2", () => {
  test("every page keeps the v2 rules at 1440, 1024 and 390 px, with no loading state in its first picture", async () => {
    const counts: string[] = [];
    const findings: string[] = [];
    for (const screen of screens)
      for (const view of [desktop, tablet, phone]) {
        const tab = await open(view, screen.path, "de", screen.query);
        try {
          const outline = await describeV2Page(tab, "main");
          if (outline.includes("Problems ("))
            findings.push(`${screen.name} ${view.name} outline:\n${outline.slice(outline.indexOf("Problems ("))}`);
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          for (const problem of layout.problems) findings.push(`${screen.name} ${view.name} layout: ${problem}`);
          // The server renders the data: the first picture has nothing that is still loading.
          const loading = await tab.locator('[data-k2-part="Loading"], [aria-busy="true"]').count();
          if (loading > 0) findings.push(`${screen.name} ${view.name}: ${loading} loading states in the first picture`);
          if (view === desktop) counts.push(`${screen.path}\t${await tab.evaluate(() => document.querySelectorAll("main *").length)}`);
          if (shots) await tab.screenshot({ path: join(shots, `${screen.name}-${view.name}.png`) });
        } finally {
          await tab.close();
        }
      }
    if (process.env.CLOUD_ACCOUNT_METRICS) console.log(`DOMCOUNT\n${counts.join("\n")}`);
    expect(findings).toEqual([]);
  }, 240_000);

  for (const view of [desktop, phone]) {
    test(`the recent sign-ins keep links and precise dates visible at ${view.name}px`, async () => {
      const tab = await open(view, "/me/security", "de");
      try {
        const events = tab.locator('[data-k2-part="Digest"][data-timeline] > [data-k2-part="Digest.Entry"][data-timeline]');
        const expected = fixture.accountEvents.slice(0, 3);
        const times = await events.locator("time").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime")));
        expect(times).toEqual(expected.map((entry) => entry.createdAt));
        expect(
          await events.evaluateAll((rows) => rows.every((row) => row.hasAttribute("data-connected") === !!row.nextElementSibling)),
        ).toBe(true);
        const links = await events.locator("a").evaluateAll((items) => items.map((item) => item.getAttribute("href")));
        expect(links).toEqual(expected.map((entry) => `/me/activity?kind=sign-ins&entry=${entry.id}`));
      } finally {
        await tab.close();
      }
    }, 60_000);

    test(`each entry of the activity says what, with what, its state and its time at ${view.name}px`, async () => {
      for (const { query, expected, problem } of [
        { query: "?kind=sign-ins", expected: fixture.accountEvents, problem: "Anmeldung mit Passkey" },
        { query: "?kind=deliveries", expected: fixture.deliveries, problem: "Raum für die Vollversammlung" },
      ]) {
        const tab = await open(view, "/me/activity", "de", query);
        try {
          const rows = tab.locator(view === desktop ? "main tbody tr:has(time)" : "main .k2-table-phone .k2-row").filter({ visible: true });
          const times = await rows.locator("time").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime")));
          expect(times).toEqual(expected.map((entry) => entry.createdAt));
          const links = await rows.locator("a").evaluateAll((items) => items.map((item) => item.getAttribute("href")));
          expect(links).toEqual(expected.map((entry) => `/me/activity${query}&entry=${entry.id}`));
          const text = await rows.filter({ hasText: problem }).innerText();
          // the state stands once, with where the entry came from
          expect(text.match(/Abgelehnt|Fehlgeschlagen/g)).toHaveLength(1);
          expect(text).toContain(query.includes("deliveries") ? "Spaces · Fällig" : "Unbekannter Sicherheitsschlüssel");
          expect(text).not.toContain("550 5.1.1");
          expect(await rows.getByRole("button").count()).toBe(0);
        } finally {
          await tab.close();
        }
      }
      const detail = await content("/me/activity", "de", `?kind=deliveries&entry=${fixture.deliveries[4]!.id}`);
      expect(detail).toContain("Der Zustelldienst hat einen Fehler gemeldet.");
      expect(detail).toContain('href="/app/spaces"');
      expect(detail).not.toContain("550 5.1.1");
    }, 60_000);
  }

  /** The section of the groups as the server sent it. */
  const groupSection = (html: string) => /<section[^>]*id="groups"[\s\S]*?<\/section>/.exec(html)![0];
  /** The names as assistive technology gets them: the items of the list in the region of the groups. */
  const groupNames = async (locale: "en" | "de") => {
    const tab = await open(desktop, "/me", locale);
    try {
      const region = tab.getByRole("region", { name: locale === "de" ? "Gruppen" : "Groups" });
      return await region.getByRole("list").getByRole("listitem").allInnerTexts();
    } finally {
      await tab.close();
    }
  };

  test("the profile names every group once, in the order of the person's language, with nothing to press", async () => {
    memberships = [
      { id: "1", name: "team-10" },
      { id: "2", name: "zentrale" },
      { id: "3", name: "Archiv" },
      { id: "4", name: "team-2" },
      { id: "5", name: "übersetzung" },
      { id: "6", name: "ubahn" },
      // a label somebody chose stands instead of the name, and a second group of the same name is a group of its own
      { id: "7", name: "old-name", label: "büro IT" },
      { id: "8", name: "zentrale" },
    ];
    // umlauts beside their vowel, capitals beside small letters, numbers by their value
    const german = ["Archiv", "büro IT", "Team-2", "Team-10", "Ubahn", "Übersetzung", "Zentrale", "Zentrale"];
    expect(await groupNames("de")).toEqual(german);
    const english = await content("/me", "en");
    expect(await groupNames("en")).toEqual(["Archiv", "büro IT", "team-2", "team-10", "ubahn", "übersetzung", "zentrale", "zentrale"]);
    const section = groupSection(english);
    expect(section).not.toContain("<a ");
    expect(section).not.toContain("<button");
    expect(section).not.toContain("data-icon");
    expect(section).not.toContain("<i ");
    expect(services.accountsAppService.user.group.named).toHaveBeenLastCalledWith({ userId: user.id });
    // an old address with the parameter of the former list shows the same
    expect(groupSection(await content("/me", "en", "?groups=all"))).toBe(section);
  });

  test("the profile takes the groups from the directory, not from the session, and says when there is none", async () => {
    user = { ...localUser, profile: "guest", memberofGroup: ["internal-fixture-group"] };
    memberships = [];
    const html = await content("/me", "en");
    expect(html).not.toContain("internal-fixture-group");
    expect(groupSection(html)).toContain("You are not a member of any groups yet.");
    memberships = [{ id: "1", name: "gartenteam" }];
    expect(await groupNames("en")).toEqual(["gartenteam"]);
  });

  test("the profile offers the FreeIPA request and shows a waiting one with its withdrawal", async () => {
    // not offered while the installation takes no requests
    expect(await content("/me", "en")).not.toContain('id="freeipa"');
    freeIpaEnabled = true;
    requestsEnabled = true;
    const offered = await content("/me", "en");
    expect(offered).toContain('id="freeipa"');
    expect(offered).toContain(">Request FreeIPA account<");
    // a waiting request stays withdrawable after new requests are turned off
    requestsEnabled = false;
    pending = { id: "00000000-0000-4000-8000-0000000000aa", createdAt: new Date("2026-09-28T08:00:00.000Z") };
    const waiting = await content("/me", "en");
    expect(waiting).toContain("Request pending since");
    expect(waiting).toContain(">Withdraw request<");
    expect(waiting).not.toContain(">Request FreeIPA account<");
  });

  test("every old address of the account leads to its new place with every parameter", async () => {
    // through Core's real pages router, where the catch-all must not answer first
    const app = createPagesRouter();
    const target = async (address: string) => {
      const response = await app.request(`${origin}${address}`);
      expect(response.status).toBe(302);
      return response.headers.get("Location");
    };
    expect(await target("/me/access?groups=all")).toBe("/me?groups=all#groups");
    expect(await target("/me/developer?create=api-key&reauthenticate=1")).toBe("/me/security?create=api-key&reauthenticate=1&view=keys");
    expect(await target("/me/app?pair=1")).toBe("/me/security?pair=1");
    expect(await target("/me/approvals?app=mail")).toBe("/me/activity?app=mail");
    expect(await target("/me/notifications/history?status=failed&page=2")).toBe("/me/activity?status=failed&page=2&kind=deliveries");
    expect(await target("/me/security/activity?activityDays=7")).toBe("/me/activity?activityDays=7&kind=sign-ins");
    // the security page itself still takes the old range of its activity
    const response = await request("/me/security", "en", "?activityDays=90&from=mail");
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/me/activity?activityDays=90&from=mail&kind=sign-ins");
  });

  test("the activity reads only the kind the address names, open approvals by default", async () => {
    await content("/me/activity", "en");
    expect(server.loadPendingApprovals).toHaveBeenCalledTimes(1);
    expect(services.notifications.user.history.list).not.toHaveBeenCalled();
    await content("/me/activity", "en", "?kind=sign-ins&activityDays=90");
    expect(services.audit.listSelfServiceActivity).toHaveBeenLastCalledWith(expect.objectContaining({ days: 90 }));
    await content("/me/activity", "en", "?kind=deliveries&status=failed");
    expect(services.notifications.user.history.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "failed", page: 1 }));
    expect(server.loadPendingApprovals).toHaveBeenCalledTimes(1);
    // the entries and the numbers beside them come from one read of each tab
    expect(services.audit.listSelfServiceActivity).toHaveBeenCalledTimes(1);
    expect(services.notifications.user.history.list).toHaveBeenCalledTimes(1);
  });

  test("only the chosen approval opens and a stale link cannot act on its replacement", async () => {
    const id = fixture.openApprovals.items[1]!.id;
    const detail = await content("/me/activity", "de", "?entry=" + id);
    expect(detail).toContain('href="/app/assistant?conversation=c2"');
    expect(detail).not.toContain('href="/app/assistant?conversation=c1"');
    const gone = await content("/me/activity", "de", "?entry=missing");
    expect(gone).toContain("Der Eintrag ist auf dieser Seite nicht mehr verfügbar.");
    expect(gone).not.toContain('href="/app/assistant?conversation=c1"');
    expect(gone).not.toContain('href="/app/assistant?conversation=c2"');
    const all = await content("/me/activity", "de", "?list=all");
    expect(all).toContain('href="/app/assistant?conversation=c1"');
    expect(all).toContain('href="/app/assistant?conversation=c2"');
  });

  test("activity links keep the app and search while the history groups deliveries by date", async () => {
    const match = await content("/me/activity", "de", "?app=mail&find=Einladung");
    expect(server.loadPendingApprovals).toHaveBeenLastCalledWith(expect.anything(), { app: "mail" });
    expect(match).toContain("app=mail&amp;entry=" + fixture.openApprovals.items[0]!.id + "&amp;find=Einladung");
    expect(match).not.toContain('href="/app/assistant?conversation=c2"');
    const history = await content("/me/activity", "de", "?kind=deliveries");
    expect(history).toContain("Heute");
    expect(history).toContain("Gestern");
    const keys = await content("/me/security", "en", "?view=keys");
    expect(keys).toContain("Laptop-Skripte");
    expect(services.webauthn.listForUser).not.toHaveBeenCalled();
    expect(services.audit.listSelfServiceActivity).not.toHaveBeenCalled();
  });

  test("the phone starts on the list and returns there from an explicit approval", async () => {
    const first = await open(phone, "/me/activity", "de");
    try {
      await first.locator('a[href*="entry="]').first().waitFor({ state: "visible" });
      await first.locator('a[href*="conversation=c1"]').waitFor({ state: "hidden" });
    } finally {
      await first.close();
    }
    const detail = await open(phone, "/me/activity", "de", "?entry=" + fixture.openApprovals.items[1]!.id);
    try {
      await detail.locator('a[href*="conversation=c2"]').waitFor({ state: "visible" });
      await detail.locator('a[href*="entry="]').first().waitFor({ state: "hidden" });
      expect(await detail.locator('a[href="/me/activity"]:visible').count()).toBeGreaterThan(0);
    } finally {
      await detail.close();
    }
  }, 30_000);

  test("21 open approvals: the bar counts none of one page's twenty, and the list names all 21 itself", async () => {
    const [first] = fixture.openApprovals.items;
    const items = Array.from({ length: 20 }, (_, index) => ({
      ...first!,
      id: `00000000-0000-4000-8000-${String(900 + index).padStart(12, "0")}`,
    }));
    approvalsPage = { items, nextCursor: "next", count: 21, elsewhere: 0 };
    const html = await content("/me/activity", "en");
    // the list keeps its count current while the person decides; a page of twenty never stands for all of them
    expect(html).toContain("21 open");
    expect(html).not.toMatch(/\b20 open/);
  });

  /** The rows of the browsers as the server sent them: title, facts, and the words at the end. */
  const browserRows = async (locale: "en" | "de") => {
    const tab = await open(desktop, "/me/security", locale);
    try {
      return await tab
        .locator("#session .k2-row")
        .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).innerText.split(/\n+/).map((line) => line.trim())));
    } finally {
      await tab.close();
    }
  };

  test("each browser says what Cloud knows about its sign-ins, in the person's language, and leaves out the rest", async () => {
    expect(await browserRows("en")).toEqual([
      [
        "Firefox on Linux",
        "This browser · Approximately Cologne, Germany · Latest sign-in on Sep 30, 2026, 06:02 · Sign-in method: Passkey · First sign-in on Jul 14, 2026, 09:20",
        "Active",
      ],
      ["Chrome on Windows", "Approximately Warsaw, Poland · Signed in on Sep 29, 2026, 01:12 · Sign-in method: Email code", "New"],
      ["Safari on iOS", "Approximately Germany · Latest sign-in on Sep 24, 2026, 17:40 · First sign-in on Aug 2, 2026, 07:05"],
      ["Browser on Windows", "Signed in on Sep 1, 2026, 10:00"],
      ["Unknown browser", "Approximately Basel · Signed in on Aug 30, 2026, 10:00"],
      ["Show all 7 browsers"],
    ]);
    const german = await browserRows("de");
    expect(german[0]![1]).toBe(
      "Dieser Browser · Ungefähr Cologne, Deutschland · Letzte Anmeldung am 30. Sept. 2026, 06:02 · Anmeldeweg: Passkey · Erste Anmeldung am 14. Juli 2026, 09:20",
    );
    expect(german[1]).toEqual([
      "Chrome auf Windows",
      "Ungefähr Warsaw, Polen · Angemeldet am 29. Sept. 2026, 01:12 · Anmeldeweg: E-Mail-Code",
      "Neu",
    ]);
    const html = await content("/me/security", "de");
    expect(html).toContain("Wo du dich in den letzten 90 Tagen angemeldet hast, nicht was gerade offen ist.");
    expect(html).toContain('href="https://db-ip.com"');
  }, 30_000);

  test("without its row this browser stands first, once; without a browser sign-in it stands there alone", async () => {
    signIns = fixture.browserSignIns.filter((entry) => !entry.current);
    const listed = await browserRows("en");
    expect(listed[0]).toEqual(["This browser", "Active"]);
    expect(listed.filter((row) => row.some((line) => line.startsWith("This browser")))).toHaveLength(1);
    expect(listed[1]![0]).toBe("Chrome on Windows");
    signIns = null;
    expect(await browserRows("en")).toEqual([["This browser", "Active"]]);
    const html = await content("/me/security", "en");
    for (const absent of ["Sign out everywhere else", "last 90 days", "db-ip.com"]) expect(html).not.toContain(absent);
    expect(services.knownBrowsers.listBrowsers).toHaveBeenCalledTimes(1);
  }, 30_000);

  test("no other page of the account reads the browsers", async () => {
    for (const screen of screens.filter((entry) => entry.name !== "security")) await content(screen.path, "en", screen.query);
    expect(services.knownBrowsers.listBrowsers).not.toHaveBeenCalled();
  });

  test("the account's areas and its activity are entries of the sidebar, each with its own address", async () => {
    const html = await content("/me/security", "en");
    for (const href of ["/me", "/me/notifications", "/me/activity", "/me/security?view=keys"]) expect(html).toContain(`href="${href}"`);
    // groups and the FreeIPA request are part of the profile
    expect(html).not.toContain(`href="/me/access"`);
    // the phones of the mobile app stand there only while the installation offers the app
    expect(html).not.toContain("Phones with the app");
  });

  test("every page starts with its own name as the first heading, without the person's picture in the head", async () => {
    // an expired account has no sign-in left, so no head says "Expired" about it
    user = { ...localUser, accountExpires: "2026-09-01T00:00:00.000Z" };
    const names = ["Profil", "Anmeldung und Geräte", "API-Schlüssel", "Benachrichtigungen", "Aktivität", "Aktivität", "Aktivität"];
    for (const [index, screen] of screens.entries())
      for (const view of [desktop, phone]) {
        const tab = await open(view, screen.path, "de", screen.query);
        try {
          const head = tab.locator('.k2-ws-main > [data-slot="head"]');
          expect(await tab.locator("h1, h2, h3").first().textContent()).toBe(names[index]!);
          expect(await head.getByRole("heading", { level: 1 }).textContent()).toBe(names[index]!);
          expect(await head.locator('[data-k2-part="Avatar"], .k2-av').count()).toBe(0);
          expect(await head.getByRole("button", { name: "Profilbild ändern" }).count()).toBe(0);
          await settled(tab);
          // one group: the entries of the sidebar follow each other without a gap
          const tops = await tab
            .locator(".k2-ws-side .k2-ni[href^='/me']")
            .evaluateAll((links) => links.map((link) => Math.round(link.getBoundingClientRect().top)));
          expect(new Set(tops.slice(1).map((top, at) => top - tops[at]!)).size).toBeLessThanOrEqual(1);
        } finally {
          await tab.close();
        }
      }
  }, 120_000);

  test("the content of every page starts at the same height, with or without a button in the head", async () => {
    for (const view of [desktop, phone]) {
      const tops: string[] = [];
      for (const screen of screens) {
        const tab = await open(view, screen.path, "de", screen.query);
        try {
          await settled(tab);
          const top = await tab.locator('.k2-ws-main [data-k2-part="Pane"]').first().boundingBox();
          tops.push(`${screen.name} ${Math.round(top!.y)}`);
        } finally {
          await tab.close();
        }
      }
      expect(tops).toEqual(tops.map((entry) => entry.replace(/\d+$/, tops[0]!.split(" ")[1]!)));
    }
  }, 120_000);

  test("the profile keeps the picture with its change, and the name as it is shown", async () => {
    const html = await content("/me", "en");
    expect(html).toContain("Change avatar");
    expect(html).toContain("Display name");
    expect(html).not.toContain(">Expired<");
  });

  test("the profile gives each provider only the edits available today", async () => {
    const local = await content("/me", "de");
    expect(local).toContain("Profil bearbeiten");
    expect(local).not.toContain("Dein Konto ist mit FreeIPA verbunden.");
    expect(local).toContain('id="screen"');
    expect(local).toContain('href="/me/activity?entry=' + fixture.openApprovals.items[0]!.id + '"');
    expect(local).toContain("Meldet dich hier nach 10 Minuten ohne Eingabe automatisch ab.");
    user = ipaUser;
    freeIpaEnabled = true;
    const ipa = await content("/me", "de");
    expect(ipa).toContain("Dein Konto ist mit FreeIPA verbunden.");
    expect(ipa).toContain("Profil bearbeiten");
    expect(ipa).toContain("Musterweg 1");
    expect(ipa).not.toContain('href="/app/freeipa');
    freeIpaEnabled = false;
    const disabled = await content("/me", "de");
    expect(disabled).toContain("FreeIPA ist derzeit deaktiviert.");
    expect(disabled).not.toContain("Profil bearbeiten");
    expect(disabled).toContain("Profilbild ändern");
  });
  test("the shared workstation switch is named by its setting, not by its state", async () => {
    const tab = await open(desktop, "/me", "de");
    try {
      const named = tab.getByRole("switch", { name: "Gemeinsam genutzter PC", exact: true });
      expect(await named.count()).toBe(1);
      expect(await tab.getByRole("switch", { name: /^(An|Aus)$/ }).count()).toBe(0);
    } finally {
      await tab.close();
    }
  }, 30_000);

  test("warn about the account expiry only when it is close; a far one is a fact of the first row", async () => {
    const tone = async (days: number) => {
      user = { ...localUser, accountExpires: new Date(Date.now() + days * 86_400_000).toISOString() };
      return /data-k2-part="Notice" data-tone="(\w+)"/.exec(await content("/me", "en"))?.[1];
    };
    expect(await tone(120)).toBeUndefined();
    expect(await content("/me", "en")).toContain("Account valid until");
    expect(await tone(10)).toBe("warn");
    expect(await tone(-1)).toBe("bad");
  }, 30_000);

  test("a FreeIPA account with a long name keeps its deeds inside the column at 320 px, in German", async () => {
    user = ipaUser;
    freeIpaEnabled = true;
    const tab = await open({ width: 320, height: 640, touch: true, name: "320" }, "/me", "de");
    try {
      expect(await describeV2Page(tab, "main")).not.toContain("Problems (");
      expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    } finally {
      await tab.close();
    }
  }, 30_000);
});

// break-ui: the realistic worst case of every value the account record and the activity render, through the same
// boundary as the sample data (the services), never a switch in the product.
const worstUser: User = {
  ...localUser,
  uid: "aleksandra.wisniewska-kowalczyk",
  givenname: "Aleksandra Maria",
  sn: "Wiśniewska-Kowalczyk von Hohenzollern-Sigmaringen",
  displayName: "Aleksandra Maria Wiśniewska-Kowalczyk von Hohenzollern-Sigmaringen",
  mail: "aleksandra.wisniewska-kowalczyk@northwind-industries-holdings.example.com",
  memberofGroup: Array.from({ length: 48 }, (_, index) => `fachschaft-informatik-arbeitsgruppe-barrierefreiheit-${index + 1}`),
  manages: ["fachschaft-informatik-arbeitsgruppe-barrierefreiheit-1", "j"],
  accountExpires: new Date(Date.parse(now) + 3 * 86_400_000).toISOString(),
};
const worstCase = () => {
  user = worstUser;
  // 60 groups, one of them a name of 120 characters without a space
  memberships = named([...worstUser.memberofGroup, `quartiersarbeit-${"nachbarschaftsgarten".repeat(6)}`.slice(0, 120), "J"]);
  memberships.push(...named(Array.from({ length: 10 }, (_, index) => `arbeitskreis-${index + 1}`)));
  spies.push(
    spyOn(services.webauthn, "listForUser").mockResolvedValue(
      Array.from({ length: 6 }, (_, index) => ({
        id: `00000000-0000-4000-8000-0000000002${String(index).padStart(2, "0")}`,
        userId: worstUser.id,
        name:
          index === 0
            ? "MacBook Pro 16″ (M3 Max) – Büro Raum 2.0.41, Schreibtisch am Fenster"
            : index === 1
              ? "J"
              : `YubiKey 5C NFC #${index}`,
        transports: ["usb", "nfc", "ble", "hybrid", "internal"],
        deviceType: "multiDevice" as const,
        backedUp: index % 2 === 0,
        createdAt: now,
        lastUsedAt: index === 1 ? null : now,
      })),
    ),
    spyOn(services.serviceAccountCredentials, "listForDelegatedUser").mockResolvedValue(
      Array.from({ length: 12 }, (_, index) => ({
        id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
        serviceAccountId: "00000000-0000-4000-8000-000000000102",
        name: index === 0 ? "Nightly export of the Fachschaft budget spreadsheet to the archive server (do not delete)" : `Skript ${index}`,
        kind: "api_token",
        status: "active",
        tokenPrefix: "cld_7f3a9c21",
        scopes: index % 2 ? ["ai:inference"] : [],
        expiresAt: index % 3 ? null : now,
        lastUsedAt: now,
        createdBy: null,
        createdAt: now,
        revokedAt: null,
        revokedBy: null,
      })) as never,
    ),
    spyOn(services.notifications.user.history, "list").mockResolvedValue({
      items: Array.from({ length: 25 }, (_, index) => ({
        id: `00000000-0000-4000-8000-0000000004${String(index).padStart(2, "0")}`,
        eventId: `00000000-0000-4000-8000-0000000005${String(index).padStart(2, "0")}`,
        definitionId: "core.account-expiry",
        appId: index % 2 ? "core" : "an-app-that-is-not-installed-any-more",
        label: "Ablauf des Kontos",
        title:
          index === 0
            ? "Dein Konto „aleksandra.wisniewska-kowalczyk“ läuft in 3 Tagen ab – verlängere es jetzt, damit du nichts verlierst"
            : "Erinnerung",
        targetHref: index % 3 ? "/me" : null,
        channel: index % 2 ? "email" : "browser",
        destinationLabel: "aleksandra.wisniewska-kowalczyk@northwind-industries-holdings.example.com",
        required: false,
        status: (["failed", "delivered", "suppressed", "deferred"] as const)[index % 4]!,
        attemptCount: 3,
        errorCode: index % 4 === 0 ? "provider_error" : null,
        errorMessage: index % 4 === 0 ? "550 5.1.1 The email account that you tried to reach does not exist." : null,
        createdAt: now,
        deliveredAt: null,
      })),
      total: 1284,
      failed: 321,
      page: 1,
      perPage: 25,
      totalPages: 52,
    }),
  );
};

describe("account pages with the worst case of their data", () => {
  test("long names, many groups, keys and deliveries keep the v2 rules at 1440 and 390 px", async () => {
    worstCase();
    const findings: string[] = [];
    for (const screen of [
      { path: "/me" as const, name: "worst-profile" },
      { path: "/me/security" as const, name: "worst-security" },
      { path: "/me/activity" as const, query: "?kind=deliveries", name: "worst-deliveries" },
    ])
      for (const view of [desktop, phone]) {
        const tab = await open(view, screen.path, "de", screen.query);
        try {
          const outline = await describeV2Page(tab, "main");
          if (outline.includes("Problems ("))
            findings.push(`${screen.name} ${view.name} outline:\n${outline.slice(outline.indexOf("Problems ("))}`);
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          for (const problem of layout.problems) findings.push(`${screen.name} ${view.name} layout: ${problem}`);
          const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          if (overflow > 0) findings.push(`${screen.name} ${view.name}: the page scrolls sideways by ${overflow} px`);
          if (shots) await tab.screenshot({ path: join(shots, `${screen.name}-${view.name}.png`) });
        } finally {
          await tab.close();
        }
      }
    expect(findings).toEqual([]);
  }, 120_000);
});

/** A stand-in for the installation's logo in the rail. */
const BRAND_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0f172a"/><text x="16" y="21" font-family="sans-serif" font-size="14" font-weight="700" fill="#fff" text-anchor="middle">C</text></svg>';

// Pictures for the design review: the whole page as the server sends it, in the Cloud shell (rail, header, tinted
// canvas), with the template's stylesheets and fonts and no island scripts. Only with CLOUD_ACCOUNT_SHOTS.
describe.if(Boolean(shots))("account pages in the Cloud shell", () => {
  test("pictures at 1440, 1024 and 390 px", async () => {
    // the real page template: the stand-in shell is the first spy of every test
    spies.shift()?.mockRestore();
    for (const screen of screens)
      for (const view of [desktop, tablet, phone]) {
        const response = await request(screen.path, "de", screen.query);
        const html = (await response.text()).replace("</head>", `<style>${pageCss.v2}</style></head>`);
        const tab = await browser.newPage({
          viewport: { width: view.width, height: view.height },
          deviceScaleFactor: 1,
          isMobile: view.touch,
          hasTouch: view.touch,
        });
        try {
          await tab.route(`${origin}/**`, (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === screen.path) return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
            if (path === "/public/core/app.css") return route.fulfill({ contentType: "text/css", body: pageCss.app });
            if (path === "/public/global.css") return route.fulfill({ contentType: "text/css", body: pageCss.global });
            if (path.startsWith("/branding/")) return route.fulfill({ contentType: "image/svg+xml", body: BRAND_MARK });
            if (path.startsWith("/public/")) return route.fulfill({ path: join(root, path) }).catch(() => route.fulfill({ status: 404 }));
            return route.fulfill({ status: 404, body: "" });
          });
          await tab.goto(`${origin}${screen.path}${screen.query ?? ""}`);
          await tab.evaluate(() => document.fonts.ready);
          await tab.screenshot({ path: join(shots!, `shell-${screen.name}-${view.name}.png`) });
        } finally {
          await tab.close();
        }
      }
  }, 240_000);

  test("review pictures of the profile's groups and FreeIPA request at 1440 and 390 px, scrolled to their section", async () => {
    spies.shift()?.mockRestore();
    // the old address of the groups leads to the profile's section
    const moved = await createPagesRouter().request(`${origin}/me/access?groups=all`);
    expect(moved.headers.get("Location")).toBe("/me?groups=all#groups");
    const scenes: { name: string; query?: string; hash: string; setup?: () => void }[] = [
      { name: "groups", hash: "#groups" },
      { name: "groups-from-access", query: "?groups=all", hash: "#groups" },
      { name: "groups-long", hash: "#groups", setup: worstCase },
      {
        name: "groups-none",
        hash: "#groups",
        setup: () => {
          memberships = [];
        },
      },
      {
        name: "freeipa-request",
        hash: "#freeipa",
        setup: () => {
          freeIpaEnabled = requestsEnabled = true;
        },
      },
      {
        name: "freeipa-pending",
        hash: "#freeipa",
        setup: () => {
          freeIpaEnabled = true;
          pending = { id: "00000000-0000-4000-8000-0000000000aa", createdAt: new Date("2026-09-28T08:00:00.000Z") };
        },
      },
    ];
    for (const scene of scenes)
      for (const view of [desktop, phone]) {
        freeIpaEnabled = requestsEnabled = false;
        pending = null;
        user = localUser;
        memberships = named([...localUser.memberofGroup, "inherited-fixture-team"]);
        scene.setup?.();
        const response = await request("/me", "de", scene.query);
        const html = (await response.text()).replace("</head>", `<style>${pageCss.v2}</style></head>`);
        const tab = await browser.newPage({
          viewport: { width: view.width, height: view.height },
          deviceScaleFactor: 1,
          isMobile: view.touch,
          hasTouch: view.touch,
        });
        try {
          await tab.route(`${origin}/**`, (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/me") return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
            if (path === "/public/core/app.css") return route.fulfill({ contentType: "text/css", body: pageCss.app });
            if (path === "/public/global.css") return route.fulfill({ contentType: "text/css", body: pageCss.global });
            if (path.startsWith("/branding/")) return route.fulfill({ contentType: "image/svg+xml", body: BRAND_MARK });
            if (path.startsWith("/public/")) return route.fulfill({ path: join(root, path) }).catch(() => route.fulfill({ status: 404 }));
            return route.fulfill({ status: 404, body: "" });
          });
          await tab.goto(`${origin}/me${scene.query ?? ""}${scene.hash}`);
          await settled(tab);
          // the address alone leads to the section: its head stands in view without scrolling by hand
          const section = tab.locator(scene.hash);
          const title = await section.getByRole("heading").first().boundingBox();
          expect(title).not.toBeNull();
          // Short profiles already fit the window. The full title must be visible even when the pane cannot scroll further.
          expect(title!.y).toBeGreaterThanOrEqual(0);
          expect(title!.y + title!.height).toBeLessThanOrEqual(view.height);
          expect(
            await section
              .getByRole("heading")
              .first()
              .evaluate((node) => {
                const box = node.getBoundingClientRect();
                return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
              }),
          ).toBe(true);
          await tab.screenshot({ path: join(shots!, `review-${scene.name}-${view.name}.png`) });
        } finally {
          await tab.close();
        }
      }
  }, 240_000);
});
