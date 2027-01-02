import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { iconSheet } from "../../../../../../packages/ui/test/icon-font";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import type { WeatherAdminProps } from "./WeatherAdmin.island";

// `/admin/weather` on v2 as the server sends it: the real `AdminLayout ui="v2"` with the Weather settings, the admin
// bar beside it on a desk and in the shell's menu on the phone. Usual and worst case (break-ui) keep the v2 layout rules
// at 1440 and 390 px. With CLOUD_WEATHER_ADMIN_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_WEATHER_ADMIN_SHOTS;
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });

const { defineApp } = await import("@k2b/cloud");
const { AdminLayout, adminNavigation } = await import("@k2b/cloud/ssr");
const { default: WeatherAdmin } = await import("./WeatherAdmin.island");
const settings = await import("@k2b/cloud/server/middleware/settings");
const spies = [stubRailSnapshot(), spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined)];

const app = defineApp({
  id: "weather",
  name: "Weather",
  icon: "ti ti-cloud",
  description: "Weather admin fixture",
  baseUrl: "http://weather:3000",
  routes: ["/app/weather", "/admin/weather"],
});
const admin = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["admin", "user"],
  provider: "local",
  profile: "user",
  givenname: "Robin",
  sn: "Example",
  displayName: "Robin Example",
  mail: "robin@example.org",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
const states: Record<string, Pick<WeatherAdminProps, "initial" | "unreadable">> = {
  usual: {
    initial: { "weather.default_lat": "48.401082", "weather.default_lon": "9.987608", "weather.cache_minutes": "30" },
    unreadable: {},
  },
  // break-ui: nothing stored yet, and one stored value this app cannot read
  worst: {
    initial: { "weather.default_lat": "", "weather.default_lon": "9.98760812345678901234", "weather.cache_minutes": "1440" },
    unreadable: { "weather.default_lon": true },
  },
};
type Env = { Variables: { runtime: { apps: unknown[] }; user: typeof admin } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, adminHref: "/admin/weather", nav: { href: "/app/weather", section: "primary" } }] });
    c.set("user", admin);
    await next();
  })
  .get(
    "/admin/weather",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(AdminLayout, {
          c,
          ui: "v2",
          title: "Wetter",
          get children() {
            return createComponent(WeatherAdmin, { nav: adminNavigation(c), ...states[c.req.query("state") ?? "usual"]! });
          },
        }),
    ),
  );

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
let browser: Browser;
let css: string;
let fonts: string;
beforeAll(async () => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css")],
    plugins: [tailwind],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  // the screen's own stylesheet, as the app's styles bring it
  css = (await build.outputs[0]!.text()) + (await Bun.file(resolve(import.meta.dir, "../styles/admin.port.css")).text());
  fonts =
    (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "https://weather.test/fonts/") +
    iconSheet("https://weather.test/");
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

for (const state of ["usual", "worst"] as const)
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`the Weather administration keeps the v2 rules at ${width} px (${state})`, async () => {
      const response = await server.request(`/admin/weather?state=${state}`, { headers: { "accept-language": "de" } });
      expect(response.status).toBe(200);
      const phone = width < 600;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.route("https://weather.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          // The server's picture only: its islands' code is not built here.
          if (path === "/admin/weather")
            return route.fulfill({
              contentType: "text/html",
              body: await new HTMLRewriter()
                .on("script", { element: (element) => void element.remove() })
                .transform(response)
                .text(),
            });
          if (path === "/branding/logo")
            return route.fulfill({
              contentType: "image/svg+xml",
              body: Buffer.from(await Bun.file(resolve(import.meta.dir, "../../../../../../packages/cloud/public/logo.svg")).arrayBuffer()),
            });
          if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
            return route.fulfill({ body: Buffer.from(await Bun.file(resolve(uiDist, `.${path}`)).arrayBuffer()) });
          return route.fulfill({ status: 404, body: "" });
        });
        await page.goto("https://weather.test/admin/weather");
        await page.addStyleTag({ content: css });
        await page.addStyleTag({ content: await Bun.file(resolve(import.meta.dir, "../../../../../../packages/ui/src/v2/v2.css")).text() });
        await page.addStyleTag({ content: fonts });
        await settled(page);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        // no head (head rule): the purpose leads the content, and the place search is one link away
        const places = page.getByRole("link", { name: "Ortssuche einrichten", exact: true });
        expect(await places.getAttribute("href")).toBe("/admin/base/places");
        // the link is the whole value: a line at rest only where no mouse can bring it
        expect(await places.evaluate((link) => getComputedStyle(link).textDecorationLine)).toBe(phone ? "underline" : "none");
        expect(await page.getByRole("spinbutton", { name: "Vorhersage wiederverwenden" }).inputValue()).toBe(
          state === "usual" ? "30" : "1440",
        );
        if (state === "worst") await page.getByText("Der gespeicherte Wert ist hier nicht lesbar. Speichern ersetzt ihn.").waitFor();
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: join(shots, `weather-admin-${state}-light-${width}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
