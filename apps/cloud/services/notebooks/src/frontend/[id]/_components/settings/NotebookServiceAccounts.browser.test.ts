import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { robotAvatarFromSeed } from "@k2b/cloud/contracts/avatar";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import type { Browser, Page, Route } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";

// The settings of a notebook as somebody who manages it and somebody with Edit see them, in a real browser against the
// answers of this file. Invented names only.
const root = resolve(import.meta.dir, "../../../../../../../../..");
const ui = resolve(root, "packages/ui");
const origin = "https://cloud.example.test";
const NOW = Date.parse("2026-08-11T10:00:00Z");
/** With a folder here the settings are also saved as pictures. */
const shots = process.env.NOTEBOOKS_SERVICE_ACCOUNT_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../../_components/AdminNotebooksAppSettings.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-notebook-service-accounts-test",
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
  if (!build.success) throw new AggregateError(build.logs, "The harness did not build");
  return build.outputs[0]!.text();
};
const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(root, "packages/cloud")))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let harness: string;
let css: string;
beforeAll(async () => {
  const [script, cloudCss, appCss, started] = await Promise.all([
    buildHarness(),
    buildCss(resolve(root, "packages/cloud/src/styles/global.css")),
    buildCss(resolve(import.meta.dir, "../../../../styles/app.css")),
    launchBrowser(),
  ]);
  harness = script;
  css = readFileSync(new URL(import.meta.resolve("@k2b/ui/v2.css")), "utf8") + cloudCss + appCss;
  browser = started;
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const uuid = (id: number) => `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const account = (id: number, name: string, level: "read" | "write" | "admin", more: object = {}) => ({
  id: uuid(id),
  name,
  avatarHash: null,
  status: "active",
  level,
  key: {
    id: uuid(900 + id),
    state: "active",
    createdAt: "2026-06-01T08:00:00Z",
    expiresAt: "2027-06-30T10:00:00Z",
    lastUsedAt: "2026-08-11T07:40:00Z",
  },
  managedBy: null,
  createdAt: "2026-06-01T08:00:00Z",
  ...more,
});
const accounts = [
  account(1, "Backup script", "write"),
  account(2, "Lobby screen", "read"),
  account(3, "Notebook Code", "write", {
    key: null,
    managedBy: { appId: "core", for: { type: "core.code", id: "code-1" }, lastRunAt: "2026-08-10T14:02:00Z" },
  }),
];
const entries = [
  {
    id: "entry-1",
    principal: { type: "user", userId: uuid(51) },
    displayName: "Mia Hoffmann",
    permission: "admin",
    createdAt: "2026-06-01T08:00:00Z",
  },
  {
    // An account of a person who may no longer manage the access here.
    id: "entry-2",
    principal: { type: "service_account", serviceAccountId: uuid(61) },
    displayName: "Night import",
    permission: "write",
    createdAt: "2026-06-01T08:00:00Z",
    serviceAccountOwner: "organization",
    atRest: true,
  },
];

const answer = (route: Route) => {
  const { pathname, searchParams } = new URL(route.request().url());
  const face = /^\/api\/accounts\/users\/([^/]+)\/avatar/u.exec(pathname)?.[1];
  if (face) return route.fulfill({ contentType: "image/svg+xml", body: renderAvatarSvg(robotAvatarFromSeed(face)) });
  if (pathname === "/api/resources/types/notebooks.notebook/service-accounts")
    return route.fulfill({ json: { path: "/api/notebooks/_cloud/service-accounts/notebook", levels: ["read", "write", "admin"] } });
  if (pathname === "/api/notebooks/_cloud/service-accounts/notebook/Book01")
    return route.fulfill({
      json: { items: accounts, pagination: { page: 1, per_page: 100, total: accounts.length, total_pages: 1, has_next: false } },
    });
  if (pathname === "/api/notebooks/Book01/access" && searchParams.get("ownAccounts") === "false") return route.fulfill({ json: entries });
  return route.fulfill({ status: 404, json: { message: "Not found" } });
};

const words = {
  en: { settings: "Notebook settings", access: "Access", accounts: "Service accounts", remove: "Delete" },
  de: { settings: "Notizbucheinstellungen", access: "Zugriff", accounts: "Dienstkonten", remove: "Löschen" },
};
type Look = { width: 1440 | 390; locale: "en" | "de" };
const looks: Look[] = [
  { width: 1440, locale: "en" },
  { width: 1440, locale: "de" },
  { width: 390, locale: "en" },
  { width: 390, locale: "de" },
];

const withSettings = async (
  { width, locale }: Look,
  { tab, manages = true }: { tab: string; manages?: boolean },
  run: (page: Page, asked: string[]) => Promise<void>,
) => {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390,
    hasTouch: width === 390,
    reducedMotion: "reduce",
    timezoneId: "Europe/Berlin",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.addInitScript((at) => {
      const RealDate = Date;
      class PinnedDate extends RealDate {
        constructor(...args: [] | [string | number]) {
          super(args[0] ?? at);
        }
        static override now() {
          return at;
        }
      }
      globalThis.Date = PinnedDate as DateConstructor;
    }, NOW);
    const errors = pageErrors(page);
    const asked: string[] = [];
    await page.route(`${origin}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith("/api/")) {
        asked.push(pathname);
        return answer(route);
      }
      if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
      if (pathname === "/styles.css") return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
      if (pathname.endsWith(".css") || pathname.endsWith(".woff2")) return route.fulfill({ path: resolve(ui, "dist", pathname.slice(1)) });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${locale}" class="light"><head><meta charset="utf-8"><title>Notebooks</title>` +
          '<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/styles.css"></head>' +
          '<body class="k2b-ui k2-ui" style="margin:0"><main id="root"></main><script src="/harness.js"></script></body></html>',
      });
    });
    await page.goto(`${origin}/`);
    await page.evaluate(([tab, manages]) => window.openBookSettings(tab, manages), [tab, manages] as const);
    await page.getByRole("dialog", { name: words[locale].settings }).waitFor();
    await run(page, asked);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const settings = (page: Page) => page.getByRole("dialog", { name: /^(Notebook settings|Notizbucheinstellungen)/ });
/** The parts of the settings: beside each other on a wide screen, a list to choose from on a phone. */
const parts = (page: Page, { width }: Look) =>
  width === 390
    ? settings(page).getByRole("combobox").first().locator("option").allTextContents()
    : settings(page).getByRole("tab").allTextContents();
/** Waits until the row of this name says `text`, and reads all of it. */
const line = async (page: Page, name: string, text: string) => {
  const row = settings(page).locator(".k2-row:visible").filter({ hasText: name }).filter({ hasText: text });
  await row.first().waitFor();
  return (await row.first().innerText()).replace(/\s+/g, " ");
};
const picture = async (page: Page, name: string, { width, locale }: Look) => {
  await settled(page);
  if (shots) await page.screenshot({ path: resolve(shots, `settings-${name}-${locale}-${width}.png`), animations: "disabled" });
};
/** Nothing wider than the screen, and no violation of WCAG 2.2 AA. */
const clean = async (page: Page) => {
  await settled(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    type Violation = { id: string; nodes: { target: string[] }[] };
    type Axe = { run: (context: Document, options: unknown) => Promise<{ violations: Violation[] }> };
    const result = await (Reflect.get(window, "axe") as Axe).run(document, {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return result.violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
  expect(violations).toEqual([]);
};

describe("the service accounts of a notebook", () => {
  test.each(looks)(
    "$locale at $width: a manager sees the programs of the notebook with the Code in one list",
    async (look) => {
      const german = look.locale === "de";
      await withSettings(look, { tab: "service-accounts" }, async (page) => {
        expect(await line(page, "Backup script", german ? "zuletzt" : "last used")).toContain(german ? "Darf bearbeiten" : "Can edit");
        expect(await line(page, "Lobby screen", german ? "zuletzt" : "last used")).toContain(german ? "Darf ansehen" : "Can view");
        expect(await line(page, "Notebook Code", "Code ·")).toContain(german ? "Darf bearbeiten" : "Can edit");
        expect((await parts(page, look)).map((part) => part.trim())).toContain(words[look.locale].accounts);
        await clean(page);
        await picture(page, "accounts", look);
      });
    },
    60_000,
  );

  test.each(looks)(
    "$locale at $width: the access shows an account from elsewhere, and that its entry rests",
    async (look) => {
      await withSettings(look, { tab: "access" }, async (page) => {
        await line(
          page,
          "Night import",
          look.locale === "de" ? "Ruht: Dieser Eintrag gibt gerade keinen Zugriff." : "Paused: this entry gives no access now.",
        );
        await picture(page, "access", look);
      });
    },
    60_000,
  );

  test.each(looks)(
    "$locale at $width: the question before deleting says that the service accounts end",
    async (look) => {
      await withSettings(look, { tab: "danger" }, async (page) => {
        await settings(page)
          .getByText(look.locale === "de" ? "Auch die Dienstkonten des Notizbuchs enden" : "Its service accounts end too")
          .waitFor();
        await picture(page, "delete", look);
      });
    },
    60_000,
  );

  test.each(looks)(
    "$locale at $width: somebody with Edit sees no section and asks for no accounts",
    async (look) => {
      await withSettings(look, { tab: "general", manages: false }, async (page, asked) => {
        await settled(page);
        const seen = (await parts(page, look)).map((part) => part.trim());
        expect(seen.length).toBeGreaterThan(1);
        for (const hidden of [words[look.locale].accounts, words[look.locale].access, words[look.locale].remove])
          expect(seen).not.toContain(hidden);
        expect(asked.filter((path) => path.includes("service-accounts"))).toEqual([]);
        await picture(page, "with-edit", look);
      });
    },
    60_000,
  );
});
