import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppAppearance } from "@k2b/cloud/contracts";
import { appAppearanceStyle } from "@k2b/cloud/ssr/app-appearance";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, missedByFinger, offLook, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { recordResizeObservers } from "../../../../../../../packages/ui/test/resize-observers";
import "../../../../../../../packages/ui/test/solid-ssr-preload";
import {
  ACCOUNT_ID,
  accountRequest,
  HUGE_TOTAL,
  hugeSources,
  KEY_IDS,
  PERSON_ID,
  PERSONAL_ACCOUNT_IDS,
  RESOURCE_ID,
  RESOURCE_TOTAL,
  resourceSources,
  TOKEN,
} from "./keys-and-new-user.fixture";

// An administrator works with an account's API keys and directory access as sections of its record, with the list of
// all keys while it still has its route, and creates a person's account (also from a request). The screens render from
// invented fixtures; the test answers every API itself.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_ACCOUNTS_V2_SHOTS;

type State =
  | {
      screen: "record";
      keys?: "sample" | "worst" | "huge" | "empty" | "failed";
      active?: boolean;
      open?: string;
      owner?: "organization" | "object" | "person";
      app?: boolean;
    }
  | { screen: "new-user"; request?: boolean; emailOptional?: boolean };

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "KeysAndNewUser.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-keys-and-new-user-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Keys and new-user harness build failed");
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

/** Accounts' appearance (`config.ts`): its accent and the canvas it tints the page with, as in the Cloud shell. */
const ACCOUNTS_APPEARANCE: AppAppearance = { accent: "#4f46e5", background: { from: "#6366f1" } };
/**
 * The shell's frame as Mail's v2 harness draws it: the place of the 56 px rail and an 8 px card inset on the tinted page
 * from 768 px, the phone bar of 52 px below. The rail's own buttons belong to Cloud's Layout, which this DOM harness
 * does not render; its place and the page tint are what a screen is measured in.
 */
const frame = `html,body{margin:0;height:100%}
.cloud-app-canvas{position:fixed;inset:0}
.v2-shell{position:fixed;inset:8px 8px 8px 56px;display:flex}
.v2-shell>main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}
@media (max-width:1023px){.v2-shell{inset:52px 0 0 0}}`;

const html = (state: State) =>
  `<!doctype html><html lang="de" class="light" data-state='${JSON.stringify(state)}'><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>${frame}</style></head>` +
  `<body class="k2b-ui app-accent-scope" data-theme="light"><div class="cloud-app-canvas" style="${appAppearanceStyle(ACCOUNTS_APPEARANCE)}">` +
  `<div class="v2-shell"><main id="root" class="k2-ui" data-k2-host-navigation></main></div></div><script src="/harness.js"></script></body></html>`;

/** What the test's API answers, in order, and what it received. */
type Api = {
  /** Answers to creating a key: a token, a refusal, or a lost answer. */
  create: ("token" | 400 | "lost")[];
  /** The status an account has after its change, or a refusal. */
  account: ("active" | "disabled" | "waiting" | 500)[];
  /** Answers to a new directory share. */
  share: number[];
  /** Answers to creating a user. */
  user: number[];
  /** Answers to denying a request. */
  deny: number[];
  posts: { path: string; body: unknown }[];
  deletes: string[];
  pages: string[];
  shares: { id: string; label: string; principal: unknown; serviceAccountOwner: null }[];
  /** Pages of an account's keys the section asked the API for. */
  keyPages: number[];
  /** The queries with which the page searched for people, groups and accounts. */
  searches: URLSearchParams[];
};
const api = (patch: Partial<Api> = {}): Api => ({
  create: [],
  account: [],
  share: [],
  user: [],
  deny: [],
  posts: [],
  deletes: [],
  pages: [],
  shares: [],
  keyPages: [],
  searches: [],
  ...patch,
});

const routes: Record<string, (url: URL) => State> = {
  // as the record's server: `?key=` is what the key section opens
  [`/app/accounts/users/${ACCOUNT_ID}`]: (url) => ({ screen: "record", open: url.searchParams.get("key") ?? undefined }),
  [`/app/accounts/users/${RESOURCE_ID}`]: (url) => ({
    screen: "record",
    owner: "object",
    open: url.searchParams.get("key") ?? undefined,
  }),
  "/app/accounts/users/new": (url) => ({ screen: "new-user", request: url.searchParams.has("request") }),
  // the requests list stands in as the place a denied request leads to
  "/app/accounts/requests": () => ({ screen: "new-user" }),
};

const open = async (view: View, address: string, answers: Api, state?: State) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  await recordResizeObservers(tab);
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const screen = routes[url.pathname];
    if (screen) {
      answers.pages.push(`${url.pathname}${url.search}`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: html(state ?? screen(url)) });
    }
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname === `/api/admin/identity/service-accounts/${RESOURCE_ID}/api-keys` && method === "GET") {
      const pageNumber = Number(url.searchParams.get("page") ?? 1);
      const perPage = Number(url.searchParams.get("perPage") ?? 100);
      answers.keyPages.push(pageNumber);
      return route.fulfill({
        json: {
          items: resourceSources(pageNumber, perPage),
          page: pageNumber,
          perPage,
          total: RESOURCE_TOTAL,
          hasNext: pageNumber * perPage < RESOURCE_TOTAL,
        },
      });
    }
    if (url.pathname === `/api/admin/identity/service-accounts/${ACCOUNT_ID}/api-keys` && method === "GET") {
      const pageNumber = Number(url.searchParams.get("page") ?? 1);
      const perPage = Number(url.searchParams.get("perPage") ?? 100);
      answers.keyPages.push(pageNumber);
      return route.fulfill({
        json: {
          items: hugeSources(pageNumber, perPage),
          page: pageNumber,
          perPage,
          total: HUGE_TOTAL,
          hasNext: pageNumber * perPage < HUGE_TOTAL,
        },
      });
    }
    const accountChange = /^\/api\/admin\/identity\/service-accounts\/([^/]+)$/.exec(url.pathname);
    if (accountChange && method === "PATCH") {
      const id = accountChange[1]!;
      const { status } = request.postDataJSON() as { status: "active" | "disabled" };
      answers.posts.push({ path: url.pathname, body: { status } });
      const answer = answers.account.shift() ?? status;
      if (answer === 500) return route.fulfill({ status: 500, json: { message: "Der Server antwortet gerade nicht." } });
      return route.fulfill({
        json: {
          id,
          name: "Laptop Jana",
          status: answer,
          waitsForApp: answer === "waiting",
          owner: { kind: "organization" },
          managedBy: null,
          createdBy: null,
          createdAt: "2026-09-22T07:20:00.000Z",
        },
      });
    }
    if (url.pathname.endsWith("/api-keys") && method === "POST") {
      answers.posts.push({ path: url.pathname, body: request.postDataJSON() });
      const answer = answers.create.shift() ?? "token";
      if (answer === "lost") return route.abort("connectionreset");
      if (answer === 400) return route.fulfill({ status: 400, json: { message: "Das Konto ist deaktiviert." } });
      return route.fulfill({ status: 201, json: { credential: { id: "new" }, token: TOKEN } });
    }
    if (url.pathname.startsWith("/api/accounts/service-accounts/credentials/") && method === "DELETE") {
      answers.deletes.push(url.pathname);
      return route.fulfill({ json: { revoked: true } });
    }
    if (url.pathname === "/api/accounts/entities") {
      answers.searches.push(url.searchParams);
      return route.fulfill({
        json: { items: [{ id: PERSON_ID, kind: "user", user: { id: PERSON_ID, uid: "ada", displayName: "Ada Renz", avatarHash: null } }] },
      });
    }
    if (url.pathname.startsWith("/api/admin/identity/directory-shares/")) {
      if (method === "POST") {
        answers.posts.push({ path: url.pathname, body: request.postDataJSON() });
        const status = answers.share.shift() ?? 201;
        if (status !== 201) return route.fulfill({ status, json: { message: "Nicht verfügbar" } });
        answers.shares.push({
          id: "6d000000-0000-4000-8000-000000000099",
          label: "Ada Renz",
          principal: { type: "user", userId: PERSON_ID },
          serviceAccountOwner: null,
        });
        return route.fulfill({ status: 201, json: { id: "6d000000-0000-4000-8000-000000000099" } });
      }
      if (method === "DELETE") {
        answers.deletes.push(url.pathname);
        const id = url.pathname.split("/").at(-1);
        answers.shares = answers.shares.filter((share) => share.id !== id);
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { items: answers.shares, total: answers.shares.length, page: 1, perPage: 20 } });
    }
    if (url.pathname === "/api/accounts/users" && method === "POST") {
      answers.posts.push({ path: url.pathname, body: request.postDataJSON() });
      const status = answers.user.shift() ?? 201;
      if (status !== 201) return route.fulfill({ status, json: { message: "Diese Adresse gibt es schon." } });
      return route.fulfill({
        status: 201,
        json: {
          id: PERSON_ID,
          uid: "ada.renz",
          accountExpires: null,
          notificationSent: true,
          creationNotice: { markdown: "Bitte **Arbeitsplatz** einrichten.", failed: false },
        },
      });
    }
    if (url.pathname === `/api/accounts/account-requests/${accountRequest.id}/deny` && method === "POST") {
      answers.posts.push({ path: url.pathname, body: request.postDataJSON() });
      const status = answers.deny.shift() ?? 200;
      if (status !== 200) return route.fulfill({ status, json: { message: "Die Anfrage ist schon bearbeitet." } });
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `c-${name}.png`) });
};

const expectClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
};

const dialog = (tab: Page) => tab.locator("[data-k2-part=Dialog]").last();
const record = `/app/accounts/users/${ACCOUNT_ID}`;

describe("an account's API keys and directory access as record sections", () => {
  test("keep the v2 rules at 1440, 1024 and 390 px with sample, worst-case, empty and failed keys", async () => {
    for (const view of [wide, narrow, phone])
      for (const keys of ["sample", "worst", "empty", "failed"] as const) {
        const { context, tab, errors } = await open(view, record, api(), { screen: "record", keys });
        try {
          await expectClean(tab);
          if (keys !== "failed") await shoot(tab, `record-${keys}-light-${view.name}`);
          if (keys === "failed") expect(await tab.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
          // the first picture comes with its data: nothing loads
          expect(await tab.locator("[data-k2-part=Loading]").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 120_000);

  test("1,284 keys: the true count, one API page of 50 rows, the next page from the API", async () => {
    const answers = api();
    const { context, tab, errors } = await open(wide, record, answers, { screen: "record", keys: "huge" });
    try {
      await tab.getByRole("button", { name: "Gerät 2", exact: true }).waitFor();
      // from the harness's first line to the rows, measured in the page: the screen, not the test's unminified bundle
      const ready = await tab.evaluate(() => performance.now() - Number(document.documentElement.dataset.start));
      const elements = await tab.locator("#root *").count();
      // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
      console.info(`[scale] 1,284 keys: ready ${Math.round(ready)} ms, ${elements} elements`);
      const keys = tab.locator("[data-k2-part=Section]").first();
      expect(await keys.locator("[data-k2-part=Row]").count()).toBe(50);
      expect(elements).toBeLessThan(2500);
      expect(await keys.textContent()).toContain("1.284");
      expect(await tab.textContent("body")).toContain("Seite 1 von 26");
      // the long first name is shortened in the middle; the open key shows it whole
      const first = keys.locator("[data-k2-part=Row]").first();
      expect(await first.textContent()).toContain("…");
      expect(answers.keyPages).toEqual([]);
      await expectClean(tab);
      await shoot(tab, "record-huge-light-1440");
      await tab.getByRole("button", { name: "Weiter" }).first().click();
      await tab.getByRole("button", { name: "Gerät 51", exact: true }).waitFor();
      expect(answers.keyPages).toEqual([2]);
      expect(await tab.textContent("body")).toContain("Seite 2 von 26");
      expect(await keys.locator("[data-k2-part=Row]").count()).toBe(50);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the address opens a key, a reload keeps it, closing and opening write it, and a gone key says so", async () => {
    const { context, tab, errors } = await open(wide, `${record}?key=${KEY_IDS[0]}`, api());
    try {
      const key = () => new URL(tab.url()).searchParams.get("key");
      await dialog(tab).getByRole("heading", { name: "API Key Laptop Jana" }).waitFor();
      await tab.reload();
      await settled(tab);
      await dialog(tab).getByRole("heading", { name: "API Key Laptop Jana" }).waitFor();
      expect(key()).toBe(KEY_IDS[0]);
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(key()).toBeNull();
      await tab.getByRole("button", { name: "Alter Export-Job", exact: true }).click();
      await dialog(tab).getByRole("heading", { name: "API Key Alter Export-Job" }).waitFor();
      expect(key()).toBe(KEY_IDS[1]);
      await dialog(tab).getByRole("button", { name: "Schließen" }).first().click();
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(key()).toBeNull();

      // a key that is gone (revoked, or never there) leaves the list with a notice; hiding it clears the address
      await tab.goto(`${origin}${record}?key=4e3f0000-0000-4000-8000-00000000dead`);
      await settled(tab);
      await tab.getByText("Diesen API Key gibt es nicht mehr.").waitFor();
      expect(await tab.locator("[data-k2-part=Dialog]").count()).toBe(0);
      await expectClean(tab);
      await shoot(tab, "record-key-gone-light-1440");
      await tab.getByRole("button", { name: "Ausblenden" }).click();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("key"));

      // `new`, as old links carried it, opens the dialog for a new key
      await tab.goto(`${origin}${record}?key=new`);
      await settled(tab);
      await dialog(tab).getByRole("heading", { name: "Neuer API Key für Wochenbericht" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an account of an object shows its true count and pages through the API; its keys are revoked, never made here", async () => {
    const answers = api();
    const { context, tab, errors } = await open(wide, `/app/accounts/users/${RESOURCE_ID}`, answers);
    try {
      const keys = tab.locator("[data-k2-part=Section]").first();
      await keys.getByRole("button", { name: "Postfach Einkauf · Schlüssel 1", exact: true }).waitFor();
      expect(await keys.textContent()).toContain(String(RESOURCE_TOTAL));
      expect(await keys.locator("[data-k2-part=Row]").count()).toBe(50);
      expect(await tab.getByRole("button", { name: "API Key erstellen" }).count()).toBe(0);
      await expectClean(tab);
      await shoot(tab, "record-resource-light-1440");
      await tab.getByRole("button", { name: "Aktionen für Postfach Einkauf · Schlüssel 1", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Widerrufen", exact: true }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Widerrufen" }).click();
      await tab.waitForFunction(() => !document.querySelector("[role=alertdialog]"));
      expect(answers.deletes).toEqual([`/api/accounts/service-accounts/credentials/${resourceSources(1, 1)[0]!.id}`]);
      await tab.getByRole("button", { name: "Weiter" }).first().click();
      await tab.getByRole("button", { name: "Postfach Einkauf · Schlüssel 51", exact: true }).waitFor();
      expect(answers.keyPages).toEqual([2]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an app's own account shows its keys read-only with the way to Verwaltung › Apps; `?key=` opens one", async () => {
    const second = resourceSources(1, 50)[1]!;
    const answers = api();
    const { context, tab, errors } = await open(wide, `/app/accounts/users/${RESOURCE_ID}?key=${second.id}`, answers, {
      screen: "record",
      owner: "object",
      app: true,
      open: second.id,
    });
    try {
      await dialog(tab).getByRole("heading", { name: "API Key Postfach Einkauf · Schlüssel 2" }).waitFor();
      expect(await dialog(tab).getByRole("button", { name: "Widerrufen" }).count()).toBe(0);
      expect(await dialog(tab).textContent()).toContain("Automatischer App-Schlüssel – wird unter Verwaltung › Apps verwaltet");
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      const keys = tab.locator("[data-k2-part=Section]").first();
      expect(await keys.getByRole("button", { name: /^Aktionen für/ }).count()).toBe(0);
      expect(await keys.getByRole("link").first().getAttribute("href")).toBe("/admin/apps?app=mail&view=keys");
      await expectClean(tab);
      await shoot(tab, "record-app-keys-light-1440");
      expect(answers.deletes).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an old link opens a key beyond the first page; a revoked one says it is gone", async () => {
    const deep = hugeSources(3, 50)[20]!; // Gerät 121, on the third page
    const revoked = hugeSources(1, 50)[6]!; // Gerät 7, revoked
    const answers = api();
    const { context, tab, errors } = await open(wide, `${record}?key=${deep.id}`, answers, {
      screen: "record",
      keys: "huge",
      open: deep.id,
    });
    try {
      await dialog(tab).getByRole("heading", { name: "API Key Gerät 121" }).waitFor();
      // the server found it by its id; the section asked the API for no other page
      expect(answers.keyPages).toEqual([]);
      expect(new URL(tab.url()).searchParams.get("key")).toBe(deep.id);
      await context.close();
      const again = await open(wide, `${record}?key=${revoked.id}`, answers, { screen: "record", keys: "huge", open: revoked.id });
      await again.tab.getByText("Diesen API Key gibt es nicht mehr.").waitFor();
      expect(await again.tab.locator("[data-k2-part=Dialog]").count()).toBe(0);
      expect(again.errors).toEqual([]);
      await again.context.close();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a new key: only a name and a last day, a refusal keeps the form, the token shows once, closing reads the record", async () => {
    const answers = api({ create: [400, "token"] });
    const { context, tab, errors } = await open(wide, record, answers);
    try {
      await tab.getByRole("button", { name: "API Key erstellen" }).first().click();
      await dialog(tab).waitFor();
      expect(await dialog(tab).getByRole("radio").count()).toBe(0);
      await dialog(tab).getByRole("textbox", { name: /Name/ }).fill("Nachtlauf");
      await shoot(tab, "record-new-key-light-1440");
      await dialog(tab).getByRole("button", { name: "API Key erstellen" }).click();
      await dialog(tab).getByText("Das Konto ist deaktiviert.").waitFor();
      expect(await dialog(tab).getByRole("textbox", { name: /Name/ }).inputValue()).toBe("Nachtlauf");
      await dialog(tab).getByRole("button", { name: "API Key erstellen" }).click();
      await dialog(tab).getByText(TOKEN).waitFor();
      expect(answers.posts.map((post) => post.body)).toEqual([
        { name: "Nachtlauf", expiresAt: null },
        { name: "Nachtlauf", expiresAt: null },
      ]);
      expect(answers.posts[0]!.path).toBe(`/api/admin/identity/service-accounts/${ACCOUNT_ID}/api-keys`);
      await shoot(tab, "record-token-light-1440");
      // closing reads the record again, which shows the new key
      const reread = tab.waitForRequest((request) => new URL(request.url()).pathname === record);
      await dialog(tab).getByRole("button", { name: "Fertig" }).click();
      await reread;
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a lost answer offers no second key; a last day must be a future day", async () => {
    const answers = api({ create: ["lost"] });
    const { context, tab, errors } = await open(wide, record, answers);
    try {
      await tab.getByRole("button", { name: "API Key erstellen" }).first().click();
      await dialog(tab).getByRole("textbox", { name: /Name/ }).fill("Nachtlauf");
      await dialog(tab)
        .getByRole("textbox", { name: /Läuft ab/ })
        .fill("01.01.2020");
      await dialog(tab).getByRole("button", { name: "API Key erstellen" }).click();
      await dialog(tab)
        .getByText(/künftigen Tag/)
        .waitFor();
      expect(answers.posts).toHaveLength(0);
      await dialog(tab)
        .getByRole("textbox", { name: /Läuft ab/ })
        .fill("31.12.2099");
      await dialog(tab).getByRole("button", { name: "API Key erstellen" }).click();
      await tab.waitForFunction(() => document.querySelector("[data-k2-part=Dialog] [role=alert]") !== null);
      expect(await dialog(tab).getByRole("button", { name: "API Key erstellen" }).isDisabled()).toBe(true);
      expect(answers.posts).toHaveLength(1);
      expect((answers.posts[0]!.body as { expiresAt: string }).expiresAt).toBe("2099-12-31T23:00:00.000Z");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name} px: a last day that is no date creates no key, whatever day stood there before`, async () => {
      const answers = api();
      const { context, tab, errors } = await open(view, record, answers);
      try {
        await tab.getByRole("button", { name: "API Key erstellen" }).first().click();
        await dialog(tab).getByRole("textbox", { name: /Name/ }).fill("Nachtlauf");
        const day = dialog(tab).getByRole("textbox", { name: /Läuft ab/ });
        const create = dialog(tab).getByRole("button", { name: "API Key erstellen" });
        for (const before of ["", "30.11.2099"]) {
          await day.fill(before);
          await day.press("Tab");
          await day.fill("31.11.2026");
          await create.click();
          await settled(tab);
          expect(answers.posts).toEqual([]);
          await dialog(tab)
            .getByText(/^Kein gültiges Datum/)
            .waitFor();
          expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
          await shoot(tab, `record-key-refused-${before ? "earlier" : "empty"}-light-${view.name}`);
        }
        // emptied, the key never expires, as the field says
        await day.fill("");
        await create.click();
        await dialog(tab).getByText(TOKEN).waitFor();
        expect(answers.posts.map((post) => post.body)).toEqual([{ name: "Nachtlauf", expiresAt: null }]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("the open key names its account and who owns it, and says nothing of scopes; revoke asks once", async () => {
    const answers = api();
    const { context, tab, errors } = await open(wide, record, answers);
    try {
      await tab.getByRole("button", { name: "Laptop Jana", exact: true }).click();
      const facts = (await dialog(tab).textContent()) ?? "";
      for (const words of ["Dienstkonto", "Wochenbericht", "Gehört zu", "Organisation"]) expect(facts).toContain(words);
      for (const words of ["KI-Modelle", "Ersetzen", "Zugriff"]) expect(facts).not.toContain(words);
      await shoot(tab, "record-key-open-light-1440");
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      await tab.getByRole("button", { name: "Aktionen für Laptop Jana" }).click();
      await tab.getByRole("menuitem", { name: "Widerrufen", exact: true }).click();
      const reread = tab.waitForRequest((request) => new URL(request.url()).pathname === record);
      await tab.getByRole("alertdialog").getByRole("button", { name: "Widerrufen" }).click();
      await reread;
      expect(answers.deletes).toEqual([`/api/accounts/service-accounts/credentials/${KEY_IDS[0]}`]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("each key of a person has an account of its own, which an administrator disables and enables from the key", async () => {
    for (const view of [wide, phone]) {
      const answers = api({ account: [500, "disabled", "active"] });
      const { context, tab, errors } = await open(view, record, answers, { screen: "record", owner: "person" });
      try {
        await expectClean(tab);
        await shoot(tab, `record-person-light-${view.name}`);
        const keys = tab.locator("[data-k2-part=Section]").first();
        expect(await keys.getByText("Konto deaktiviert", { exact: true }).count()).toBe(1);
        // the open key says the same as the list
        for (const [name, state] of [
          ["Laptop Jana", "Aktiv"],
          ["Kalender-Abgleich", "Konto deaktiviert"],
        ] as const) {
          await tab.getByRole("button", { name, exact: true }).click();
          const marks = dialog(tab).locator('[data-k2-part="Chip"]');
          await marks.first().waitFor();
          expect(await marks.allInnerTexts()).toEqual([state]);
          if (state !== "Aktiv") await shoot(tab, `record-person-key-light-${view.name}`);
          await tab.keyboard.press("Escape");
          await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
        }
        const disable = async () => {
          await tab.getByRole("button", { name: "Aktionen für Laptop Jana" }).click();
          await tab.getByRole("menuitem", { name: "Konto deaktivieren" }).click();
          await tab.getByRole("alertdialog").getByRole("button", { name: "Deaktivieren" }).click();
        };
        // a refusal says why, and the menu offers the deed again
        await disable();
        await tab.getByText("Der Server antwortet gerade nicht.").waitFor();
        // The page is read again after each change; the harness loads it anew, which also takes the notice away.
        const disabled = tab.waitForEvent("load");
        await disable();
        await disabled;
        await settled(tab);
        const enabled = tab.waitForEvent("load");
        await tab.getByRole("button", { name: "Aktionen für Kalender-Abgleich" }).click();
        await tab.getByRole("menuitem", { name: "Konto aktivieren" }).click();
        await enabled;
        expect(answers.posts).toEqual([
          { path: `/api/admin/identity/service-accounts/${PERSONAL_ACCOUNT_IDS[0]}`, body: { status: "disabled" } },
          { path: `/api/admin/identity/service-accounts/${PERSONAL_ACCOUNT_IDS[0]}`, body: { status: "disabled" } },
          { path: `/api/admin/identity/service-accounts/${PERSONAL_ACCOUNT_IDS[1]}`, body: { status: "active" } },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("directory access: a failed share keeps the entries and repeats, a removal leaves the list", async () => {
    const answers = api({ share: [503] });
    const { context, tab, errors } = await open(wide, record, answers);
    try {
      expect(await tab.getByRole("button", { name: /Verzeichniszugriff widerrufen: Jana Berger/ }).count()).toBe(1);
      await tab.getByRole("button", { name: "Eintrag hinzufügen", exact: true }).click();
      await tab.getByRole("searchbox", { name: "Eintrag hinzufügen suchen", exact: true }).fill("Ada");
      await tab.getByRole("option", { name: /Ada Renz/ }).click();
      // No share can name the account of a shared agent, so the picker does not ask for one.
      expect(answers.searches.map((search) => search.get("shared_agents"))).toEqual(["false"]);
      await tab.getByText(/Verzeichniszugriff konnte nicht geändert werden/).waitFor();
      await tab.getByRole("button", { name: "Änderung wiederholen" }).click();
      await tab.getByRole("button", { name: "Verzeichniszugriff widerrufen: Ada Renz" }).waitFor();
      expect(answers.posts.map((post) => post.body)).toEqual([
        { principal: { type: "user", userId: PERSON_ID } },
        { principal: { type: "user", userId: PERSON_ID } },
      ]);
      await tab.getByRole("button", { name: "Verzeichniszugriff widerrufen: Ada Renz" }).click();
      await tab.getByText(/findet noch niemanden im Verzeichnis/).waitFor();
      expect(answers.deletes).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("a new account on v2", () => {
  test("keeps the v2 rules at 1440, 1024 and 390 px, plain and from a request", async () => {
    for (const view of [wide, narrow, phone])
      for (const [name, address] of [
        ["new-user", "/app/accounts/users/new"],
        ["new-user-request", `/app/accounts/users/new?request=${accountRequest.id}`],
      ] as const) {
        const { context, tab, errors } = await open(view, address, api());
        try {
          await expectClean(tab);
          await shoot(tab, `${name}-light-${view.name}`);
          expect(await tab.locator("[data-k2-part=Loading]").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 120_000);

  test("a finger gets 44 × 44 px on every account type", async () => {
    for (const view of [{ ...wide, touch: true }, phone]) {
      const { context, tab, errors } = await open(view, "/app/accounts/users/new", api());
      try {
        expect({ view: view.name, missed: await missedByFinger(tab.locator(".nu-seg input")) }).toEqual({ view: view.name, missed: [] });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the account type has the quiet look of a segmented control, with a mouse and with a finger", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(view, "/app/accounts/users/new", api());
      try {
        const types = tab.locator(".nu-seg label");
        await types.first().click();
        await tab.mouse.move(2, 2);
        await settled(tab);
        expect({ view: view.name, off: await offLook(types) }).toEqual({ view: view.name, off: [] });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("required fields say so, a refusal keeps the form, and the result leads to the account", async () => {
    const answers = api({ user: [409] });
    const { context, tab, errors } = await open(wide, "/app/accounts/users/new", answers);
    try {
      await tab.getByRole("button", { name: "Konto erstellen" }).first().click();
      await tab.getByText("Kontotyp auswählen").first().waitFor();
      expect(answers.posts).toHaveLength(0);
      // an invalid field is marked so and described by its error, as a Field does; the type's choice too
      const firstName = tab.getByRole("textbox", { name: /Vorname/ });
      expect(await firstName.getAttribute("aria-invalid")).toBe("true");
      const describedBy = await firstName.getAttribute("aria-describedby");
      expect(await tab.locator(`[id="${describedBy}"]`).textContent()).toBe("Gib einen Vornamen ein.");
      expect(await tab.getByRole("radiogroup", { name: "Kontotyp" }).getAttribute("aria-invalid")).toBe("true");
      // a field without an error is described by its hint
      const displayName = tab.getByRole("textbox", { name: /Anzeigename/ });
      expect(await displayName.getAttribute("aria-invalid")).toBeNull();
      expect(await tab.locator(`[id="${await displayName.getAttribute("aria-describedby")}"]`).textContent()).toContain(
        "Vor- und Nachname",
      );
      await tab.getByRole("radio", { name: "Login" }).check();
      await firstName.fill("Ada");
      expect(await firstName.getAttribute("aria-invalid")).toBeNull();
      await tab.getByRole("textbox", { name: /Nachname/ }).fill("Renz");
      expect(await tab.getByRole("textbox", { name: /Anzeigename/ }).inputValue()).toBe("Ada Renz");
      await tab.getByRole("textbox", { name: /E-Mail/ }).fill("ada@kramer-lager.example");
      await tab.getByRole("checkbox", { name: /Administrationszugriff/ }).check();
      // a guest never keeps administration
      await tab.getByRole("radio", { name: "Gast" }).check();
      await tab.getByRole("radio", { name: "Login" }).check();
      expect(await tab.getByRole("checkbox", { name: /Administrationszugriff/ }).isChecked()).toBe(false);
      await tab.getByRole("button", { name: "Konto erstellen" }).first().click();
      await tab.getByText("Diese Adresse gibt es schon.").waitFor();
      expect(await tab.getByRole("textbox", { name: /E-Mail/ }).inputValue()).toBe("ada@kramer-lager.example");
      await tab.getByRole("button", { name: "Konto erstellen" }).first().click();
      await tab.getByRole("link", { name: "Konto anzeigen" }).first().waitFor();
      expect(await tab.getByRole("link", { name: "Konto anzeigen" }).first().getAttribute("href")).toBe(`/app/accounts/users/${PERSON_ID}`);
      expect(await tab.textContent("body")).toContain("Arbeitsplatz");
      expect(answers.posts.map((post) => post.body)).toEqual([
        expect.objectContaining({ provider: "local", profile: "user", admin: false, email: "ada@kramer-lager.example", givenname: "Ada" }),
        expect.objectContaining({ provider: "local", profile: "user" }),
      ]);
      await expectClean(tab);
      await shoot(tab, "new-user-created-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("from a request the form is filled for FreeIPA; a refused deny stays, a denied request leads to the requests", async () => {
    const answers = api({ deny: [409] });
    const { context, tab, errors } = await open(wide, `/app/accounts/users/new?request=${accountRequest.id}`, answers);
    try {
      expect(await tab.getByRole("radio", { name: "FreeIPA" }).isChecked()).toBe(true);
      expect(await tab.getByRole("textbox", { name: /Vorname/ }).inputValue()).toBe("Ida");
      await tab.getByRole("button", { name: "Ablehnen", exact: true }).first().click();
      await dialog(tab).getByRole("textbox").fill("Bitte über die Personalabteilung.");
      await shoot(tab, "new-user-deny-light-1440");
      await dialog(tab).getByRole("button", { name: "Anfrage ablehnen" }).click();
      // refused: the dialog stays with the server's reason and the typed reason
      await dialog(tab).getByText("Die Anfrage ist schon bearbeitet.").waitFor();
      expect(await dialog(tab).getByRole("textbox").inputValue()).toBe("Bitte über die Personalabteilung.");
      await dialog(tab).getByRole("button", { name: "Anfrage ablehnen" }).click();
      await tab.waitForFunction(() => location.pathname === "/app/accounts/requests");
      const deny = {
        path: `/api/accounts/account-requests/${accountRequest.id}/deny`,
        body: { reason: "Bitte über die Personalabteilung." },
      };
      expect(answers.posts).toEqual([deny, deny]);
      expect(answers.pages.at(-1)).toBe("/app/accounts/requests");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
