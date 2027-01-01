import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, readThroughRows, settled } from "../../../../../../../packages/ui/test/browser";
import "../../../../../../../packages/ui/test/solid-ssr-preload";
import type { AccountDirectoryEntry } from "@k2b/cloud/contracts";
import { parseUsersAddress, USERS_PER_PAGE, usersQuery } from "./query";
import { FIXTURE_ACCOUNTS, FIXTURE_GROUPS, fixtureDirectory, fixtureGroupItems, fixtureSample } from "./users-screen.fixture";

// An administrator filters, sorts and groups the account list on v2: people and service accounts in one list. The
// address holds it all, so reload and back show the same rows. The test stands in for the server: the page and the
// accounts API answer from the same invented sample (the demo, the break-ui worst case, 1,284 accounts, or none).
const root = mkdtempSync(join(tmpdir(), "accounts-users-screen-browser-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_USERS_SCREEN_SHOTS;
const query = usersQuery("de");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "UsersScreen.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-users-screen-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Users screen harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean; name: string };
const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };
const narrow: View = { width: 1024, height: 768, touch: false, name: "1024" };
const phone: View = { width: 390, height: 844, touch: true, name: "390" };

type Sample = "demo" | "worst" | "huge" | "empty";
const page = (failed: boolean, sample: Sample = "demo", locale: "de" | "en" = "de") =>
  `<!doctype html><html lang="${locale}" class="light" data-failed="${failed}" data-sample="${sample}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

type Seen = { pages: string[]; api: string[]; created: unknown[] };

const open = async (view: View, address: string, options: { failed?: boolean; sample?: Sample; locale?: "de" | "en" } = {}) => {
  const sample = fixtureSample(options.sample);
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const seen: Seen = { pages: [], api: [], created: [] };
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app/accounts/groups") return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(false) });
    if (url.pathname === "/app/accounts/users") {
      seen.pages.push(url.search);
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: page(Boolean(options.failed), options.sample, options.locale),
      });
    }
    if (url.pathname === "/api/accounts/accounts") {
      seen.api.push(url.search);
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const matching = fixtureDirectory(parseUsersAddress(query, url.searchParams).state, sample);
      const accounts = matching.slice((pageNumber - 1) * USERS_PER_PAGE, pageNumber * USERS_PER_PAGE);
      const total_pages = Math.max(1, Math.ceil(matching.length / USERS_PER_PAGE));
      return route.fulfill({
        json: {
          accounts,
          pagination: {
            page: pageNumber,
            per_page: USERS_PER_PAGE,
            total: matching.length,
            total_pages,
            has_next: pageNumber < total_pages,
          },
        },
      });
    }
    if (url.pathname.startsWith("/api/accounts/users/") && url.pathname.endsWith("/avatar"))
      return route.fulfill({ status: 404, json: {} });
    if (url.pathname === "/api/accounts/groups" && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { name: string; provider: "ipa" | "local"; description?: string };
      seen.created.push(body);
      const group = { id: "33333333-3333-4333-8333-000000000099", name: body.name, provider: body.provider };
      return route.fulfill({
        status: 201,
        json: { ...group, description: body.description ?? null, gidnumber: null, personalOwner: null },
      });
    }
    if (url.pathname === "/api/accounts/action-notice") return route.fulfill({ json: { failed: false, notice: null } });
    if (url.pathname === "/api/accounts/groups") {
      const ids = url.searchParams.get("ids")?.split(",");
      const items = fixtureGroupItems(url.searchParams.get("search") ?? "").filter((item) => !ids || ids.includes(item.value));
      return route.fulfill({ json: { groups: items.map((item) => ({ id: item.value, name: item.label })) } });
    }
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, seen };
};

/** Read every window of a short sample, including repeated names and sticky headings in their original positions. */
const readRows = async (tab: Page, headings: boolean) => {
  const rows = await readThroughRows(
    tab.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)"),
    (tr, headings) => {
      if (tr.hasAttribute("data-group") !== headings) return undefined;
      const cell = headings ? tr : tr.querySelector("td:first-child [data-k2-part=Text]");
      return cell ? (cell.textContent ?? "") : undefined;
    },
    headings,
  );
  return [...rows.values()].filter((name) => name !== undefined);
};
const names = (tab: Page) => readRows(tab, false);
const groupHeads = (tab: Page) => readRows(tab, true);
const waitForRows = (tab: Page, count: number) =>
  tab.locator(`[data-k2-part=Table] table[aria-rowcount="${count + 1}"]:not([aria-busy])`).waitFor();
/** Another order of the same rows changes no count, so wait for the row that comes first in it. */
const waitForFirst = (tab: Page, name: string | undefined) =>
  tab.waitForFunction(
    (name) => document.querySelector("[data-k2-part=Table] tbody tr td:first-child [data-k2-part=Text]")?.textContent === name,
    name,
  );
const nameOf = (entry: AccountDirectoryEntry) => (entry.kind === "person" ? entry.displayName || entry.mail || entry.uid : entry.name);
const expectedNames = (address: string) =>
  fixtureDirectory(parseUsersAddress(query, new URLSearchParams(address)).state)
    .slice(0, USERS_PER_PAGE)
    .map(nameOf);

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `accounts-users-v2-${name}.png`) });
};

const expectClean = async (tab: Page) => {
  // a row under the pointer shows its hover frame; the rules judge the resting page
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  // the whole outline names each problem when one is found
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
};

describe("the account list on v2", () => {
  test("an empty search resets in the same visit and an account tab adds just one visit", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/users?q=zzznichtvorhanden");
    try {
      const visits = await tab.evaluate(() => history.length);
      const reset = tab.locator('.k2-state:has(> .k2-ill[data-name="search"])').getByRole("link", { name: "Filter zurücksetzen" });
      expect(await reset.getAttribute("href")).toBe("/app/accounts/users");
      await reset.press("Enter");
      await tab.waitForURL((url) => !url.search);
      expect(await names(tab)).toEqual(expectedNames(""));
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      const organization = tab.locator('.k2-tab[href*="view=service-accounts"]:visible');
      await organization.press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("view") === "service-accounts");
      const address = new URL(tab.url()).search;
      expect(await names(tab)).toEqual(expectedNames(address));
      expect(await tab.evaluate(() => history.length)).toBe(visits + 1);
      await tab.goBack();
      await waitForRows(tab, expectedNames("").length);
      expect(await names(tab)).toEqual(expectedNames(""));
      expect(seen.pages).toHaveLength(1);
      expect(seen.api).toHaveLength(3);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the list reads every row right after Back, while it still goes to the place it was last seen at", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/users");
    try {
      await tab.locator('.k2-tab[href*="view=service-accounts"]:visible').press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("view") === "service-accounts");
      // slow frames hold open the moment in which the list still returns to its place and undoes the reader's scroll
      await tab.evaluate(() => {
        const frame = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (done) => window.setTimeout(() => frame(done), 100);
      });
      await tab.goBack();
      await waitForRows(tab, expectedNames("").length);
      expect(await names(tab)).toEqual(expectedNames(""));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("sorting keeps the current rows, header and focus until the new order arrives", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/users?status=active");
    const release = Promise.withResolvers<void>();
    try {
      const request = tab.waitForRequest((req) => req.url().includes("/api/accounts/accounts?") && req.url().includes("sort=login.desc"));
      await tab.route("**/api/accounts/accounts?*", async (route) => {
        await release.promise;
        if (!tab.isClosed()) await route.fallback();
      });
      const heading = tab.getByRole("columnheader", { name: /Zuletzt aktiv/ });
      const link = heading.getByRole("link");
      const before = await names(tab);
      const after = expectedNames("status=active&sort=login.desc");
      expect(before).not.toEqual(after);
      const y = await heading.evaluate((node) => node.getBoundingClientRect().top);
      const sorted = tab.locator("th[aria-sort]");
      const confirmed = await sorted.innerText();
      await link.press("Enter");
      await request;
      await heading.locator('a[aria-busy="true"][data-sorting]').waitFor();
      await settled(tab);
      expect(await sorted.innerText()).toBe(confirmed);
      expect(await names(tab)).toEqual(before);
      expect(await link.evaluate((node) => document.activeElement === node)).toBe(true);
      expect(await heading.evaluate((node) => node.getBoundingClientRect().top)).toBe(y);
      expect(new URL(tab.url()).search).toBe("?status=active");
      release.resolve();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("sort") === "login.desc");
      expect(await names(tab)).toEqual(after);
      expect(await heading.getAttribute("aria-sort")).toBe("descending");
      expect(await link.getAttribute("aria-busy")).toBeNull();
      expect(await link.evaluate((node) => document.activeElement === node)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      release.resolve();
      await context.close();
    }
  }, 60_000);

  test("a filter writes the address, a reload shows the same rows, and Back returns to the list before", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/users");
    try {
      expect(await names(tab)).toEqual(expectedNames(""));
      const initialVisits = await tab.evaluate(() => history.length);
      expect(await tab.locator("[data-k2-part=FilterBar]").getAttribute("data-statements")).toBe("below");
      // Add "Status ist Aktiv" through the funnel.
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: /Status/ }).click();
      await tab.getByRole("option", { name: /Aktiv/ }).click();
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("status") === "active");
      await waitForRows(tab, expectedNames("status=active").length);
      expect(await names(tab)).toEqual(expectedNames("status=active"));
      expect(seen.api.at(-1)).toContain("status=active");
      expect(await tab.evaluate(() => history.length)).toBe(initialVisits);

      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      // The sortable header is also a link for opening the sorted view in another tab.
      const lastActive = tab.getByRole("columnheader", { name: /Zuletzt aktiv/ });
      const link = lastActive.getByRole("link");
      expect(await link.getAttribute("href")).toContain("sort=login.desc");
      await link.focus();
      await tab.keyboard.press("Enter");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("sort") === "login.desc");
      await waitForFirst(tab, expectedNames("status=active&sort=login.desc")[0]);
      expect(await lastActive.getAttribute("aria-sort")).toBe("descending");
      expect(await link.getAttribute("href")).toContain("sort=login.asc");
      const sorted = await names(tab);
      expect(sorted).toEqual(expectedNames("status=active&sort=login.desc"));

      // a reload of the written address shows the same rows, from the page alone
      await tab.reload();
      await settled(tab);
      expect(await names(tab)).toEqual(sorted);
      expect(seen.pages.at(-1)).toBe("?status=active&sort=login.desc");

      // Back returns to the previous visit, with its filter and original sort.
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("sort"));
      await waitForFirst(tab, expectedNames("status=active")[0]);
      expect(await names(tab)).toEqual(expectedNames("status=active"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("grouped by group, a person stands in each of their groups and the status row says so", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/users?status=active");
    try {
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      await tab.getByRole("button", { name: /Keine Gruppen/ }).click();
      await tab.getByRole("menuitemradio", { name: "Gruppe", exact: true }).click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("group") === "member-of");
      await tab.locator("[data-k2-part=Table] tbody tr[data-group]").first().waitFor();
      const heads = await groupHeads(tab);
      expect(heads.map((head) => head.replace(/\d+$/, ""))).toEqual([
        "Aushilfen",
        "Büro",
        "Geschäftsführung",
        "Lager",
        "Verkauf",
        "Werkstatt",
        // service accounts and the second account of Jonas have no group
        "Ohne Gruppe",
      ]);
      // Milan Horvat (Geschäftsführung, Verkauf) and Petra Lindqvist (Verkauf, Werkstatt) stand twice
      const shown = await names(tab);
      expect(shown.filter((name) => name === "Milan Horvat")).toHaveLength(2);
      expect(shown.filter((name) => name === "Petra Lindqvist")).toHaveLength(2);
      const several = fixtureDirectory(parseUsersAddress(query, new URLSearchParams("status=active")).state).filter(
        (entry) => entry.kind === "person" && entry.groups.length > 1,
      ).length;
      expect(await tab.locator("[data-status-row]").textContent()).toContain(`${several} davon in mehreren Gruppen`);
      await shoot(tab, "grouped-light-1440");
      await expectClean(tab);
      // grouping only arranges the loaded rows: Back takes it away without loading the rows again
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("group"));
      expect(await tab.locator("[data-k2-part=Table] tbody tr[data-group]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a group filter names its group on the first picture and searches groups through the lookup", async () => {
    const { context, tab, errors } = await open(wide, `/app/accounts/users?member-of=${FIXTURE_GROUPS.sales.id}`);
    try {
      expect(await tab.locator(".k2-fbar-flow .k2-stmt-b").allTextContents()).toEqual(["Gruppe ist Verkauf"]);
      expect(await names(tab)).toEqual(expectedNames(`member-of=${FIXTURE_GROUPS.sales.id}`));
      await tab.locator(".k2-stmt-b").first().click();
      await tab.getByRole("searchbox", { name: /Gruppe/ }).fill("lag");
      // "Lager" already stands in the list before the search; press it once the matches for "lag" have replaced the
      // list, not while the lookup renders them (a WebKit run pressed the outgoing entry)
      await tab.getByText("Treffer für „lag“").waitFor();
      await tab.getByRole("option", { name: /Lager/ }).click();
      await tab.waitForFunction(
        (ids) => new URL(location.href).searchParams.get("member-of") === ids,
        [FIXTURE_GROUPS.sales.id, FIXTURE_GROUPS.store.id].join(","),
      );
      await tab.keyboard.press("Escape");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("keeps the v2 rules at 1440, 1024 and 390 px; on the phone rows are two lines ending in their status", async () => {
    const address = "/app/accounts/users?status=active&group=member-of";
    for (const view of [wide, narrow, phone]) {
      const { context, tab, errors } = await open(view, address);
      try {
        await expectClean(tab);
        await shoot(tab, `grouped-light-${view.name}`);
        if (view === phone) {
          // the phone list: names with their role and groups, the status chip at the end
          await tab
            .locator(".k2-pane > .k2-scroll")
            .last()
            .evaluate((el) => {
              el.scrollTop = el.scrollHeight;
            });
          const first = tab.locator("[data-k2-part=Table] li, [data-k2-part=Row]").filter({ hasText: "Petra Lindqvist" }).first();
          await first.waitFor();
          expect(await first.textContent()).toContain("Aktiv");
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    const plain = await open(wide, "/app/accounts/users");
    try {
      await shoot(plain.tab, "all-light-1440");
      expect(await names(plain.tab)).toHaveLength(FIXTURE_ACCOUNTS.length);
    } finally {
      await plain.context.close();
    }
  }, 60_000);

  test("the kind filter narrows to accounts of the organization, its address survives a reload, and Back returns to every account", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/users");
    try {
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: /Art/ }).click();
      await tab.getByRole("option", { name: /Dienstkonto der Organisation/ }).click();
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("kind") === "organization");
      await waitForRows(tab, expectedNames("kind=organization").length);
      expect(await names(tab)).toEqual([
        "Angebotsentwurf",
        "Festplaner",
        "Inventur-Assistent",
        "Nachbestellung",
        "Posteingang sortieren",
        "Rechnungsexport",
        "Wochenbericht",
      ]);
      expect(seen.api.at(-1)).toContain("kind=organization");
      // its row opens its record
      const first = tab.locator("[data-k2-part=Table] tbody tr td:first-child a").first();
      expect(await first.getAttribute("href")).toBe("/app/accounts/users/0b2f5c7e-0000-4000-8000-000000000009?list=kind%3Dorganization");
      await tab.reload();
      await settled(tab);
      expect(await names(tab)).toEqual([
        "Angebotsentwurf",
        "Festplaner",
        "Inventur-Assistent",
        "Nachbestellung",
        "Posteingang sortieren",
        "Rechnungsexport",
        "Wochenbericht",
      ]);
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("kind"));
      await waitForRows(tab, FIXTURE_ACCOUNTS.length);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a person-only filter leaves service accounts out, and their view says how to make one when there is none", async () => {
    const people = await open(wide, "/app/accounts/users?passkey=no");
    try {
      const shown = await names(people.tab);
      expect(shown).toEqual(expectedNames("passkey=no"));
      expect(shown).not.toContain("Wochenbericht");
      expect(people.errors).toEqual([]);
    } finally {
      await people.context.close();
    }
    // a service account of an object names the object, and its row opens its record
    const keys = await open(wide, "/app/accounts/users?kind=object");
    try {
      expect(await names(keys.tab)).toEqual(["Formular Auftrag annehmen", "Import Buchhaltung", "Kalender-Abo Werkstatt"]);
      const link = keys.tab.locator("[data-k2-part=Table] tbody tr td:first-child a").first();
      expect(await link.getAttribute("href")).toBe("/app/accounts/users/0b2f5c7e-0000-4000-8000-000000000010?list=kind%3Dobject");
      expect(await keys.tab.locator("[data-k2-part=Table] tbody").textContent()).toContain("grids:form · auftrag-annehmen");
      expect(keys.errors).toEqual([]);
    } finally {
      await keys.context.close();
    }
    const empty = await open(wide, "/app/accounts/users?view=service-accounts&kind=organization", { sample: "empty" });
    try {
      expect(await empty.tab.locator("#root").textContent()).toContain("cld admin service-accounts create");
      await expectClean(empty.tab);
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.context.close();
    }
  }, 60_000);

  test("the duplicate address view groups accounts by their shared address and keeps it in the address", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/users");
    try {
      await tab.getByRole("link", { name: "Doppelte E-Mail" }).click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("duplicate") === "yes");
      await tab.locator("[data-k2-part=Table] tbody tr[data-group]").first().waitFor();
      expect((await groupHeads(tab)).map((head) => head.replace(/\d+$/, ""))).toEqual(["j.hartwig@solberg-kramer.example"]);
      expect(await names(tab)).toEqual(["Jonas Hartwig", "Jonas Hartwig"]);
      expect(await tab.locator("[data-status-row]").textContent()).toContain("1 Adresse mit mehreren Konten");
      await shoot(tab, "duplicates-light-1440");
      await expectClean(tab);
      // a row opens the person's page, where the account can be deleted
      const href = await tab.locator("[data-k2-part=Table] tbody tr:not([data-group]) td:first-child a").first().getAttribute("href");
      expect(href).toStartWith("/app/accounts/users/22222222-2222-4222-8222-");
      await tab.reload();
      await settled(tab);
      expect(await names(tab)).toEqual(["Jonas Hartwig", "Jonas Hartwig"]);
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("duplicate"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the worst case (break-ui) keeps the v2 rules at 1440, 1024 and 390 px, every name readable in its row", async () => {
    for (const view of [wide, narrow, phone]) {
      const { context, tab, errors } = await open(view, "/app/accounts/users", { sample: "worst" });
      try {
        await expectClean(tab);
        await shoot(tab, "worst-light-" + view.name);
        const text = (await tab.locator("#root").textContent()) ?? "";
        // a person without a name or address is named by the account name; an emoji name and markup stay plain text
        expect(text).toContain("svc-scanner");
        expect(text).toContain("🦊 Fox");
        expect(text).toContain("<script>alert(1)</script> &amp; **fett**");
        if (view !== phone) {
          // twelve groups: three faces and "+9" lead the cell, so the cut names never hide how many there are
          const groups = tab.locator("[data-k2-part=Table] tbody tr").filter({ hasText: "Waldenburg" }).locator("td").nth(3);
          const chip = groups.locator('[data-k2-part="Avatar.Stack"]');
          expect(await chip.textContent()).toContain("+9");
          await settled(tab);
          const cell = await groups.boundingBox();
          const mark = await chip.boundingBox();
          expect(mark!.x + mark!.width).toBeLessThanOrEqual(cell!.x + cell!.width);
        }
        expect(text).not.toContain("undefined");
        expect(text).not.toContain("NaN");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("the state of an account that waits for its app is readable in full at every width, in both languages", async () => {
    for (const [locale, words] of [
      ["en", "Waiting for its app"],
      ["de", "Wartet auf die App"],
    ] as const)
      for (const address of ["/app/accounts/users", "/app/accounts/users?kind=object"])
        for (const view of [wide, narrow, phone]) {
          const { context, tab, errors } = await open(view, address, { sample: "worst", locale });
          try {
            const chip = tab.locator(".k2-chip:visible").filter({ hasText: words }).first();
            await chip.scrollIntoViewIfNeeded();
            const cut = await chip.locator(".k2-chip-text").evaluate((text) => {
              const range = document.createRange();
              range.selectNodeContents(text);
              const written = range.getBoundingClientRect().right;
              // the words end inside every box around them, up to the row
              const boxes: number[] = [];
              for (let box: Element | null = text; box && !box.matches("tr, li, [data-k2-part=Row]"); box = box.parentElement)
                boxes.push(box.getBoundingClientRect().right);
              return written - Math.min(...boxes);
            });
            expect(cut, `${words} at ${view.name} px, ${address}`).toBeLessThanOrEqual(0.5);
            await shoot(tab, `waiting-${locale}${address.includes("object") ? "-keys" : ""}-${view.name}`);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
  }, 60_000);

  test("an old page link loads from its offset, a new search starts at the top and Back restores the directory", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/users?sort=name.desc&page=2", { sample: "huge" });
    try {
      const expected = fixtureDirectory(parseUsersAddress(query, new URLSearchParams("sort=name.desc")).state, fixtureSample("huge"));
      expect(await tab.getByRole("link", { name: "Vom Anfang anzeigen" }).getAttribute("href")).toBe("/app/accounts/users?sort=name.desc");
      expect(await tab.locator('tr[data-virtual-index="0"]').textContent()).toContain(nameOf(expected[USERS_PER_PAGE]!));
      // The jump back to the first page shares the scrollport with the table.
      const view = tab.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)");
      await view.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const later = tab.locator('tr[data-virtual-index="100"]:has(a)');
      await later.waitFor();
      expect(await later.textContent()).toContain(nameOf(expected[USERS_PER_PAGE * 2]!));
      expect(seen.api.map((search) => new URLSearchParams(search).get("page"))).toEqual(["3"]);
      await later.scrollIntoViewIfNeeded();
      await settled(tab);
      // Keep an earlier visit at this scroll position. Search replaces only the current visit.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      const search = tab.getByRole("searchbox", { name: "Name oder E-Mail" });
      await search.fill("Aushilfe 1214");
      await search.press("Enter");
      await waitForRows(tab, 1);
      expect(await names(tab)).toEqual(["Aushilfe 1214"]);
      expect(new URL(tab.url()).searchParams.has("page")).toBe(false);
      expect(new URLSearchParams(seen.api.at(-1)).has("page")).toBe(false);
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await later.waitFor();
      expect(new URL(tab.url()).searchParams.get("page")).toBe("2");
      expect(await later.textContent()).toContain(nameOf(expected[USERS_PER_PAGE * 2]!));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("permission loss while scrolling hides all accounts until a successful retry", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/users", { sample: "huge" });
    try {
      await tab.route("**/api/accounts/accounts?**", (route) => route.fulfill({ status: 403, json: {} }), { times: 1 });
      await tab.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const retry = tab.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await tab.locator("[data-virtual-index]").count()).toBe(0);
      await retry.click();
      await tab.locator("tr[data-virtual-index]:has(a)").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed continuation keeps the filtered directory and retries that page once", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/users?status=active&sort=name.desc", { sample: "huge" });
    try {
      const requests: string[] = [];
      await tab.route("**/api/accounts/accounts?**", async (route) => {
        requests.push(new URL(route.request().url()).search);
        if (requests.length === 1) return route.fulfill({ status: 503, json: {} });
        return route.fallback();
      });
      await tab.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const again = tab.getByRole("button", { name: "Erneut versuchen" });
      await again.waitFor();
      await settled(tab);
      // A retry can still be mounted below the fold if spacer replacement lost the scroll offset.
      expect(
        await again.evaluate((button) => {
          const view = button.closest(".k2-scroll")!.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return box.top >= view.top && box.bottom <= view.bottom + 1;
        }),
      ).toBe(true);
      expect(await tab.locator('[data-virtual-index="99"]:visible').count()).toBe(1);
      expect(requests).toHaveLength(1);
      await again.click();
      await tab.locator('tr[data-virtual-index="100"]:has(a)').waitFor();
      expect(requests).toHaveLength(2);
      expect(requests[0]).toBe(requests[1]);
      const args = new URLSearchParams(requests[0]);
      expect(args.get("status")).toBe("active");
      expect(args.get("sort")).toBe("name.desc");
      expect(args.get("page")).toBe("2");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,284 accounts: the table loads more as it scrolls and keeps only a window", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors, seen } = await open(view, "/app/accounts/users", { sample: "huge" });
      try {
        await tab.locator("[data-status-row]").waitFor();
        // ready: from the start of the list's code (the answer for 1,284 accounts included) to its rendered rows; the
        // test harness loads an unminified bundle through the test's own routes, so that download is left out
        const ready = await tab.evaluate(() => performance.measure("accounts", "accounts-start", "accounts-ready").duration);
        const rows = await tab.locator("[data-k2-part=Table] tbody tr:not([data-group]):visible, [data-k2-part=Row]:visible").count();
        expect(rows).toBeGreaterThan(0);
        expect(rows).toBeLessThan(USERS_PER_PAGE);
        // The same DOM budget must still hold after all thirteen pages have loaded.
        const nodes = await tab.evaluate(() => document.querySelectorAll("#root *").length);
        // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
        console.info(`[scale] 1,284 accounts at ${view.width} px: ready ${Math.round(ready)} ms, ${nodes} elements`);
        expect(nodes).toBeLessThan(4000);
        expect(await tab.locator("[data-status-row]").textContent()).toContain("100 von 1.284 Konten");
        expect(await tab.getByText("Seite 1 von 13").count()).toBe(0);
        await shoot(tab, "huge-light-" + view.name);
        await expectClean(tab);
        expect(seen.api).toEqual([]);
        const viewport = tab.locator(".k2-pane > .k2-scroll:visible").last();
        for (let next = 2; next <= 13; next++) {
          await viewport.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          const count = next === 13 ? "1.284 Konten" : new Intl.NumberFormat("de").format(next * USERS_PER_PAGE) + " von 1.284 Konten";
          await tab.waitForFunction((expected) => {
            const status = document.querySelector("[data-status-row]")?.textContent ?? "";
            return status.includes(expected) && (expected.includes(" von ") || !status.includes("von 1.284 Konten"));
          }, count);
          await settled(tab);
          const rendered = await tab.locator("[data-virtual-index]:visible:not([data-more])").count();
          expect(rendered).toBeGreaterThan(0);
          expect(rendered).toBeLessThan(USERS_PER_PAGE);
        }
        await viewport.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await tab.locator('[data-virtual-index="1283"]:visible').waitFor();
        expect(seen.api.map((search) => Number(new URLSearchParams(search).get("page")))).toEqual(
          Array.from({ length: 12 }, (_, i) => i + 2),
        );
        expect(seen.pages).toHaveLength(1);
        expect(await tab.locator("#root *").count()).toBeLessThan(4000);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("the group list keeps the v2 rules at 1440, 1024 and 390 px", async () => {
    for (const view of [wide, narrow, phone]) {
      const { context, tab, errors } = await open(view, "/app/accounts/groups");
      try {
        await tab.getByRole("group", { name: "Filter" }).first().waitFor();
        await expectClean(tab);
        await shoot(tab, `groups-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("“Neue Gruppe” opens the v2 dialog with the same fields and creates the normalized group", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/groups");
    try {
      await tab.getByRole("button", { name: "Neue Gruppe" }).first().click();
      const dialog = tab.locator("[data-k2-part=Dialog]");
      await dialog.waitFor();
      expect(await dialog.getByRole("heading").first().textContent()).toBe("Gruppe erstellen");
      await dialog.getByRole("textbox", { name: /Name/ }).fill("Mein Team!");
      expect(await dialog.textContent()).toContain("Name: mein-team");
      expect(await dialog.getByRole("checkbox", { name: "Als POSIX-Gruppe erstellen" }).isChecked()).toBe(true);
      await shoot(tab, "new-group-light-1440");
      await dialog.getByRole("button", { name: "Gruppe erstellen" }).click();
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(seen.created).toEqual([{ provider: "ipa", name: "mein-team", posix: true }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a list that failed to load offers to try again, and the retry loads it", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/users?status=invited", { failed: true });
    try {
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await waitForRows(tab, expectedNames("status=invited").length);
      expect(seen.api.at(-1)).toContain("status=invited");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

test("the search of Accounts stands beside the main action at the top of the sidebar", async () => {
  const { context, tab, errors } = await open(wide, "/app/accounts/users");
  try {
    await settled(tab);
    // #5191: the search is a symbol beside the main action at the top of the sidebar, not an entry of its list
    const nav = tab.locator('[data-k2-part="Nav"]');
    expect(await nav.locator(".k2-nav-title").getByRole("button", { name: "Zugänge durchsuchen", exact: true }).count()).toBe(1);
    expect(await nav.getByText("Zugänge durchsuchen", { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
