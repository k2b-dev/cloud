import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_BADGES_REFRESH_EVENT } from "@k2b/cloud/browser/app-badges";
import { APPROVAL_COUNTS_PATH } from "@k2b/cloud/contracts/approval-paths";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page, Request } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { fillTab, person, pinPageClock } from "./account-pages.test-fixture";
import { searchAccountSettings } from "./account-search";
import { mockInstallation } from "./account-search.test-fixture";

// The deeds of the account screens on v2, end to end in a browser: the screens render from frozen fixtures
// and the test answers the API itself, so every request's address and payload is checked. Only presentation changed
// in v2; these tests pin that the requests, the sign-in confirmation and the redirects are still the same.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "AccountScreens.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-account-screens-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Account screens harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let installation: ReturnType<typeof mockInstallation> = [];
beforeAll(async () => {
  installation = mockInstallation(() => ({ freeIpa: false, requests: false, approval: false, mobileApp: false }));
  harness = await buildHarness();
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  for (const spy of installation) spy.mockRestore();
  await browser?.close();
});

type Answer = { status?: number; json: unknown } | "abort";
type Api = Record<string, Answer[]>;
type Seen = { method: string; path: string; body: unknown }[];

/** `late`: the screen is drawn after the page has loaded, when the browser is done with the anchor of the address. */
type View = { lang?: "en" | "de"; width?: number; height?: number; touch?: boolean; late?: boolean };
const atOnce = `<script src="/harness.js"></script>`;
const afterLoad = `<script>addEventListener("load", () => setTimeout(() => document.body.append(Object.assign(document.createElement("script"), { src: "/harness.js" })), 50))</script>`;
const page = (screen: string, lang: string, script = atOnce) =>
  `<!doctype html><html lang="${lang}" class="light" data-screen="${screen}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>` +
  `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div>${script}</body></html>`;

/** Opens a screen at `address`; `api` answers "METHOD /path" in order, everything else is a 404. */
const open = async (screen: string, address: string, api: Api, clock?: Date, view: View = {}) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width ?? 1280, height: view.height ?? 860 },
    reducedMotion: "reduce",
    hasTouch: view.touch ?? false,
  });
  // Date starts at a fixed instant, so dates the page computes are the same on every day the test runs.
  if (!clock) await context.addInitScript(pinPageClock, Date.parse(PINNED));
  const tab = await context.newPage();
  if (clock) await tab.clock.install({ time: clock });
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const seen: Seen = [];
  const navigations: string[] = [];
  await tab.route(`${origin}/**`, async (route) => {
    const request: Request = route.request();
    const url = new URL(request.url());
    if (request.isNavigationRequest() && url.pathname !== new URL(address, origin).pathname) {
      navigations.push(`${url.pathname}${url.search}`);
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>left</title>" });
    }
    if (request.isNavigationRequest())
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: page(screen, view.lang ?? "en", view.late ? afterLoad : atOnce),
      });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    const key = `${request.method()} ${url.pathname}`;
    // the requests of the API; pictures such as the logo are not
    if (url.pathname.startsWith("/api/"))
      seen.push({ method: request.method(), path: url.pathname, body: request.postData() ? request.postDataJSON() : null });
    const answer = api[key]?.shift();
    if (answer === "abort") return route.abort("connectionreset");
    if (answer) return route.fulfill({ status: answer.status ?? 200, json: answer.json });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await settled(tab);
  return { context, tab, errors, seen, navigations };
};

/** Waits, with a bounded deadline, until the browser did what the test waits for (a request, a navigation). */
const eventually = async (check: () => boolean, timeoutMs = 5_000) => {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("The expected step did not happen in time");
    await Bun.sleep(25);
  }
};

/** The same for what the page shows; a failure names it. */
const holds = async (check: () => Promise<boolean>, timeoutMs = 5_000) => {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error(`The page did not show it in time: ${check}`);
    await Bun.sleep(25);
  }
};

const PINNED = "2026-11-24T10:00:00.000Z";
const dialog = (tab: Page) => tab.locator('[data-k2-part="Dialog"]');
/** The visible toast. Its text also stands in the announcer for screen readers, where a page-wide search finds it twice. */
const toasts = (tab: Page) => tab.getByRole("region", { name: "Notifications" });

describe("account deeds on v2", () => {
  for (const width of [1440, 390])
    test(`${width} px: an address with an anchor opens the profile at that section after the browser drew it`, async () => {
      const { context, tab, errors } = await open("profile", "/me#groups", {}, undefined, { width, height: 700, late: true });
      try {
        const heading = tab.getByRole("heading", { name: "Groups" });
        await heading.waitFor();
        // near the top of the window, where only the jump brings it, and with nothing over it
        expect((await heading.boundingBox())!.y).toBeLessThan(250);
        expect(
          await heading.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return node.contains(document.elementFromPoint(box.left + 5, box.top + box.height / 2));
          }),
        ).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("a quiet-time boundary keeps the pause row, open menu and keyboard focus mounted", async () => {
    const { context, tab, errors } = await open("quiet-timer", "/me/notifications", {}, new Date(PINNED));
    let release = async () => {};
    let started = () => {};
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    await tab.route("**/api/me/notifications/quiet", (route) => {
      release = () =>
        route.fulfill({
          json: {
            doNotDisturbUntil: null,
            quietHours: { timeZone: "Europe/Berlin", periods: [{ days: [1, 2, 3, 4, 5], start: "22:00", end: "07:00" }] },
            state: { active: false, reason: null, until: null, nextStart: null },
          },
        });
      started();
    });
    try {
      const pause = tab.getByRole("button", { name: "Not paused", exact: true });
      const retained = await pause.elementHandle();
      await pause.click();
      const item = tab.getByRole("menuitem", { name: "For 1 hour", exact: true });
      await item.focus();
      const focused = await item.elementHandle();
      await tab.clock.fastForward(3_601_001);
      await requested;
      expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await focused!.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await tab.getByRole("menu").count()).toBe(1);
      expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
      await release();
      release = async () => {};
      await settled(tab);
      expect(await focused!.evaluate((element) => element === document.activeElement)).toBe(true);
    } finally {
      await release();
      await context.close();
    }
    expect(errors).toEqual([]);
  }, 30_000);

  test("removing a phone failed: Retry removes exactly the confirmed phone, without a second question", async () => {
    const path = (index: number) => `/api/auth/pwa/v1/devices/00000000-0000-4000-8000-00000000020${index}`;
    const { context, tab, errors, seen } = await open("phones", "/me/security", {
      [`DELETE ${path(0)}`]: [{ status: 503, json: { message: "Unavailable" } }, { json: {} }],
    });
    try {
      await tab.getByRole("button", { name: "Remove Pixel" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
      // another phone is asked about and left alone before the retry
      const retry = tab.locator(".k2-toast").getByRole("button", { name: "Try again" });
      await retry.waitFor();
      await tab.getByRole("button", { name: "Remove iPhone" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
      await tab.getByRole("alertdialog").waitFor({ state: "detached" });
      await retry.click();
      await toasts(tab).getByText("Device removed").waitFor();
      expect(await tab.getByRole("alertdialog").count()).toBe(0);
      expect(seen.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual([path(0), path(0)]);
      expect(await tab.getByRole("button", { name: "Remove iPhone" }).count()).toBe(1);
      expect(await tab.getByRole("button", { name: "Remove Pixel" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("unavailable passkey registration shows neutral feedback without starting another sign-in", async () => {
    const { context, tab, errors, seen, navigations } = await open("security", "/me/security", {
      "POST /api/me/passkeys/registration/start": [{ status: 403, json: { code: "SIGN_IN_METHOD_UNAVAILABLE", message: "Server text" } }],
    });
    try {
      await tab.getByRole("button", { name: "Add passkey" }).first().click();
      await dialog(tab).getByRole("textbox").fill("Laptop");
      await dialog(tab).getByRole("button", { name: "Add passkey" }).click();
      await dialog(tab).getByText("This sign-in method is unavailable for this account.").waitFor();
      expect(navigations).toEqual([]);
      expect(seen.map((entry) => `${entry.method} ${entry.path}`)).toEqual(["POST /api/me/passkeys/registration/start"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("unavailable mobile pairing shows neutral feedback without exposing server text", async () => {
    const { context, tab, errors, seen, navigations } = await open("phones", "/me/security", {
      "POST /api/auth/pwa/v1/pairings": [{ status: 403, json: { code: "ACCOUNT_BLOCKED", message: "Server text" } }],
    });
    try {
      await tab.getByRole("button", { name: "Pair a device", exact: true }).first().click();
      await dialog(tab).getByText("This sign-in method is unavailable for this account.").waitFor();
      expect(await tab.getByText("Server text", { exact: true }).count()).toBe(0);
      expect(navigations).toEqual([]);
      expect(seen.map((entry) => `${entry.method} ${entry.path}`)).toEqual(["POST /api/auth/pwa/v1/pairings"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("adding a passkey with an old sign-in asks to confirm the identity and comes back to the dialog with the name", async () => {
    const { context, tab, errors, seen, navigations } = await open("security", "/me/security", {
      "POST /api/me/passkeys/registration/start": [{ status: 403, json: { code: "REAUTHENTICATE", message: "Sign in again." } }],
    });
    try {
      await tab.getByRole("button", { name: "Add passkey" }).first().click();
      await dialog(tab).getByRole("textbox").fill("Laptop");
      await dialog(tab).getByRole("button", { name: "Add passkey" }).click();
      // the v2 question replaces the dialog; agreeing signs in again with the way back
      await tab.getByRole("alertdialog").getByRole("button", { name: "Confirm identity" }).click();
      await eventually(() => navigations.length === 1);
      const target = new URL(navigations[0]!, origin);
      expect(target.pathname).toBe("/auth/login");
      expect(target.searchParams.get("redirectTo")).toBe("/me/security?add=passkey&reauthenticate=1");
      expect(seen.map((entry) => `${entry.method} ${entry.path}`)).toEqual(["POST /api/me/passkeys/registration/start"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a passkey name and contact details stay when the person says no, and when the tab has no room for them", async () => {
    const refused = { status: 403, json: { code: "REAUTHENTICATE", message: "Sign in again." } };
    for (const { screen, api, start, field, typed, save } of [
      {
        screen: "security",
        api: "POST /api/me/passkeys/registration/start",
        start: "Add passkey",
        field: "Name",
        typed: "Laptop",
        save: "Add passkey",
      },
      { screen: "details", api: "PATCH /api/me", start: "Edit", field: "City", typed: "Lindau", save: "Save" },
    ]) {
      const { context, tab, errors, navigations } = await open(screen, "/me/security", { [api]: [refused, refused] });
      try {
        await fillTab(tab);
        await tab.getByRole("button", { name: start }).first().click();
        const input = dialog(tab).getByRole("textbox", { name: field });
        await input.fill(typed);
        const ask = tab.getByRole("alertdialog");
        await dialog(tab).getByRole("button", { name: save }).click();
        await ask.getByRole("button", { name: "Cancel" }).click();
        await input.waitFor();
        expect(await input.inputValue()).toBe(typed);
        await dialog(tab).getByRole("button", { name: save }).click();
        await ask.getByRole("button", { name: "Confirm identity" }).click();
        await dialog(tab).getByText("This browser tab has no room to keep what you entered.", { exact: false }).waitFor();
        expect(await input.inputValue()).toBe(typed);
        expect(navigations).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("changing the password keeps a retry in the address when the other sign-ins stayed", async () => {
    const { context, tab, errors, seen } = await open("security", "/me/security", {
      "POST /api/me/password": [{ status: 500, json: { code: "SIGN_OUT_OTHERS_FAILED" } }],
    });
    try {
      // the row's button is heard with what it is about: "Change Password"
      await tab.getByRole("button", { name: "Change Password", exact: true }).click();
      const fields = dialog(tab).locator('input[type="password"]');
      await fields.nth(0).fill("old-secret-1");
      await fields.nth(1).fill("A-new-and-long-secret-42");
      await fields.nth(2).fill("A-new-and-long-secret-42");
      await dialog(tab).getByRole("button", { name: "Change" }).click();
      await tab.getByRole("alertdialog").waitFor();
      expect(new URL(tab.url()).searchParams.get("signOutOthers")).toBe("retry");
      expect(seen[0]).toEqual({
        method: "POST",
        path: "/api/me/password",
        body: { currentPassword: "old-secret-1", newPassword: "A-new-and-long-secret-42", confirmPassword: "A-new-and-long-secret-42" },
      });
      // closing the question leaves the password changed and takes the retry out of the address
      await tab.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
      await tab.waitForURL((url) => !url.searchParams.has("signOutOthers"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  /** Answers the Cloud search as `/api/search` does with Core and one other app; `core` can fail as a stopped app. */
  const answerSearch = async (tab: Page, core: "ok" | "error" = "ok") => {
    const searches: URL[] = [];
    await tab.route(`${origin}/api/search?**`, async (route) => {
      const url = new URL(route.request().url());
      searches.push(url);
      const query = url.searchParams.get("q") ?? "";
      const tags = [...url.searchParams.getAll("tag"), ...url.searchParams.getAll("scope_tag")];
      const only = url.searchParams.has("app") || tags.length > 0;
      const locale = route.request().headers()["x-cloud-locale"] ?? "en";
      const row = { appIcon: "ti ti-cloud", readable: false };
      const found = await searchAccountSettings(
        {
          authority: {
            actor: {
              kind: "user",
              user: person,
              delegation: { kind: "invocation", callingAppId: "core", credentialKind: "session", invocationId: "test" },
            },
            accessSubject: { type: "user", userId: person.id },
            credentialKind: "invocation",
            scopes: [],
          },
          origin: "http",
          via: null,
          locale,
        },
        { query, tags, limit: only ? 31 : 11 },
      );
      const settings = found.map(({ links, ...item }) => ({ ...item, ...row, appId: "core", appName: "Cloud", href: links[0]!.href }));
      const note = { ref: { type: "notebooks.note", id: "n1" }, title: `Note about ${query}`, href: "/app/notebooks/n1", tag: "note" };
      const profile = { tag: "profile", title: "My account", description: "Find a setting of your account.", aliases: ["profil"] };
      const providers = query || only ? ["core", ...(only ? [] : ["notebooks"])] : [];
      const lines = [
        {
          type: "start",
          query,
          apps: [
            { id: "core", name: "Cloud", icon: "ti ti-cloud", tags: [profile] },
            { id: "notebooks", name: "Notes", icon: "ti ti-notebook", tags: [{ tag: "note", title: "Notes", description: "Notes." }] },
          ],
          providers,
        },
        ...providers.map((provider) =>
          provider === "core"
            ? {
                type: "provider",
                provider,
                status: core === "error" ? core : settings.length ? "ok" : "empty",
                results: core === "error" ? [] : settings,
                ms: 1,
              }
            : { type: "provider", provider, status: "ok", results: [{ ...note, ...row, appId: provider, appName: "Notes" }], ms: 1 },
        ),
        { type: "done", status: core === "error" ? "partial" : "complete", count: settings.length },
      ];
      return route.fulfill({ contentType: "application/x-ndjson", body: lines.map((line) => `${JSON.stringify(line)}\n`).join("") });
    });
    const dialog = tab.locator('[data-port="global-search"]');
    return {
      searches,
      dialog,
      input: dialog.getByRole("combobox"),
      rows: dialog.locator(".gs-list [role=option]"),
      titles: () => dialog.locator(".gs-list [role=option] .gs-tt").allTextContents(),
      scope: dialog.locator(".gs-scope"),
    };
  };

  test("Find a setting opens the Cloud search with the filter of the account, and a word leads to the setting", async () => {
    const { context, tab, errors, navigations } = await open("security", "/me/security", {});
    try {
      const search = await answerSearch(tab);
      const button = tab.getByRole("button", { name: "Find a setting" }).first();
      await button.click();
      // without a word: every setting, each with its page
      await search.rows.first().waitFor();
      expect(await search.scope.textContent()).toContain("My account");
      expect((await search.titles()).slice(0, 3)).toEqual(["Profile picture", "Name", "Email"]);
      expect(await search.rows.first().textContent()).toContain("My account · Profile");
      expect(Object.fromEntries(search.searches[0]!.searchParams)).toEqual({ provider_limit: "10", app: "core", scope_tag: "profile" });
      // Escape gives the focus back to the button
      await tab.keyboard.press("Escape");
      await search.dialog.waitFor({ state: "detached" });
      await holds(() => button.evaluate((element) => element === document.activeElement));
      // the keyboard alone: open, type, go
      await tab.keyboard.press("Enter");
      await search.rows.first().waitFor();
      await tab.keyboard.type("quiet");
      await holds(async () => (await search.titles()).join() === "Quiet hours");
      await tab.keyboard.press("Enter");
      await eventually(() => navigations.length === 1);
      expect(navigations).toEqual(["/me/notifications"]);
      await tab.waitForURL(`${origin}/me/notifications#quiet-hours`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the filter goes with Backspace and with its button, and #profile and #profil set it again", async () => {
    const { context, tab, errors } = await open("security", "/me/security", {});
    try {
      const search = await answerSearch(tab);
      const button = tab.getByRole("button", { name: "Find a setting" }).first();
      await button.click();
      await search.rows.first().waitFor();
      await tab.keyboard.press("Backspace");
      await search.scope.waitFor({ state: "detached" });
      // without the filter the setting stands below what the other apps found, although Core answers first
      await tab.keyboard.type("passkey");
      await holds(async () => (await search.titles()).join() === "Note about passkey,Passkeys");
      expect(await search.dialog.locator("[role=option][aria-selected=true]").textContent()).toContain("Note about passkey");
      for (const typed of ["#profile ", "#profil "]) {
        await search.input.fill("");
        await tab.keyboard.type(typed);
        await search.scope.waitFor();
        expect(await search.scope.textContent()).toContain(typed.trim());
        await holds(async () => (await search.titles()).length > 15);
        await tab.keyboard.type("ruhe");
        await holds(async () => (await search.titles()).join() === "Quiet hours");
        await search.scope.getByRole("button").click();
        await search.scope.waitFor({ state: "detached" });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("on the phone the search button of the bar opens the filter, it goes with a touch, and a touch leads to the setting", async () => {
    const { context, tab, errors, navigations } = await open("phone-search", "/me/security", {}, undefined, {
      width: 390,
      height: 844,
      touch: true,
    });
    try {
      const search = await answerSearch(tab);
      await tab.locator("header").getByRole("button").tap();
      await search.rows.first().waitFor();
      expect(await tab.getByRole("dialog").count()).toBe(1);
      await search.scope.getByRole("button").tap();
      await search.scope.waitFor({ state: "detached" });
      await search.input.fill("#profile quiet");
      await holds(async () => (await search.titles()).join() === "Quiet hours");
      // on the phone every result shows itself first and opens with its button
      await search.rows.first().tap();
      await search.dialog.getByRole("button", { name: "Open in Cloud" }).tap();
      await tab.waitForURL(`${origin}/me/notifications#quiet-hours`);
      expect(navigations).toEqual(["/me/notifications"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("when Core does not answer, the results of the other apps stand as before", async () => {
    const { context, tab, errors } = await open("security", "/me/security", {});
    try {
      const search = await answerSearch(tab, "error");
      await tab.getByRole("button", { name: "Find a setting" }).first().click();
      await search.scope.waitFor();
      await tab.keyboard.press("Backspace");
      await tab.keyboard.type("passkey");
      await holds(async () => (await search.titles()).join() === "Note about passkey");
      await search.dialog.getByText("Cloud is not available right now.").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  const numbered = [
    { screen: "profile", address: "/me?badges" },
    { screen: "security", address: "/me/security?badges" },
    { screen: "service-accounts", address: "/me/service-accounts?badges" },
    { screen: "quiet", address: "/me/notifications?badges" },
  ];
  test("every page gets the number beside Activity from the shell's own read, and nothing moves with it", async () => {
    const counts = (total: number) => ({ json: { total, apps: total ? { files: total } : {} } });
    for (const { screen, address } of numbered) {
      const { context, tab, errors, seen } = await open(
        screen,
        address,
        { [`GET ${APPROVAL_COUNTS_PATH}`]: [counts(9), counts(10), counts(0)] },
        undefined,
        { width: 1440, height: 900 },
      );
      try {
        const entry = tab.locator('.k2-ws-side a[href="/me/activity"]');
        const number = entry.locator(".k2-ni-count");
        /** Where everything but the number itself stands. */
        const places = () =>
          tab
            .locator('.k2-ws-side a, [data-slot="head"], [data-slot="head"] h1, [data-slot="head"] button, [data-k2-part="Pane"]')
            .evaluateAll((parts) =>
              parts.map((part) => {
                const box = part.getBoundingClientRect();
                return [box.x, box.y, box.width, box.height].map(Math.round).join();
              }),
            );
        await holds(async () => (await number.textContent()) === "9");
        const drawn = await places();
        for (const next of ["10", undefined]) {
          await tab.evaluate((event) => window.dispatchEvent(new Event(event)), APP_BADGES_REFRESH_EVENT);
          await holds(async () => (next ? (await number.textContent()) === next : (await number.count()) === 0));
          await settled(tab);
          expect(await places()).toEqual(drawn);
        }
        // the shell's read is the only one: the page sends none of its own
        expect(seen.filter((request) => request.path === APPROVAL_COUNTS_PATH)).toHaveLength(3);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a quiet period is changed in its dialog and saved at once, as the whole quiet hours", async () => {
    const saved = {
      doNotDisturbUntil: null,
      quietHours: { timeZone: "Europe/Berlin", periods: [{ days: [1, 2, 3, 4, 5], start: "21:00", end: "07:00" }] },
      state: { active: false, reason: null, until: null, nextStart: null },
    };
    const { context, tab, errors, seen } = await open("quiet", "/me/notifications", {
      "PATCH /api/me/notifications/quiet": [{ json: saved }],
    });
    try {
      await tab.getByRole("button", { name: "Edit quiet hours" }).click();
      const editor = dialog(tab);
      await editor.locator('[data-k2-part="Select"]').first().click();
      await tab.getByRole("option", { name: "21:00" }).click();
      await editor.getByRole("button", { name: "Save" }).click();
      await editor.waitFor({ state: "detached" });
      const body = seen.find((entry) => entry.method === "PATCH")?.body as { quietHours: typeof saved.quietHours };
      expect(body.quietHours).toEqual(saved.quietHours);
      // the row shows the saved period; there is no second "Save" for the quiet hours any more
      await tab.getByText("21:00–07:00").first().waitFor();
      expect(await tab.getByRole("button", { name: "Save" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("do not disturb pauses until a chosen day and time in the person's zone, and refuses a time in the past", async () => {
    const { context, tab, errors, seen } = await open("quiet", "/me/notifications", {
      "PATCH /api/me/notifications/quiet": [
        {
          json: {
            doNotDisturbUntil: "2026-11-27T13:30:00.000Z",
            quietHours: { timeZone: "Europe/Berlin", periods: [{ days: [1, 2, 3, 4, 5], start: "22:00", end: "07:00" }] },
            state: { active: true, reason: "doNotDisturb", until: "2026-11-27T13:30:00.000Z", nextStart: null },
          },
        },
      ],
    });
    try {
      await tab.getByRole("button", { name: "Not paused", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Custom date…" }).click();
      const picker = dialog(tab);
      // the pinned clock is 24 November 2026, 11:00 in Berlin: earlier days cannot be picked
      expect(await picker.locator('[data-value="2026-11-23"]').getAttribute("aria-disabled")).toBe("true");
      await picker.locator('[data-value="2026-11-24"]').click();
      // the time is core's time input: hour, minute and (in English) AM/PM as segments, typed in order
      const hour = picker.getByRole("group", { name: "Time" }).locator('[data-type="hour"]');
      await hour.focus();
      await tab.keyboard.type("0900a");
      await picker.getByRole("button", { name: "Apply" }).click();
      await picker.getByText("Choose a time in the future.").waitFor();
      expect(seen.filter((entry) => entry.method === "PATCH")).toEqual([]);
      await picker.locator('[data-value="2026-11-27"]').click();
      await hour.focus();
      await tab.keyboard.type("0230p");
      await picker.getByRole("button", { name: "Apply" }).click();
      await picker.waitFor({ state: "detached" });
      const body = seen.find((entry) => entry.method === "PATCH")?.body as { doNotDisturbUntil: string };
      expect(body.doNotDisturbUntil).toBe("2026-11-27T13:30:00.000Z");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});

test("a passkey deletion starts only after its question is accepted", async () => {
  const { context, tab, seen, errors } = await open("security", "/me/security", {
    "DELETE /api/me/passkeys/00000000-0000-4000-8000-000000000201": [{ status: 403, json: { code: "FORBIDDEN" } }],
  });
  try {
    const remove = tab.getByRole("button", { name: "Delete Arbeitslaptop", exact: true });
    await remove.click();
    expect(await remove.getAttribute("aria-busy")).toBeNull();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
    expect(seen.filter((request) => request.method === "DELETE")).toHaveLength(0);
    await remove.click();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await tab.getByText(/This sign-in cannot manage passkeys/).waitFor();
    expect(seen.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("a last-administrator passkey refusal explains the safeguard and keeps the key", async () => {
  const { context, tab, seen, errors } = await open("security", "/me/security", {
    "DELETE /api/me/passkeys/00000000-0000-4000-8000-000000000201": [
      { status: 409, json: { code: "LAST_ADMIN", message: "Raw service text" } },
    ],
  });
  try {
    await tab.getByRole("button", { name: "Delete Arbeitslaptop", exact: true }).click();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await tab
      .getByText("Keep an active administrator without an expiry date and with a working sign-in method.", { exact: true })
      .waitFor();
    expect(await tab.getByRole("button", { name: "Delete Arbeitslaptop", exact: true }).count()).toBe(1);
    expect(seen.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

// The two dialogs of "My account" that ask a question with cards. `CLOUD_ACCOUNT_SHOTS=<dir>` also saves pictures.
const shots = process.env.CLOUD_ACCOUNT_SHOTS;
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: resolve(shots, `${name}.png`) });
};
const words = {
  en: {
    connect: "Connect a tool",
    other: "Another tool, or with an API key",
    copy: /^Copy: /,
    done: "Done",
    extendUntil: "Extend until",
    extendFailed: "Failed to extend account.",
    extended: "Account extended until",
  },
  de: {
    connect: "Werkzeug verbinden",
    other: "Anderes Werkzeug oder mit API-Schlüssel",
    copy: /^Kopieren: /,
    done: "Fertig",
    extendUntil: "Bis",
    extendFailed: "Das Konto konnte nicht verlängert werden.",
    extended: "Konto bis",
  },
};

for (const lang of ["en", "de"] as const)
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const at = `${width} px, ${lang}`;
    const w = words[lang];
    const view = { lang, width, height };

    test(`${at}: each tool shows its two commands, copied as shown, and nothing in the dialog moves`, async () => {
      const { context, tab, errors } = await open("security", "/me/security", {}, undefined, view);
      try {
        await tab.evaluate(() => {
          const copied: string[] = [];
          Reflect.set(window, "__copied", copied);
          Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void copied.push(text) } });
        });
        await tab.getByRole("button", { name: w.connect }).click();
        const mcp = "https://cloud.example.test/api/mcp/v1";
        const before = await dialogPlaces(dialog(tab));
        for (const [tool, commands] of [
          ["Terminal", ["curl -fsSL https://cloud.example.test/cli | sh", "cld login --server https://cloud.example.test"]],
          ["Codex", [`codex mcp add cloud --url ${mcp}`, "codex mcp login cloud --scopes read,write,offline_access"]],
          ["Claude Code", [`claude mcp add --transport http --scope user cloud ${mcp}`, "claude mcp login cloud"]],
          [
            w.other,
            [
              mcp,
              `codex mcp add cloud --url ${mcp} --bearer-token-env-var CLOUD_API_KEY`,
              `claude mcp add --transport http --scope user cloud ${mcp} --header "Authorization: Bearer $CLOUD_API_KEY"`,
            ],
          ],
        ] as const) {
          if (tool === w.other) await dialog(tab).getByRole("button", { name: tool }).click();
          else await dialog(tab).getByRole("radio", { name: tool }).check();
          const copy = dialog(tab).getByRole("button", { name: w.copy });
          expect(await copy.count()).toBe(commands.length);
          for (const [index, command] of commands.entries()) {
            expect(await dialog(tab).locator("dd:visible").nth(index).innerText()).toBe(command);
            await copy.nth(index).click();
            expect(await tab.evaluate(() => (Reflect.get(window, "__copied") as string[]).at(-1))).toBe(command);
          }
          await dialog(tab)
            .locator(".k2-dialog-body")
            .evaluate((body) => body.scrollTo(0, 0));
          expect({ tool, ...(await dialogPlaces(dialog(tab))) }).toEqual({ tool, ...before });
          expect((await measureV2Layout(tab, { root: ".k2-dialog" })).problems).toEqual([]);
          await shoot(tab, `connect-${tool === w.other ? "other" : tool.toLowerCase().replace(" ", "-")}-${lang}-${width}`);
        }
        await dialog(tab).getByRole("button", { name: w.done }).click();
        await dialog(tab).waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${at}: extending one's own account names the new last day first, and an error keeps the dialog`, async () => {
      const { context, tab, errors, seen } = await open(
        "extend",
        "/me",
        {
          "POST /api/me/account-extension": [
            { status: 400, json: { message: "Server text" } },
            { json: { message: "ok", newExpiry: "2027-11-24T10:00:00.000Z" } },
          ],
        },
        undefined,
        view,
      );
      try {
        await tab.getByRole("button", { name: "Extend", exact: true }).click();
        const until = lang === "de" ? "24. Nov. 2027" : "Nov 24, 2027";
        const extend = dialog(tab).getByRole("button", { name: `${w.extendUntil} ${until}` });
        await extend.waitFor();
        expect(seen).toEqual([]);
        const before = await dialogPlaces(dialog(tab));
        await shoot(tab, `extend-own-${lang}-${width}`);
        await extend.click();
        await dialog(tab).getByRole("status").getByText(w.extendFailed).waitFor();
        expect(await dialogPlaces(dialog(tab))).toEqual(before);
        await shoot(tab, `extend-own-refused-${lang}-${width}`);
        await extend.click();
        await dialog(tab).getByText(`${w.extended} ${until}`).waitFor();
        expect(seen).toEqual(Array.from({ length: 2 }, () => ({ method: "POST", path: "/api/me/account-extension", body: null })));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
  }
