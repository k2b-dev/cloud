import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { RobotAvatar } from "@k2b/cloud/contracts/avatar";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../packages/ui/test/browser";
import "../../../../../../../packages/ui/test/solid-ssr-preload";
import { accountsMessages } from "../messages";

const { profilePictureMessages } = await import("@k2b/cloud/account/ui");

// A service account always shows a robot or a photo. An administrator opens "Change profile picture" from its record,
// which offers Photo and Robot, never a bare symbol, and saves through the administration API.
const root = mkdtempSync(join(tmpdir(), "accounts-account-picture-browser-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const ACCOUNT = "0b2f5c7e-0000-4000-8000-0000000000bb";
const shots = process.env.CLOUD_PROFILE_PICTURE_SHOTS;
const robot: RobotAvatar = {
  v: 1,
  kind: "robot",
  head: "square",
  antenna: "ball",
  eyes: "round",
  mouth: "grill",
  body: "light",
  color: "teal",
  bg: "sand",
};

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "AccountPicture.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-account-picture-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Picture harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
// The shared Tabler preset, so icons such as the dialog's close button render as in Cloud.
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
  const v2Css = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean; name: string };
const desktop: View = { width: 1440, height: 900, touch: false, name: "desktop" };
const phone: View = { width: 390, height: 844, touch: true, name: "phone" };
type State = { kind: "photo" | "built"; built: RobotAvatar; hasPhoto: boolean; photo: string | null; avatarHash: string | null };
type Api = { state: State; puts: unknown[]; fail: number };

const open = async (view: View, lang: "en" | "de", api: Api) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
  });
  const tab = await context.newPage();
  await tab.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === `/app/accounts/users/${ACCOUNT}`)
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${lang}" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
          `<link rel="stylesheet" href="${origin}/tabler-icons.css"><style>${css}</style></head><body class="k2b-ui k2-ui"><div id="root" style="padding:24px"></div><script src="/harness.js"></script></body></html>`,
      });
    if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (pathname === `/api/admin/identity/service-accounts/${ACCOUNT}/avatar`) {
      if (request.method() === "GET") return route.fulfill({ json: api.state });
      if (request.method() === "PUT") {
        const body = request.postDataJSON() as { built?: RobotAvatar; use?: "photo" | "built" };
        api.puts.push(body);
        if (api.fail > 0) {
          api.fail--;
          return route.fulfill({ status: 500, json: { message: "Internal server error" } });
        }
        api.state = body.built ? { ...api.state, kind: "built", built: body.built } : { ...api.state, kind: body.use ?? api.state.kind };
        return route.fulfill({ json: api.state });
      }
    }
    // The robot the page shows, as the avatar route serves it.
    if (pathname === `/api/accounts/users/${ACCOUNT}/avatar`)
      return route.fulfill({ contentType: "image/svg+xml", body: renderAvatarSvg(api.state.built) });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}/app/accounts/users/${ACCOUNT}`);
  await tab.evaluate(() => document.fonts.ready);
  return { context, tab };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `account-${name}.png`) });
};

describe("changing the picture of a service account in a browser", () => {
  test("offers photo and robot, never a symbol, and saves a changed robot", async () => {
    for (const view of [desktop, phone]) {
      for (const lang of ["de", "en"] as const) {
        const t = profilePictureMessages.resolve([lang]).t;
        const api: Api = { state: { kind: "built", built: robot, hasPhoto: false, photo: null, avatarHash: null }, puts: [], fail: 0 };
        const { context, tab } = await open(view, lang, api);
        try {
          const trigger = tab.getByRole("button", { name: accountsMessages.resolve([lang]).t.accountChangePicture });
          // The head shows its robot as a loaded picture over its initials, never only the initials.
          await tab.waitForFunction(
            (selector) => (document.querySelector<HTMLImageElement>(selector)?.naturalWidth ?? 0) > 0,
            `[data-k2-part="Avatar"] img[src="/api/accounts/users/${ACCOUNT}/avatar"]`,
          );
          await tab.locator(`[data-k2-part="Avatar"][data-image="shown"]`).waitFor();
          await settled(tab);
          await trigger.click();
          const dialog = tab.locator("dialog[open]");
          const ways = dialog.getByRole("radiogroup", { name: t.ways });
          await ways.waitFor();
          expect(await ways.getByRole("radio").count()).toBe(2);
          expect(await ways.getByRole("radio", { name: t.photo, exact: true }).isChecked()).toBe(false);
          const robotChoice = ways.getByRole("radio", { name: t.robot, exact: true });
          expect(await robotChoice.isChecked()).toBe(true);
          expect(
            await robotChoice.evaluate((radio) => document.getElementById(radio.getAttribute("aria-describedby") ?? "")?.textContent),
          ).toBe(t.active);
          expect(await ways.getByRole("radio", { name: new RegExp(t.initials) }).count()).toBe(0);
          await dialog.getByText(t.visibleServiceAccount).waitFor();
          await settled(tab);
          await shoot(tab, `${view.name}-${lang}-1-robot`);

          await dialog.getByRole("tab", { name: t.antenna }).click();
          await dialog.getByRole("radio", { name: t.option({ part: "antenna", id: "double" }) }).click();
          const casing = dialog.getByRole("radiogroup", { name: t.casing });
          await casing.waitFor({ state: "visible" });
          await casing.getByRole("radio", { name: t.option({ part: "color", id: "coral" }) }).click();
          expect(await dialog.getByRole("tab", { name: t.antenna }).getAttribute("aria-selected")).toBe("true");
          await dialog.getByText(t.unsaved).waitFor();
          await settled(tab);
          await shoot(tab, `${view.name}-${lang}-2-changed`);
          await dialog.getByRole("button", { name: t.save }).click();
          await dialog.waitFor({ state: "detached" });
          expect(api.puts).toEqual([{ built: { ...robot, antenna: "double", color: "coral" } }]);
        } finally {
          await context.close();
        }
      }
    }
  }, 180_000);

  test("keeps the robot when saving fails and saves on retry", async () => {
    const t = profilePictureMessages.resolve(["de"]).t;
    const api: Api = { state: { kind: "built", built: robot, hasPhoto: false, photo: null, avatarHash: null }, puts: [], fail: 1 };
    const { context, tab } = await open(phone, "de", api);
    try {
      await tab.getByRole("button", { name: accountsMessages.resolve(["de"]).t.accountChangePicture }).click();
      const dialog = tab.locator("dialog[open]");
      await dialog.getByRole("button", { name: t.random }).click();
      await dialog.getByRole("button", { name: t.save }).click();
      await dialog.getByText(t.saveFailed).waitFor();
      await shoot(tab, "phone-de-3-save-failed");
      await dialog.getByRole("button", { name: t.retry }).click();
      await dialog.waitFor({ state: "detached" });
      expect(api.puts).toHaveLength(2);
      expect(api.puts[0]).toEqual(api.puts[1]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
