import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// The shipped fonts and icons, also in exported screenshots, without a fixture server.
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
let browser: Browser;
let bundle: string;
let server: () => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "ui-pressed-hydration-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-pressed.server.tsx", "ssr"));
  ({ render: server } = await import(serverFile));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-pressed.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: action and menu pressed states are independent of expansion`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: dark ? "dark" : "light" });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.setContent(
          `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
        );
        await settled(page);
        const box = () => page.getByRole("button", { name: "Delivery", exact: true }).boundingBox();
        const before = await box();
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await box()).toEqual(before);
        const delivery = page.getByRole("button", { name: "Delivery", exact: true });
        const follow = page.getByRole("button", { name: "Follow", exact: true });
        expect(await delivery.getAttribute("aria-pressed")).toBe("true");
        expect(await follow.getAttribute("aria-pressed")).toBe("true");
        expect(await page.getByRole("button", { name: "Favourite", exact: true }).getAttribute("aria-pressed")).toBe("true");
        expect(await page.getByRole("button", { name: "Options", exact: true }).getAttribute("aria-pressed")).toBe("true");
        expect(await page.getByRole("link", { name: "Project page" }).getAttribute("aria-pressed")).toBeNull();
        expect(await page.getByRole("button", { name: "More actions", exact: true }).getAttribute("aria-pressed")).toBeNull();
        expect(await page.getByRole("button", { name: "Unavailable settings" }).isDisabled()).toBe(true);
        expect(await page.getByRole("button", { name: "Pin", exact: true }).isDisabled()).toBe(true);
        const colours = await delivery.evaluate((el) => ({
          actual: getComputedStyle(el).color,
          token: getComputedStyle(el).getPropertyValue("--k2-pressed").trim(),
        }));
        expect(colours.actual).toBe(dark ? "rgb(251, 191, 36)" : "rgb(180, 83, 9)");
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `pressed-after-light-${width}.png`) });
        }
        await delivery.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitem", { name: "Stop following" }).waitFor();
        expect(await delivery.getAttribute("aria-expanded")).toBe("true");
        expect(await delivery.getAttribute("aria-pressed")).toBe("true");
        await page.keyboard.press("Escape");
        await settled(page);
        expect(await delivery.getAttribute("aria-expanded")).toBe("false");
        expect(await delivery.getAttribute("aria-pressed")).toBe("true");
        expect(await delivery.evaluate((el) => el === document.activeElement)).toBe(true);
        const stable = await box();
        const neighbour = await follow.boundingBox();
        await follow.click();
        expect(await box()).toEqual(stable);
        expect(await follow.boundingBox()).toEqual(neighbour);
        expect(await follow.getAttribute("aria-pressed")).toBe("false");
        expect(await delivery.getAttribute("aria-pressed")).toBe("false");
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `pressed-off-light-${width}.png`) });
        const overflow = page.locator(".k2-sec").last().locator(".k2-bar");
        await overflow.evaluate((el) => {
          el.style.width = "160px";
        });
        await settled(page);
        await overflow.getByRole("button", { name: "More actions", exact: true }).click();
        const channels = page.getByRole("menuitem", { name: "Channels", exact: true });
        expect(await channels.getAttribute("aria-description")).toBe("Off");
        // A state changed elsewhere must reach the already-open overflow, without a second source of state.
        await follow.evaluate((el) => (el as HTMLButtonElement).click());
        await settled(page);
        expect(await channels.getAttribute("aria-description")).toBe("On");
        expect(await channels.locator("[data-name=check]").count()).toBe(1);
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `pressed-overflow-light-${width}.png`) });
        await channels.focus();
        await page.keyboard.press("ArrowRight");
        await page.getByRole("menuitem", { name: "Email", exact: true }).waitFor();
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
