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
import { covered, faded, inviting, mode, pinGame, playing, quiet, said, step, waiting } from "../../../../../../tests/fixtures/mini-game";

// The mini game on Core's error pages, as people meet it: the page of the server with its running island, in the Cloud
// shell and in the frame of a page outside it. Pictures with CLOUD_ERROR_SHOTS.
setDefaultTimeout(60_000);
const repository = resolve(import.meta.dir, "../../../../../..");
const cloud = resolve(repository, "packages/cloud/src");
const root = mkdtempSync(join(tmpdir(), "core-error-pages-game-"));
// Island ids follow each file's path from the repository, the same root for the server's markup and the browser build.
registerSsrTestPlugin({ dev: true, rootDir: repository, componentRoots: [] });

const { ssr } = await import("../config");
const { withCoreStylesheet } = await import("@k2b/cloud/ssr/testing");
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
  await context.addInitScript(pinGame, { at: Date.parse("2026-11-16T13:58:00+01:00"), known: 7 });
  const page = await context.newPage();
  const asked: string[] = [];
  const plex = plexPreloads(`${origin}/public/fonts/`);
  await page.route(`${origin}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    asked.push(at);
    if (at === path) return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    if (at.includes("/_ssr/")) {
      const file = join(root, "_ssr", basename(at));
      // The shell's own islands are not built here: an empty module leaves their markup as the server sent it.
      return route.fulfill({ contentType: "text/javascript", ...(existsSync(file) ? { path: file } : { body: "" }) });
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
  // The page's head asks for one frame to load the rest of its fonts; after it, only the game asks for frames.
  await step(page, 1);
  await page.evaluate(() => document.fonts.ready);
  return { page, asked, errors, close: () => context.close() };
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};

/** The island has run: it measured where the title stands. */
const alive = (page: Page) => page.locator('[data-k2-part="ErrorScreen"][style*="--mini-game-title"]').waitFor();
describe("the mini game on the error pages", () => {
  for (const [name, view] of [
    ["1440", desk],
    ["390", phone],
    ["844x390", { width: 844, height: 390, touch: true }],
    ["390x480", { width: 390, height: 480, touch: true }],
    ["390x400", { width: 390, height: 400, touch: true }],
    ["320x568", { width: 320, height: 568, touch: true }],
  ] as const)
    for (const path of ["/gone", "/visitor", "/broken"])
      test(`${path} at ${name} px: offers the game, plays it, and offers it again`, async () => {
        const { page, errors, close } = await open(path, view);
        try {
          await alive(page);
          // The robot never stands on the page's words or its ways out.
          const robot = (await page.locator(".mini-game-robot").boundingBox())!;
          const ways = (await page.locator(".k2-es-actions").boundingBox())!;
          expect(robot.y).toBeGreaterThanOrEqual(ways.y + ways.height);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          await shot(page, `${path.slice(1)}-${name}-offer`);
          if (view.touch) await page.locator(".mini-game-start").tap();
          else await page.keyboard.press(" ");
          await playing(page);
          await step(page, 150);
          await faded(page);
          // The title stays, small and between the score and the buttons; the ways out are away for the round.
          // settled: `faded` waited for the page's transitions, and only `step` draws a frame of the game.
          const title = await page.locator("h1").evaluate((heading) => {
            const words = document.createRange();
            words.selectNodeContents(heading);
            const { x, y, width, height } = words.getBoundingClientRect();
            return { x, y, width, height };
          });
          // settled: the same moment as the title above.
          const host = (await page.locator(".mini-game").boundingBox())!;
          expect(title.y).toBeGreaterThanOrEqual(host.y);
          expect(title.y + title.height).toBeLessThan(host.y + 100);
          expect(title.x).toBeGreaterThanOrEqual(0);
          expect(title.x + title.width).toBeLessThanOrEqual(view.width);
          expect(await covered(page)).toEqual([]);
          expect(await page.locator(".mini-game-task").isVisible()).toBe(true);
          await page.locator(".k2-es-actions .k2-btn").first().waitFor({ state: "hidden" });
          await shot(page, `${path.slice(1)}-${name}-run`);
          await page.keyboard.press("Escape");
          await step(page, 60);
          expect(await mode(page)).toBe("closed");
          expect(await inviting(page)).toBe(true);
          await page.locator(".k2-es-actions .k2-btn").first().click({ trial: true });
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      });

  test("the game's code loads only with a start, and ten rounds leave nothing running", async () => {
    const { page, asked, errors, close } = await open("/gone");
    try {
      await alive(page);
      const game = () =>
        asked.filter((path) => {
          const file = join(root, "_ssr", basename(path));
          return path.includes("/_ssr/") && existsSync(file) && readFileSync(file, "utf8").includes("mini-game-help");
        });
      expect(game()).toEqual([]);
      const before = await waiting(page);
      expect(before).toMatchObject({ frames: 0, sounds: 0 });
      for (let round = 0; round < 10; round++) {
        await page.keyboard.press(" ");
        await playing(page);
        await step(page, 20);
        await page.keyboard.press("Escape");
        await step(page, 60);
        expect(await mode(page)).toBe("closed");
      }
      expect(game()).toHaveLength(1);
      await quiet(page, before);
      expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("keys belong to the page while a field, a link or a button has the focus", async () => {
    const { page, errors, close } = await open("/gone");
    try {
      await alive(page);
      const home = page.locator(".k2-es-actions a").first();
      await home.focus();
      await page.keyboard.press(" ");
      expect(await inviting(page)).toBe(true);
      // Space on the search button is that button's click, and typing in a field is typing.
      const search = page.locator(".k2-es-actions button").first();
      await search.evaluate((button) => button.addEventListener("click", () => button.setAttribute("data-pressed", ""), { once: true }));
      await search.focus();
      await page.keyboard.press(" ");
      expect(await search.getAttribute("data-pressed")).toBe("");
      await page.evaluate(() => {
        const field = document.createElement("input");
        field.id = "typed";
        document.body.append(field);
        field.focus();
      });
      await page.keyboard.type("a b");
      expect(await page.locator("#typed").inputValue()).toBe("a b");
      expect(await mode(page)).toBe("closed");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  /** Puts something of the page over the round, like the search or the menus of the shell. */
  const PLACES = {
    field: () => document.body.append(Object.assign(document.createElement("input"), { id: "elsewhere" })),
    text: () =>
      document.body.append(Object.assign(document.createElement("div"), { id: "elsewhere", contentEditable: "true", tabIndex: 0 })),
    dialog: () => {
      const dialog = Object.assign(document.createElement("dialog"), { innerHTML: '<input id="elsewhere">' });
      document.body.append(dialog);
      dialog.showModal();
    },
    menu: () => {
      const menu = Object.assign(document.createElement("div"), { popover: "auto", innerHTML: '<button id="elsewhere">Menü</button>' });
      document.body.append(menu);
      menu.showPopover();
    },
  };
  for (const [name, appear] of Object.entries(PLACES))
    test(`a round waits while the keys belong to a ${name} of the page`, async () => {
      const { page, errors, close } = await open("/gone");
      try {
        await alive(page);
        await page.keyboard.press(" ");
        await playing(page);
        await step(page, 90);
        const state = () =>
          page.evaluate(() => ({
            score: document.querySelector(".mini-game-score b")?.textContent,
            sound: document.querySelector(".mini-game-sound")?.getAttribute("aria-pressed"),
            stored: localStorage.getItem("k2b-mini-game-sound"),
          }));
        await page.evaluate(appear);
        const place = page.locator("#elsewhere");
        await place.focus();
        await step(page, 1);
        expect(await mode(page)).toBe("pause");
        const before = await state();
        expect(before).toMatchObject({ sound: "false", stored: null });
        // All keys of the game: "m" for the sound and "h" for the help too. In a menu, Space and Enter are its own.
        for (const key of ["m", "e", "h", "r", "a", "w", "ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight"]) await page.keyboard.press(key);
        if (name !== "menu") await page.keyboard.press(" ");
        await step(page, 30);
        expect(await mode(page)).toBe("pause");
        expect(await state()).toEqual(before);
        expect((await waiting(page)).sounds).toBe(0);
        if (name !== "menu")
          expect(await place.evaluate((at) => (at instanceof HTMLInputElement ? at.value : at.textContent))).toMatch(/^[mehraw\s]{7}$/);
        // Escape belongs there as well: it closes the window, and the round is still there.
        await page.keyboard.press("Escape");
        expect(await mode(page)).toBe("pause");
        if (name === "field" || name === "text") await place.evaluate((at) => at.remove());
        else await place.waitFor({ state: "hidden" });
        await step(page, 12);
        expect(await mode(page)).toBe("pause");
        await page.keyboard.press(" ");
        await playing(page);
        await page.keyboard.press("m");
        expect(await state()).toMatchObject({ sound: "true", stored: "1" });
        await page.keyboard.press("Escape");
        await step(page, 60);
        expect(await mode(page)).toBe("closed");
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });

  test("a round writes no history, so Back still leaves the page", async () => {
    const { page, errors, close } = await open("/gone");
    try {
      await alive(page);
      const length = await page.evaluate(() => history.length);
      await page.keyboard.press(" ");
      await playing(page);
      await step(page, 60);
      expect(await page.evaluate(() => history.length)).toBe(length);
      await page.goBack();
      expect(page.url()).toBe("about:blank");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("reduced motion: nothing moves before a start, and the page is back at once after it", async () => {
    const { page, errors, close } = await open("/gone", desk, { calm: true });
    try {
      await alive(page);
      expect(await waiting(page)).toMatchObject({ frames: 0 });
      await page.keyboard.press(" ");
      await playing(page);
      await step(page, 30);
      await page.keyboard.press("Escape");
      expect(await mode(page)).toBe("closed");
      expect(await inviting(page)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("English pages offer and announce it in English", async () => {
    const { page, errors, close } = await open("/gone", desk, { lang: "en" });
    try {
      await alive(page);
      await page.getByRole("button", { name: "Start mini game" }).click();
      await playing(page);
      expect(await said(page)).toContain("Space jumps");
      await page.getByRole("button", { name: "Leave game" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("code that cannot load is said, and the offer stays", async () => {
    const { page, close } = await open("/gone");
    try {
      await alive(page);
      await page.route("**/_ssr/**", (route) => route.abort());
      await page.keyboard.press(" ");
      await page.locator(".mini-game-message").getByText("Das Mini-Spiel konnte nicht geladen werden.").waitFor();
      expect(await inviting(page)).toBe(true);
      expect(await page.locator(".mini-game-start").getAttribute("aria-busy")).toBeNull();
      await page.locator(".k2-es-actions a").first().waitFor();
    } finally {
      await close();
    }
  });
});
