import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { User } from "@k2b/cloud/contracts";
import { defaultRailPreferences } from "@k2b/cloud/contracts/rail-preferences";
import * as services from "@k2b/cloud/services";
import { railPreferences } from "@k2b/cloud/services/rail-preferences";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { buildIslands } from "../../../../../../packages/ssr/src/build";
import { launchBrowser, launchHookMs, pageErrors } from "../../../../../../packages/ui/test/browser";
import { plexPreloads } from "../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// The mini game on Core's error pages, as people meet it: the page of the server with its running island, in the Cloud
// shell and in the frame of a page outside it. Pictures with CLOUD_ERROR_SHOTS.
setDefaultTimeout(60_000);
const repository = resolve(import.meta.dir, "../../../../../..");
const cloud = resolve(repository, "packages/cloud/src");
const root = mkdtempSync(join(tmpdir(), "core-error-pages-game-"));
// Island ids follow each file's path from the repository, the same root for the server's markup and the browser build.
registerSsrTestPlugin({ dev: true, rootDir: repository, componentRoots: [] });

const { ssr } = await import("../config");
const { withCoreStylesheet } = await import("../../../../../../packages/cloud/src/ssr/testing");
const { buildFontAssets } = await import("../../scripts/font-assets");
const { buildTablerIconAssets } = await import("../../scripts/tabler-assets");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_ERROR_SHOTS;

/** Invented demo account. */
const user: User = {
  id: "00000000-0000-4000-8000-000000000042",
  uid: "jbeispiel",
  roles: ["local", "user"],
  provider: "local",
  profile: "user",
  givenname: "Jonas",
  sn: "Beispiel",
  displayName: "Jonas Beispiel",
  mail: "jonas.beispiel@example.org",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

const app = new Hono()
  .use("*", async (c, next) => {
    c.set("user" as never, user as never);
    c.set("runtime" as never, { apps: [] } as never);
    await next();
  })
  .get("/gone", (c) => ssr.error(c, 404))
  .get("/broken", (c) => ssr.error(c, 503))
  .get("/visitor", (c) => ssr.error(c, 404, { layout: "minimal" }));

const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  spies.push(
    spyOn(services.coreSettings, "get").mockImplementation(async (key) => (key === "app.name" ? "Cloud" : undefined) as never),
    spyOn(railPreferences, "get").mockResolvedValue(defaultRailPreferences()),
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
});

let browser: Browser;
const sheets: Record<string, string> = {};
beforeAll(async () => {
  await buildIslands({
    pattern: "**/ErrorPageGame.island.tsx",
    cwd: repository,
    componentRoots: [join(cloud, "ssr")],
    outdir: join(root, "_ssr"),
    dev: true,
    verbose: false,
  });
  const entries = {
    app: resolve(import.meta.dir, "../styles/app.css"),
    global: join(cloud, "styles/global.css"),
    v2: join(cloud, "styles/v2-page.css"),
  };
  for (const [name, entry] of Object.entries(entries)) {
    const built = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
    const [sheet] = built.outputs;
    if (!built.success || !sheet) throw new AggregateError(built.logs, `Could not compile ${name}.css.`);
    sheets[name] = await sheet.text();
  }
  const v2 = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  sheets.global += v2;
  sheets.v2 = v2 + sheets.v2;
  if (shots) mkdirSync(shots, { recursive: true });
  await buildFontAssets(join(root, "public"));
  await buildTablerIconAssets(join(root, "public"));
}, 60_000);
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

type View = { width: number; height: number; touch: boolean };
const desk: View = { width: 1440, height: 900, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

const open = async (path: string, view: View = desk, options: { lang?: "de" | "en"; dark?: boolean; calm?: boolean } = {}) => {
  const { lang = "de", dark = false, calm = false } = options;
  const response = await withCoreStylesheet(async () => app.request(`${origin}${path}`, { headers: { Cookie: `cloud.locale=${lang}` } }));
  // Only the island under test runs; the rest of the shell stays as the server sent it.
  const html = (await response.text()).replace(/<script type="module"(?![^>]*data-ssr-assets)[^>]*>[\s\S]*?<\/script>/g, "");
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    colorScheme: dark ? "dark" : "light",
    reducedMotion: calm ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const asked: string[] = [];
  const plex = plexPreloads(`${origin}/public/fonts/`);
  await page.route(`${origin}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    asked.push(at);
    if (at === path) return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    if (at.includes("/_ssr/")) {
      const file = join(root, "_ssr", basename(at));
      return existsSync(file) ? route.fulfill({ path: file, contentType: "text/javascript" }) : route.fulfill({ status: 404 });
    }
    if (at.startsWith("/branding/"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0f172a"/></svg>',
      });
    const sheet = /\/public\/(app|global|v2)\.css$/.exec(at)?.[1];
    if (sheet) return route.fulfill({ contentType: "text/css", body: sheets[sheet] });
    if (at.startsWith("/public/")) return plex.fulfill(route, join(root, at)).catch(() => route.fulfill({ status: 404 }));
    return route.fulfill({ status: 404, body: "" });
  });
  const errors = pageErrors(page);
  await page.goto(`${origin}${path}`);
  await page.evaluate(() => document.fonts.ready);
  return { page, asked, errors, close: () => context.close() };
};
const mode = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>(".lauf")?.dataset.mode ?? "gone");
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};

describe("the mini game on the error pages", () => {
  for (const [name, view] of [
    ["1440", desk],
    ["390", phone],
  ] as const)
    for (const path of ["/gone", "/visitor", "/broken"])
      test(`${path} at ${name} px: offers the game, plays it, and offers it again`, async () => {
        const { page, errors, close } = await open(path, view);
        try {
          await shot(page, `${path.slice(1)}-${name}-offer`);
          await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2-errorscreen")?.style.length);
          await page.locator(".lauf-start").click();
          await page.waitForFunction(() => document.querySelector<HTMLElement>(".lauf")?.dataset.mode === "run");
          await page.waitForTimeout(2600);
          await shot(page, `${path.slice(1)}-${name}-run`);
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => !document.querySelector(".lauf"));
          expect(await mode(page)).toBe("gone");
          expect(await page.locator(".lauf-einladung").isVisible()).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      });
});
