import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import "../../../../../../../packages/ui/test/solid-ssr-preload";
import { accountsMessages } from "../messages";
import { organizationAccountMessages } from "./messages";
import type { KeysState } from "./organization-account-screens.fixture";
import { ACCOUNT_ID } from "./organization-account-screens.fixture-ids";

// An administrator opens a service account of the organization in the account record on v2: its state, key figures, API keys and directory access.
// The screens render from frozen fixtures; the test answers the routes itself.
const root = mkdtempSync(join(tmpdir(), "accounts-organization-account-screens-browser-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_ACCOUNT_SCREENS_SHOTS;
const t = organizationAccountMessages.resolve(["de"]).t;
const accounts = accountsMessages.resolve(["de"]).t;
// the account's robot, as the avatar route serves it
const robot = renderAvatarSvg({
  v: 1,
  kind: "robot",
  head: "square",
  antenna: "ball",
  eyes: "round",
  mouth: "grill",
  body: "light",
  color: "teal",
  bg: "sand",
});

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "OrganizationAccountScreens.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-organization-account-screens-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Screens harness build failed");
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
const desktop: View = { width: 1280, height: 860, touch: false, name: "1280" };
const phone: View = { width: 390, height: 844, touch: true, name: "390" };
type State = { keys?: KeysState; active?: boolean };

/**
 * The Cloud shell around the app card, as the pictures must show it: the tinted page in the app's colour, the icon rail
 * and the white card with its rounded edge; on the phone the card fills the screen. Only the test page draws it, the
 * Layout draws the real one.
 */
const shell =
  "html,body{height:100%;margin:0}" +
  "#frame{position:fixed;inset:0;display:flex;gap:8px;padding:8px 8px 8px 0;background:linear-gradient(135deg,#e6e8fd,#f1f2fb)}" +
  "#rail{width:56px;flex:none;display:flex;flex-direction:column;align-items:center;gap:4px;padding-top:4px}" +
  "#rail i{width:36px;height:36px;display:grid;place-items:center;font-size:19px;color:#52525b;border-radius:8px}" +
  "#rail i.on{background:#fff;color:#4f46e5;box-shadow:0 0 0 1px rgb(9 9 11/.07)}" +
  "#rail b{width:32px;height:32px;border-radius:8px;background:#09090b;margin-bottom:14px;display:grid;place-items:center;color:#fff;font:600 14px/1 sans-serif}" +
  "#root{flex:1;min-width:0;display:flex;position:relative;overflow:hidden;background:#fff;border-radius:14px;box-shadow:0 0 0 1px rgb(9 9 11/.07),0 1px 3px rgb(9 9 11/.05)}" +
  "@media (max-width:1023px){#frame{padding:0}#rail{display:none}#root{border-radius:0;box-shadow:none}}";
const rail = [
  // the operator's sign at the top of the rail, as the real shell draws its logo there
  "<b>C</b>",
  ...["home", "mail", "calendar", "files", "users-group", "settings"].map(
    (icon) => `<i class="ti ti-${icon}${icon === "users-group" ? " on" : ""}"></i>`,
  ),
].join("");

const page = (state: State, dark: boolean) =>
  `<!doctype html><html lang="de" class="${dark ? "dark" : "light"}" data-state='${JSON.stringify(state)}'><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>${shell}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="frame"><nav id="rail" aria-hidden="true">${rail}</nav><div id="root"></div></div>` +
  `<script src="/harness.js"></script></body></html>`;

/** Opens a screen; the record's state comes from the test, as the server would read it for the account. */
const open = async (view: View, state: State, options: { dark?: boolean } = {}) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: options.dark ? "dark" : "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const posts: string[] = [];
  await tab.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === `/app/accounts/users/${ACCOUNT_ID}`)
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(state, Boolean(options.dark)) });
    if (url.pathname === `/api/accounts/users/${ACCOUNT_ID}/avatar`) return route.fulfill({ contentType: "image/svg+xml", body: robot });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (request.method() !== "GET") posts.push(url.pathname);
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}/app/accounts/users/${ACCOUNT_ID}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, posts };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `account-${name}.png`) });
};

const expectClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
  return outline;
};

// The keys and the directory access are the record's sections from service-accounts/; their deeds (a new key with
// its token once, refusals, a lost answer, revoke, paging through 1,284 keys, sharing and
// removing directory entries) are tested in service-accounts/keys-and-new-user.browser.test.ts. Here: the record
// around them, in every state.
describe("a service account of the organization in the account record on v2", () => {
  test("the record keeps the v2 rules at 1280 and 390 px in every state", async () => {
    const states: [string, State][] = [
      ["detail", {}],
      ["detail-empty", { keys: "empty" }],
      ["detail-failed", { keys: "failed" }],
      ["detail-disabled", { active: false }],
      ["detail-worst", { keys: "worst" }],
    ];
    for (const view of [desktop, phone])
      for (const [name, state] of states) {
        const { context, tab, errors } = await open(view, state);
        try {
          const outline = await expectClean(tab);
          if (name === "detail-failed") expect(outline).toContain("Erneut versuchen");
          // the head is the ported drawing (Canvas): its words are read from the page itself
          if (name === "detail-disabled") expect((await tab.locator("#root").textContent()) ?? "").toContain(t.disabledNotice.slice(0, 30));
          // the side column says what a key reaches and that it lives only while its account is active
          if (name === "detail") {
            expect(outline).toContain(t.reachTitle);
            expect(outline).toContain("Jana Berger");
            // the title of the facts stays on one line beside its two actions
            await settled(tab);
            const title = await tab.getByRole("heading", { name: t.details, exact: true }).boundingBox();
            expect(title?.height ?? Number.POSITIVE_INFINITY).toBeLessThan(30);
          }
          await shoot(tab, `${name}-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 240_000);

  test("an account with 1,284 keys shows the true count and one bounded page", async () => {
    const { context, tab, errors } = await open(desktop, { keys: "huge" });
    try {
      await tab.locator("[data-k2-part='Section'] [data-k2-part='Row']").first().waitFor();
      const ready = Number(await tab.evaluate(() => document.documentElement.dataset.ready));
      const elements = await tab.evaluate(() => document.querySelectorAll("*").length);
      // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
      console.info(`[scale] account with 1,284 keys: ready ${ready} ms after the page's answer, ${elements} elements`);
      // the head's fact says how many keys there are, as the mockup's head facts do
      expect(await tab.locator(".ar-facts dd", { hasText: "1.284" }).count()).toBe(1);
      expect(await tab.locator("[data-k2-part='Row']").count()).toBeLessThanOrEqual(60);
      expect(elements).toBeLessThan(4000);
      await expectClean(tab);
      await shoot(tab, "detail-huge-1280");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a new key starts from the record's key section, in its dialog", async () => {
    const { context, tab, errors, posts } = await open(desktop, {});
    try {
      await tab.getByRole("button", { name: accounts.createMachineKey }).first().click();
      await tab.locator("[data-k2-part='Dialog']").waitFor();
      await shoot(tab, "create-1280");
      expect(posts).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the record keeps the rules in the dark", async () => {
    const { context, tab, errors } = await open(desktop, {}, { dark: true });
    try {
      await expectClean(tab);
      await shoot(tab, "detail-dark-1280");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
