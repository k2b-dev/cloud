import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout, settled } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { cloudShellSheets } from "../../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import { proxyAuthService } from "../service";
import { fixtureClients, fixtureFigures, fixtureList, type ProxyAuthFixtureData } from "./_components/proxy-auth-fixture-data";

// The real page in the Cloud shell, from invented clients: its first HTML with the shell's own stylesheets, fonts
// (Plex) and icons keeps the v2 layout rules at 1440 and 390 px, with its own entry current in the admin navigation; its
// dialogs open in the same frame. `CLOUD_PROXY_AUTH_SHELL_SHOTS=<dir>` also saves light pictures.
const root = mkdtempSync(join(tmpdir(), "proxy-auth-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");
// after the compiler is registered: the navigation module renders JSX
const { adminNavigation } = await import("@k2b/cloud/ssr");
const shots = process.env.CLOUD_PROXY_AUTH_SHELL_SHOTS;
const ui = resolve(import.meta.dir, "../../../../../../packages/ui");

const user = {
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
} satisfies User;

// This app as the registry lists it, so the admin navigation has its entry and marks it current.
const runtime = {
  apps: [
    {
      id: "proxy-auth",
      name: "Proxy Auth",
      icon: "ti ti-load-balancer",
      description: "",
      presentation: { baseLocale: "en", translations: { de: { name: "Proxy-Authentifizierung" } } },
      adminHref: "/admin/proxy-auth",
      routes: ["/admin/proxy-auth"],
    },
  ],
} as unknown as CloudRuntime;

const pages = (data: ProxyAuthFixtureData) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("user", user);
    c.set("runtime", runtime);
    await next();
  });
  app.get("/admin/proxy-auth", async (c, next) => {
    if (c.req.query("nav") === "") return c.json(adminNavigation(c));
    await next();
  });
  app.get("/admin/proxy-auth", ...handler);
  const spies = () => [
    stubRailSnapshot(),
    spyOn(services, "get").mockResolvedValue("cloud.example.test" as never),
    spyOn(proxyAuthService.client, "list").mockImplementation(async (config) =>
      fixtureList(fixtureClients(data), config?.filter?.query, config?.pagination?.page),
    ),
    spyOn(proxyAuthService.client, "summary").mockResolvedValue(fixtureFigures(fixtureClients(data))),
  ];
  return {
    /** The first HTML of an address, as the page renders it for invented clients. */
    html: async (search: string) => {
      const stubs = spies();
      try {
        return await (await app.request(`/admin/proxy-auth${search}`, { headers: { "Accept-Language": "de" } })).text();
      } finally {
        for (const stub of stubs) stub.mockRestore();
      }
    },
    /** The admin navigation the page got, for the screen a harness renders into it. */
    nav: async () => await (await app.request("/admin/proxy-auth?nav", { headers: { "Accept-Language": "de" } })).text(),
  };
};

/** The screen's shell harness: the fixture rendered into the real page's island. */
const buildShellHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "_components/ProxyAuthScreen.shell-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-proxy-auth-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "Proxy Auth shell harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "proxy-auth", css: resolve(import.meta.dir, "../styles/app.css") }, import.meta.dir),
  );
  harness = await buildShellHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

describe("Proxy Auth in the Cloud shell", () => {
  const cases: [string, string, ProxyAuthFixtureData][] = [
    ["liste", "", "normal"],
    ["client-offen", "?client=00000000-0000-4000-8000-000000000004", "normal"],
    ["einrichtung", "?tab=setup", "normal"],
    ["leer", "", "empty"],
    ["worst-case", "", "worst"],
    ["suche", "?search=Standort%2001", "worst"],
    ["worst-case-offen", "?client=00000000-0000-4000-8000-000000000100", "worst"],
    // another script, opened
    ["worst-case-schrift", "?client=00000000-0000-4000-8000-000000000151", "worst"],
  ];
  // One test for each case: each stays far from its limit, and a slow one names itself (#6799).
  for (const [name, search, data] of cases)
    test(`${name}: the first picture keeps the v2 rules at every width`, async () => {
      const html = await pages(data).html(search);
      for (const width of [1920, 1440, 1024, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: `/admin/proxy-auth${search}`, html, width });
        try {
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
          // the page's own entry is the current one in the admin navigation, not the overview
          if (width === 1440) expect(await tab.locator('[aria-current="page"]').first().innerText()).toMatch(/^Proxy/);
          if (shots) await tab.screenshot({ path: join(shots, `${name}-${width}.png`) });
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 120_000);

  test("creating a client opens its dialog in the shell's frame and shows the verify address once", async () => {
    const page = pages("normal");
    const html = await page.html("");
    const nav = (await page.nav()).replaceAll("<", "\\u003c");
    for (const width of [1440, 1024, 390]) {
      const { context, tab, errors } = await openShellPage(browser, assets, {
        path: "/admin/proxy-auth",
        html,
        width,
        extra: {
          html: `<script type="application/json" id="shell-nav">${nav}</script><script src="/__shell-harness.js"></script>`,
          files: {
            "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
            "/api/accounts/entities": {
              type: "application/json",
              // enough groups that the picker has hits beside the chosen one
              body: JSON.stringify({
                items: ["betrieb", "buchhaltung", "entwicklung", "haustechnik", "leitung", "verwaltung", "lager", "werkstatt"].map(
                  (name) => ({ kind: "group", group: { id: `g-${name}`, name } }),
                ),
              }),
            },
            // the service answers a create with the whole client, as the API does
            "/api/proxy-auth": {
              type: "application/json",
              body: JSON.stringify({
                id: "00000000-0000-4000-8000-000000000999",
                name: "Wiki",
                clientId: "pa_wiki",
                description: null,
                allowedGroups: [{ id: "00000000-0000-4000-8000-0000000000b1", name: "betrieb", provider: "local" }],
                createdAt: "2026-11-26T09:00:00.000Z",
              }),
            },
          },
        },
      });
      try {
        await tab.getByRole("button", { name: "Neuer Client" }).first().click();
        const dialog = tab.getByRole("dialog");
        await dialog.getByRole("textbox", { name: "Clientname" }).fill("Wiki");
        await dialog.getByRole("combobox", { name: /Zulässige Gruppen/ }).fill("be");
        await tab.getByRole("option", { name: "Betrieb" }).click();
        if (shots) await tab.screenshot({ path: join(shots, `dialog-neuer-client-${width}.png`) });
        await dialog.getByRole("button", { name: "Erstellen" }).click();
        const done = tab.getByRole("dialog", { name: "Client erstellt" });
        await done.getByText("https://cloud.example.test/proxy-auth/verify/pa_wiki", { exact: true }).waitFor();
        await settled(tab);
        // the new client stands at the end of the list behind its dialog, opened by its id like every other row
        await tab.evaluate(() => {
          for (let part = document.querySelector("[data-k2-workspace] [data-virtual-index]"); part; part = part.parentElement)
            if (/^(auto|scroll)$/.test(getComputedStyle(part).overflowY)) part.scrollTop = part.scrollHeight;
        });
        await settled(tab);
        expect(await tab.locator("[data-k2-workspace]").getByText("Wiki", { exact: true }).count()).toBeGreaterThan(0);
        expect(await tab.locator('a[href="/admin/proxy-auth?client=00000000-0000-4000-8000-000000000999"]').count()).toBeGreaterThan(0);
        if (shots) await tab.screenshot({ path: join(shots, `dialog-client-angelegt-${width}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);
});
