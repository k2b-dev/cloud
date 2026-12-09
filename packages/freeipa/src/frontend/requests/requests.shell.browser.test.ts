import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { cloudShellSheets } from "../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, launchHookMs, settled } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import * as requests from "../../backend/requests";
import { requestDeps } from "../../backend/requests/deps";

// The request page, its confirmation and the administrators' list in the real shell, from invented requests: the first
// HTML with the shell's own stylesheets, and what a click opens through the real screens. They keep the v2 layout rules
// at 1440 and 390 px. `CLOUD_FREEIPA_REQUEST_SHOTS=<dir>` also saves what the window shows, light and at 1440 dark.
const root = mkdtempSync(join(tmpdir(), "freeipa-requests-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { requestsPage } = await import("./requests.page");
const { confirmPage, requestPage } = await import("./request.page");
// after the compiler is registered: the navigation module renders JSX
const { freeipaNavigation } = await import("../navigation");
const shots = process.env.CLOUD_FREEIPA_REQUEST_SHOTS;
const ui = resolve(import.meta.dir, "../../../../ui");

const admin: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: "admin@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
// a person with a Cloud account of their own, who asks for FreeIPA
const jana: User = {
  ...admin,
  id: "33333333-3333-4333-8333-333333333333",
  uid: "jana",
  roles: ["user"],
  givenname: "Jana",
  sn: "Becker",
  displayName: "Jana Becker",
  mail: "jana.becker@example.test",
};

// This app as the registry lists it, so the admin navigation has its entry with the two sections.
const runtime = {
  apps: [
    {
      id: "freeipa",
      name: "FreeIPA",
      icon: "ti ti-server",
      description: "",
      adminHref: "/admin/freeipa",
      routes: ["/admin/freeipa", "/share/freeipa"],
      appearance: { accent: "#7e22ce" },
    },
  ],
} as unknown as CloudRuntime;

const request = (id: number, overrides: Partial<requests.AccountRequest>): requests.AccountRequest => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  account: null,
  handle: null,
  email: "person@example.test",
  givenName: "",
  familyName: "",
  displayName: null,
  phone: null,
  comment: null,
  status: "pending",
  failure: null,
  failureSource: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  ...overrides,
});

const waiting: requests.AccountRequest[] = [
  request(1, {
    givenName: "Grace",
    familyName: "Hopper",
    email: "grace.hopper@werkstatt.example",
    phone: "+49 30 1234567",
    comment: "Ich betreue ab Januar die Drucker in Halle 2 und brauche dafür Zugang zu den Hosts.",
    createdAt: "2026-11-28T08:12:00.000Z",
  }),
  request(2, {
    account: jana.id,
    handle: "jana",
    givenName: "Jana",
    familyName: "Becker",
    displayName: "Jana Becker",
    email: "jana.becker@example.test",
    createdAt: "2026-11-30T14:40:00.000Z",
  }),
  request(3, {
    givenName: "Maximiliane",
    familyName: "Sonnenschein-Beispielhausen",
    email: "maximiliane.sonnenschein-beispielhausen@fachbereich-informatik.example",
    failure: "directory_unavailable",
    createdAt: "2026-12-01T10:05:00.000Z",
  }),
  request(4, {
    givenName: "Tim",
    familyName: "Ott",
    email: "tim@example.test",
    status: "approving",
    createdAt: "2026-12-02T07:30:00.000Z",
  }),
];
// Core refused to move this person's account: it has a Linux identity that Core manages
const refusedByCore = request(5, {
  account: "44444444-4444-4444-8444-444444444444",
  handle: "jonas",
  givenName: "Jonas",
  familyName: "Weber",
  displayName: "Jonas Weber",
  email: "jonas.weber@example.test",
  status: "open",
  failure: "refused",
  failureSource: "local_linux_identity",
  createdAt: "2026-12-02T09:15:00.000Z",
});

type Visit = { path: string; user: User | null; list?: requests.AccountRequest[] | null; waits?: boolean };

/** The first HTML of a visit, as the pages render it from the invented requests. */
const firstHtml = async (visit: Visit) => {
  const spies = [
    stubRailSnapshot(),
    spyOn(requests, "listRequests").mockImplementation(async () => {
      if (visit.list === null) throw new Error("database down");
      return { requests: visit.list ?? waiting, next: null };
    }),
    spyOn(requests, "requestOf").mockResolvedValue(visit.waits ? waiting[1]! : null),
    spyOn(requestDeps, "accepting").mockResolvedValue(true),
    spyOn(auth, "browserSignIn").mockResolvedValue({ userId: jana.id, sid: "s", authEpoch: 1 } as never),
    spyOn(services, "requireConfirmedBrowserSignIn").mockResolvedValue({} as never),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      if (visit.user) {
        c.set("actor", { kind: "user", user: visit.user });
        c.set("user", visit.user);
      }
      c.set("runtime", runtime);
      await next();
    });
    app.get("/admin/freeipa/requests", async (c, next) => {
      if (c.req.query("nav") === "") return c.json(freeipaNavigation(c, "requests"));
      await next();
    });
    app.get("/admin/freeipa/requests", ...requestsPage);
    app.get("/share/freeipa/request", ...requestPage);
    app.get("/share/freeipa/request/confirm", ...confirmPage);
    // as beside a Core that serves v2.css: the visitor pages stand in the Empfang frame
    const response = await withCoreStylesheet(() => app.request(visit.path, { headers: { "Accept-Language": "de" } }));
    expect(response.status).toBe(200);
    return await response.text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The screens of this page, built for the browser: the harness renders them into the page's island. */
const buildShellHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "requests.shell-harness.port.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-freeipa-requests-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "Requests shell harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "freeipa", css: resolve(import.meta.dir, "../../styles/app.css"), v2Page: true }, import.meta.dir),
  );
  harness = await buildShellHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Measures the open page and saves its picture; at 1440 also dark. */
const check = async (tab: Page, name: string, width: number, rootSelector: string) => {
  const layout = await measureV2Layout(tab, { root: rootSelector });
  expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
  expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (!shots) return;
  await tab.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
  if (width !== 1440) return;
  await tab.evaluate(() => document.documentElement.classList.replace("light", "dark"));
  await settled(tab);
  await tab.screenshot({ path: join(shots, `${name}-dark-${width}.png`) });
};

describe("account requests in the Cloud shell", () => {
  test("the first pictures keep the v2 rules at 1440 and 390 px", async () => {
    const cases: [string, Visit, string][] = [
      ["liste", { path: "/admin/freeipa/requests", user: admin }, "[data-k2-workspace]"],
      ["liste-leer", { path: "/admin/freeipa/requests", user: admin, list: [] }, "[data-k2-workspace]"],
      ["liste-fehler", { path: "/admin/freeipa/requests", user: admin, list: null }, "[data-k2-workspace]"],
      ["antrag", { path: "/share/freeipa/request", user: null }, ".minimal-reception-task"],
      ["antrag-konto", { path: "/share/freeipa/request", user: jana }, ".minimal-reception-task"],
      ["antrag-wartet", { path: "/share/freeipa/request", user: jana, waits: true }, ".minimal-reception-task"],
      ["bestaetigen", { path: "/share/freeipa/request/confirm?token=abc", user: null }, ".minimal-reception-task"],
      ["link-ungueltig", { path: "/share/freeipa/request/confirm", user: null }, ".minimal-reception-task"],
    ];
    for (const [name, visit, rootSelector] of cases) {
      const html = await firstHtml(visit);
      for (const width of [1440, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: visit.path, html, width });
        try {
          await check(tab, name, width, rootSelector);
          // on the phone every request keeps its email, also one whose state stands before it
          if (name === "liste" && width === 390)
            for (const request of waiting)
              expect(await tab.getByText(request.email, { exact: false }).filter({ visible: true }).count()).toBe(1);
          // a long name that opens the request ends in "…" inside its column, like a link's (#ui: the button cuts itself)
          if (name === "liste")
            expect(
              await tab.evaluate(() =>
                Array.from(document.querySelectorAll<HTMLElement>("td .k2-row-open[type=button]")).map((open) => {
                  const line = open.parentElement!.getBoundingClientRect();
                  return getComputedStyle(open).textOverflow === "ellipsis" && open.getBoundingClientRect().right <= line.right + 0.5;
                }),
              ),
            ).toEqual([true, true, true, true]);
          if (name === "liste" && width === 1440)
            expect(await tab.locator('[aria-current="page"]').first().innerText()).toBe("Kontoanträge");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 300_000);

  test("a request opens to approve or decline it; the form answers in its own place", async () => {
    const nav = JSON.parse(await firstHtml({ path: "/admin/freeipa/requests?nav", user: admin }));
    const list = await firstHtml({ path: "/admin/freeipa/requests", user: admin });
    const form = await firstHtml({ path: "/share/freeipa/request", user: null });
    const cases = [
      ["pruefen", "/admin/freeipa/requests", list, "RequestsScreen.island.tsx", { nav, initial: { requests: waiting, next: null } }],
      ["ablehnen", "/admin/freeipa/requests", list, "RequestsScreen.island.tsx", { nav, initial: { requests: waiting, next: null } }],
      ["angehalten", "/admin/freeipa/requests", list, "RequestsScreen.island.tsx", { nav, initial: { requests: waiting, next: null } }],
      ["konto-vergeben", "/admin/freeipa/requests", list, "RequestsScreen.island.tsx", { nav, initial: { requests: waiting, next: null } }],
      [
        "cloud-abgelehnt",
        "/admin/freeipa/requests",
        list,
        "RequestsScreen.island.tsx",
        { nav, initial: { requests: [...waiting, refusedByCore], next: null } },
      ],
      [
        "antrag-linux-identitaet",
        "/share/freeipa/request",
        form,
        "RequestScreen.port.island.tsx",
        {
          view: {
            kind: "form",
            signedIn: true,
            givenName: "Jonas",
            familyName: "Weber",
            displayName: "Jonas Weber",
            reauthenticateHref: null,
          },
          accent: "#7e22ce",
        },
      ],
      [
        "zurueckziehen-abgelehnt",
        "/share/freeipa/request",
        form,
        "RequestScreen.port.island.tsx",
        { view: { kind: "waiting", createdAt: "2026-12-01T09:00:00.000Z" }, accent: "#7e22ce" },
      ],
      [
        "antrag-fehler",
        "/share/freeipa/request",
        form,
        "RequestScreen.port.island.tsx",
        {
          view: { kind: "form", signedIn: false, givenName: "", familyName: "", displayName: "", reauthenticateHref: null },
          accent: "#7e22ce",
        },
      ],
      [
        "antrag-gesendet",
        "/share/freeipa/request",
        form,
        "RequestScreen.port.island.tsx",
        {
          view: { kind: "form", signedIn: false, givenName: "", familyName: "", displayName: "", reauthenticateHref: null },
          accent: "#7e22ce",
        },
      ],
    ] as const;
    for (const [name, path, html, island, props] of cases) {
      for (const width of [1440, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, {
          path,
          html,
          width,
          extra: {
            html: `<script type="application/json" id="harness-props">${json({ island, props })}</script><script src="/__shell-harness.js"></script>`,
            files: {
              "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
              "POST /api/freeipa/requests/public": { type: "application/json", body: JSON.stringify({ requested: true }) },
              // a Cloud account's username is taken in FreeIPA; an administrator already works on the waiting request
              "POST /api/freeipa/requests/00000000-0000-4000-8000-000000000002/approve": {
                type: "application/json",
                status: 409,
                body: JSON.stringify({ code: "handle_taken", suggestion: "jana2" }),
              },
              "DELETE /api/freeipa/requests/mine": { type: "application/json", body: JSON.stringify({ withdrawn: false }) },
              // Core keeps an account with a Linux identity it manages
              "POST /api/freeipa/requests/mine": {
                type: "application/json",
                status: 409,
                body: JSON.stringify({ code: "refused", source: "local_linux_identity" }),
              },
            },
          },
        });
        try {
          if (name === "pruefen" || name === "ablehnen" || name === "angehalten") {
            await tab
              .getByRole("button", { name: name === "angehalten" ? /^Maximiliane/ : "Grace Hopper" })
              .filter({ visible: true })
              .first()
              .click();
            await tab.getByRole("dialog").waitFor();
            if (name === "ablehnen") await tab.getByRole("dialog").getByRole("button", { name: "Ablehnen" }).click();
          } else if (name === "konto-vergeben") {
            await tab.getByRole("button", { name: "Jana Becker" }).filter({ visible: true }).first().click();
            await tab.getByRole("dialog").getByRole("button", { name: "Genehmigen" }).click();
            // no username field for an account: the refusal stands in the notice
            await tab.getByText("Ein FreeIPA-Benutzer hat schon den Benutzernamen dieser Person.", { exact: false }).waitFor();
            expect(await tab.getByRole("dialog").getByRole("textbox").count()).toBe(0);
          } else if (name === "cloud-abgelehnt") {
            // the stopped approval names Core's reason, not the generic refusal
            await tab.getByRole("button", { name: "Jonas Weber" }).filter({ visible: true }).first().click();
            await tab.getByRole("dialog").getByText("Das Cloud-Konto der Person hat eine Linux-Identität", { exact: false }).waitFor();
            expect(await tab.getByText("Die Cloud hat das Konto abgelehnt.", { exact: false }).count()).toBe(0);
          } else if (name === "antrag-linux-identitaet") {
            await tab.getByRole("checkbox").check();
            await tab.getByRole("button", { name: "Antrag senden" }).click();
            const refusal = tab.getByText("Dein Cloud-Konto hat eine Linux-Identität", { exact: false });
            await refusal.waitFor();
            // on the phone the refusal stands below the button; the picture shows it
            await refusal.scrollIntoViewIfNeeded();
            expect(await tab.getByText("Der Antrag wurde nicht gesendet.", { exact: false }).count()).toBe(0);
          } else if (name === "zurueckziehen-abgelehnt") {
            await tab.getByRole("button", { name: "Antrag zurückziehen" }).click();
            await tab.getByRole("alertdialog").getByRole("button", { name: "Antrag zurückziehen" }).click();
            await tab.getByText("Er lässt sich nicht mehr zurückziehen.", { exact: false }).waitFor();
            expect(await tab.getByText("Dein Antrag wartet").count()).toBe(1);
          } else if (name === "antrag-fehler") {
            await tab.getByRole("button", { name: "Antrag senden" }).click();
          } else {
            await tab.getByRole("textbox", { name: /^Vorname/ }).fill("Grace");
            await tab.getByRole("textbox", { name: /^Nachname/ }).fill("Hopper");
            await tab.getByRole("textbox", { name: /^E-Mail/ }).fill("grace.hopper@werkstatt.example");
            await tab.getByRole("checkbox").check();
            await tab.getByRole("button", { name: "Antrag senden" }).click();
            await tab.getByText("Schau in dein Postfach").waitFor();
          }
          await settled(tab);
          // an open request is measured in its dialog, whose column its notice spans
          await check(tab, name, width, path.startsWith("/admin") ? "[role=dialog]" : ".minimal-reception-task");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 180_000);

  test("the next page loads at the list's end by itself, and a failed read again is tried again as one", async () => {
    const nav = JSON.parse(await firstHtml({ path: "/admin/freeipa/requests?nav", user: admin }));
    const list = await firstHtml({ path: "/admin/freeipa/requests", user: admin });
    const later = request(5, { givenName: "Ada", familyName: "Lovelace", email: "ada@example.test" });
    const { context, tab, errors } = await openShellPage(browser, assets, {
      path: "/admin/freeipa/requests",
      html: list,
      width: 1440,
      extra: {
        html: `<script type="application/json" id="harness-props">${json({
          island: "RequestsScreen.island.tsx",
          props: { nav, initial: { requests: waiting, next: "page-2" } },
        })}</script><script src="/__shell-harness.js"></script>`,
        files: {
          "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
          [`POST /api/freeipa/requests/${waiting[0]?.id}/approve`]: {
            type: "application/json",
            body: JSON.stringify({ handle: "grace.hopper" }),
          },
          // the next page, which the table asks for as soon as the list's end is in view
          "GET /api/freeipa/requests": { type: "application/json", body: JSON.stringify({ requests: [later], next: null }) },
        },
      },
    });
    try {
      // the list's end is in view, so the next page comes without a button
      await tab.getByRole("button", { name: "Ada Lovelace" }).filter({ visible: true }).first().waitFor();
      expect(await tab.getByRole("button", { name: "Mehr laden" }).count()).toBe(0);
      // every read of the whole list from here on, by its query; the first one (after the decision) waits for the test
      const reads: string[] = [];
      let answer: (status: number) => void = () => {};
      const held = new Promise<number>((resolve) => {
        answer = resolve;
      });
      await tab.route(
        (url) => url.pathname === "/api/freeipa/requests",
        async (route) => {
          reads.push(new URL(route.request().url()).search);
          const status = reads.length === 1 ? await held : 200;
          await route.fulfill({
            status,
            contentType: "application/json",
            body: JSON.stringify({ requests: waiting.slice(1), next: null }),
          });
        },
      );
      const listRead = (url: string) => (new URL(url).pathname === "/api/freeipa/requests" ? new URL(url).search : null);
      const refreshing = tab.waitForRequest((request) => listRead(request.url()) === "");
      await tab.getByRole("button", { name: "Grace Hopper" }).filter({ visible: true }).first().click();
      await tab.getByRole("dialog").getByRole("button", { name: "Genehmigen" }).click();
      await refreshing;
      answer(500);
      const retry = tab.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(reads).toEqual([""]);
      const again = tab.waitForRequest((request) => listRead(request.url()) === "");
      await retry.click();
      await again;
      await retry.waitFor({ state: "detached" });
      expect(reads).toEqual(["", ""]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);
});
