import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page, Request } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { pinPageClock } from "./account-pages.test-fixture";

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
beforeAll(async () => {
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
  await browser?.close();
});

type Answer = { status?: number; json: unknown } | "abort";
type Api = Record<string, Answer[]>;
type Seen = { method: string; path: string; body: unknown }[];

const page = (screen: string) =>
  `<!doctype html><html lang="en" class="light" data-screen="${screen}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>` +
  `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

/** Opens a screen at `address`; `api` answers "METHOD /path" in order, everything else is a 404. */
const open = async (screen: string, address: string, api: Api, clock?: Date) => {
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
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
    if (request.isNavigationRequest()) return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(screen) });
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

const PINNED = "2026-11-24T10:00:00.000Z";
const dialog = (tab: Page) => tab.locator('[data-k2-part="Dialog"]');
/** The visible toast. Its text also stands in the announcer for screen readers, where a page-wide search finds it twice. */
const toasts = (tab: Page) => tab.getByRole("region", { name: "Notifications" });

describe("account deeds on v2", () => {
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

  test("a new API key shows its token once with a copy button, and the dialog does not close on a stray press", async () => {
    const token = "cld_test_4f7c1e0b9a2d4c6e8f00112233445566";
    const { context, tab, errors, seen } = await open("keys", "/me/security?view=keys", {
      "POST /api/me/api-keys": [
        {
          status: 201,
          json: {
            token,
            credential: {
              id: "00000000-0000-4000-8000-000000000109",
              serviceAccountId: "00000000-0000-4000-8000-000000000102",
              name: "CI",
              kind: "api_token",
              status: "active",
              tokenPrefix: "cld_test",
              scopes: [],
              expiresAt: null,
              lastUsedAt: null,
              createdBy: null,
              createdAt: "2026-11-24T10:00:00.000Z",
              revokedAt: null,
              revokedBy: null,
            },
          },
        },
      ],
    });
    try {
      await tab.getByRole("button", { name: "Create key" }).first().click();
      await dialog(tab).getByRole("textbox").fill("CI");
      await dialog(tab).getByRole("button", { name: "Create key" }).click();
      await dialog(tab).getByText(token).waitFor();
      const outline = await describeV2Page(tab, "#root");
      expect(outline).not.toContain("Problems (");
      const body = seen.find((entry) => entry.path === "/api/me/api-keys")?.body as { name: string; access: string; expiresAt: string };
      expect([body.name, body.access]).toEqual(["CI", "full"]);
      // 15 minutes ahead by default, from the page's pinned clock
      expect(Math.round((Date.parse(body.expiresAt) - Date.parse(PINNED)) / 60_000)).toBe(15);
      await tab.mouse.click(5, 5);
      expect(await dialog(tab).getByText(token).isVisible()).toBe(true);
      await dialog(tab).getByRole("button", { name: "Done" }).click();
      await dialog(tab).waitFor({ state: "detached" });
      // the token lived only in the dialog
      expect(await tab.getByText(token).count()).toBe(0);
      expect(await tab.getByText("CI", { exact: true }).count()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a short key resumes with its chosen lifetime and name after confirming identity", async () => {
    const { context, tab, errors, seen, navigations } = await open("keys", "/me/security?view=keys", {
      "POST /api/me/api-keys": [
        { status: 403, json: { code: "REAUTHENTICATE" } },
        { status: 500, json: { code: "INTERNAL" } },
      ],
    });
    try {
      await tab.getByRole("button", { name: "Create key" }).first().click();
      await dialog(tab).getByRole("textbox").fill("Preview");
      await dialog(tab).locator('[data-k2-part="Select"]').click();
      await tab.getByRole("option", { name: "1 hour" }).click();
      await dialog(tab).getByRole("button", { name: "Create key" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Confirm identity" }).click();
      await eventually(() => navigations.length === 1);
      const target = new URL(navigations[0]!, origin);
      const redirect = target.searchParams.get("redirectTo");
      expect(redirect).toBe("/me/security?view=keys&create=api-key&reauthenticate=1");
      // The intercepted request precedes the browser's navigation. Return only after the login document has loaded.
      await tab.waitForURL(target.href);
      await tab.goto(origin + redirect);
      await dialog(tab).getByText("1 hour", { exact: true }).waitFor();
      expect(await dialog(tab).getByRole("textbox").inputValue()).toBe("Preview");
      expect(new URL(tab.url()).search).toBe("?view=keys");
      expect(seen).toHaveLength(1);
      await dialog(tab).getByRole("button", { name: "Create key" }).click();
      await eventually(() => seen.length === 2);
      expect(seen[1]?.body).toMatchObject({ name: "Preview", access: "full" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("account search finds the API keys page and keeps the full destination", async () => {
    const { context, tab, errors } = await open("security", "/me/security", {});
    try {
      await tab.getByRole("button", { name: "Find a setting" }).first().click();
      await dialog(tab).getByRole("searchbox").fill("token");
      const item = dialog(tab).getByRole("link", { name: "API keys" });
      expect(await item.getAttribute("href")).toBe("/me/security?view=keys");
      await item.click();
      await tab.waitForURL((url) => url.searchParams.get("view") === "keys");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a key until a chosen day works through the end of that day in the person's zone; no day sends nothing", async () => {
    const { context, tab, errors, seen } = await open("keys", "/me/security?view=keys", {
      "POST /api/me/api-keys": [{ status: 500, json: { code: "INTERNAL" } }],
    });
    try {
      await tab.getByRole("button", { name: "Create key" }).first().click();
      await dialog(tab).getByRole("textbox").first().fill("Backup");
      await dialog(tab).locator('[data-k2-part="Select"]').click();
      await tab.getByRole("option", { name: "Custom date…" }).click();
      const day = dialog(tab).getByRole("textbox", { name: "Expires on" });
      await day.waitFor();
      // without a day the key is not created
      await dialog(tab).getByRole("button", { name: "Create key" }).click();
      await dialog(tab).getByText("Choose a day in the future.").waitFor();
      expect(seen.filter((entry) => entry.path === "/api/me/api-keys")).toEqual([]);
      await day.fill("12/15/2026");
      await day.press("Enter");
      await dialog(tab).getByRole("button", { name: "Create key" }).click();
      await eventually(() => seen.some((entry) => entry.path === "/api/me/api-keys"));
      const body = seen.find((entry) => entry.path === "/api/me/api-keys")?.body as { expiresAt: string };
      // 15 December 2026, 23:59:59.999 in Berlin (UTC+1)
      expect(body.expiresAt).toBe("2026-12-15T22:59:59.999Z");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a key until a day that is no date is not created, whatever day stood there before", async () => {
    const { context, tab, errors, seen } = await open("keys", "/me/security?view=keys", {
      "POST /api/me/api-keys": [{ status: 500, json: { code: "INTERNAL" } }],
    });
    try {
      await tab.getByRole("button", { name: "Create key" }).first().click();
      await dialog(tab).getByRole("textbox").first().fill("Backup");
      await dialog(tab).locator('[data-k2-part="Select"]').click();
      await tab.getByRole("option", { name: "Custom date…" }).click();
      const day = dialog(tab).getByRole("textbox", { name: "Expires on" });
      const create = dialog(tab).getByRole("button", { name: "Create key" });
      const keys = () => seen.filter((entry) => entry.path === "/api/me/api-keys");
      for (const before of ["12/15/2026", ""]) {
        await day.fill(before);
        await day.press("Tab");
        await day.fill("11/31/2026");
        await create.click();
        await settled(tab);
        expect(keys()).toEqual([]);
        await dialog(tab)
          .getByText(/^Not a date/)
          .waitFor();
        expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
      }
      await day.fill("12/16/2026");
      await create.click();
      await eventually(() => keys().length === 1);
      expect((keys()[0]?.body as { expiresAt: string }).expiresAt).toBe("2026-12-16T22:59:59.999Z");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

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
