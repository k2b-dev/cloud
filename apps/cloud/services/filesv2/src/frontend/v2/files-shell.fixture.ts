import { spyOn } from "bun:test";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LayoutBreadcrumb } from "@k2b/cloud/ssr/layout-runtime";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { createComponent, type JSX } from "solid-js";
import { pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";

// The pages of Files inside the real Cloud shell, for browser tests: the server's HTML of `Layout ui="v2"` with the
// app's own styles, a stand-in for the preview service, and the page's island from a harness when a test mounts it.
const here = import.meta.dir;
registerSsrTestPlugin({ dev: true, rootDir: resolve(here, "../../.."), componentRoots: [] });

const { defineApp } = await import("@k2b/cloud");
const { Layout } = await import("@k2b/cloud/ssr");
const settings = await import("@k2b/cloud/server/middleware/settings");
const consent = await import("@k2b/cloud/ssr/panel-consent");

const manifest = {
  id: "filesv2",
  name: "Dateien",
  icon: "ti ti-folders",
  description: "Files fixture",
  baseUrl: "http://filesv2:3000",
  routes: ["/app/filesv2"],
};
const person = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "mira.sommer",
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Mira",
  sn: "Sommer",
  displayName: "Mira Sommer",
  mail: "mira@example.org",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
type Env = { Variables: { runtime: { apps: unknown[] }; user: typeof person } };

/** One address of Files in a test: the server's page for `state`, and the trail the shell shows above it. */
export type ShellPage = { trail: string; title?: LayoutBreadcrumb[]; content: () => JSX.Element };

const ui = resolve(here, "../../../../../../../packages/ui");
const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));

/** A stand-in for a preview, drawn from the path: the same file looks the same in every picture. */
const standIn = (path: string) => {
  const hue = [...path].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  if (/\.(jpe?g|png|webp|heic)$/i.test(path))
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 45% 72%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 35% 38%)"/></linearGradient></defs><rect width="320" height="240" fill="url(#g)"/><circle cx="240" cy="70" r="28" fill="hsl(${hue} 60% 90%)" opacity=".8"/><path d="M0 240 L90 130 L160 200 L220 150 L320 240 Z" fill="hsl(${(hue + 80) % 360} 25% 28%)" opacity=".7"/></svg>`;
  const lines = Array.from(
    { length: 9 },
    (_, index) => `<rect x="36" y="${60 + index * 18}" width="${index % 3 === 2 ? 150 : 248}" height="6" rx="3" fill="#d4d4d8"/>`,
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><rect width="320" height="240" fill="#ffffff"/><rect x="36" y="28" width="140" height="12" rx="3" fill="hsl(${hue} 50% 45%)"/>${lines}</svg>`;
};

const buildStyles = async (): Promise<{ css: string; fonts: string }> => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({
    entrypoints: [resolve(here, "../../../../../../../packages/cloud/src/styles/global.css"), resolve(here, "../../styles/app.css")],
    plugins: [tailwind],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the styles of Files.");
  const sheet = (name: string) => build.outputs.find((output) => output.path.endsWith(`/${name}`))!.text();
  return {
    // as in Cloud: the app's sheet first, the shared one after it
    css: `${await sheet("app.css")}${await sheet("global.css")}${await Bun.file(resolve(ui, "src/v2/v2.css")).text()}`,
    fonts:
      (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "https://files.test/fonts/") +
      (await Bun.file(resolve(uiDist, "tabler.css")).text()).replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "https://files.test/$1"),
  };
};

/** The island of the page for the browser: the harness mounts it in place of the server's picture. */
const buildHarness = async (entry: string): Promise<Map<string, ArrayBuffer>> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    splitting: true,
    conditions: ["browser"],
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "files-pages-harness",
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
  if (!built.success) throw new AggregateError(built.logs, "Files pages harness build failed");
  return new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
};

/**
 * Opens pages of Files as a browser gets them. `page` names the content of a state, `api` answers the calls of a
 * mounted page (any other call is a 404; a `Response` is sent as it is), and `close` gives the replaced server parts
 * back. With `live`, every document load asks `page` again with its address, as the server does, and the app swaps
 * pages in place as Files does.
 */
export async function createFilesShell(options: {
  harness: string;
  page: (state: string, cookie?: string, url?: URL) => ShellPage;
  api?: (url: URL, request: { method: string; body: string | null }) => unknown | undefined;
  live?: boolean;
}) {
  const app = defineApp({ ...manifest, ...(options.live ? { pageSwap: ["/app/filesv2"] } : {}) });
  const spies = [
    stubRailSnapshot(),
    spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
  ];
  const server = new Hono<Env>()
    .use(async (c, next) => {
      c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/filesv2", section: "primary" } }] });
      c.set("user", person);
      await next();
    })
    .get(
      "/app/filesv2",
      ...app.ssr<Env>((c) => () => {
        const page = options.page(c.req.query("state") ?? "", c.req.header("cookie"), new URL(c.req.url));
        return createComponent(Layout, {
          c,
          ui: "v2",
          fullWidth: true,
          fullPage: true,
          headTitle: "page",
          title: page.title ?? [{ title: "Dateien" }, { title: page.trail }],
          get children() {
            return page.content();
          },
        });
      }),
    );
  const { css, fonts } = await buildStyles();
  const harness = await buildHarness(options.harness);

  /** `cookies` are the ones a returning person's browser sends: the server's page and the browser both have them. */
  const open = async (browser: Browser, state: string, width: number, height: number, cookies: Record<string, string> = {}) => {
    const cookie = Object.entries(cookies)
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    const serve = async (address: string) => {
      const response = await server.request(address, { headers: { "accept-language": "de", ...(cookie ? { cookie } : {}) } });
      if (response.status !== 200) throw new Error(`The page "${address}" answered ${response.status}.`);
      // no script runs; the data the shell reads from the page stays
      const plain = new HTMLRewriter()
        .on('script:not([type="application/json"])', { element: (element) => void element.remove() })
        .transform(response);
      // a later document load has no test to add the styles again, so they come with the page
      if (!options.live) return plain.text();
      return new HTMLRewriter()
        .on("head", { element: (element) => void element.append(`<style>${css}</style><style>${fonts}</style>`, { html: true }) })
        .transform(plain)
        .text();
    };
    const html = await serve(`/app/filesv2?state=${state}`);
    const phone = width < 600;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: "reduce" });
    await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: "https://files.test" })));
    const page = await context.newPage();
    const errors = pageErrors(page);
    await page.route("https://files.test/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === "/app/filesv2")
        return route.fulfill({
          contentType: "text/html",
          body: options.live && !url.searchParams.has("state") ? await serve(`${path}${url.search}`) : html,
        });
      if (path.startsWith("/harness/")) {
        const asset = harness.get(path.slice("/harness/".length));
        return asset ? route.fulfill({ contentType: "application/javascript", body: Buffer.from(asset) }) : route.fulfill({ status: 404 });
      }
      if (/^\/api\/filesv2\/bases\/[^/]+\/preview$/.test(path))
        return route.fulfill({ contentType: "image/svg+xml", body: standIn(url.searchParams.get("path") ?? "") });
      const answer = path.startsWith("/api/")
        ? options.api?.(url, { method: route.request().method(), body: route.request().postData() })
        : undefined;
      if (answer instanceof Response)
        return route.fulfill({
          status: answer.status,
          headers: Object.fromEntries(answer.headers),
          body: Buffer.from(await answer.arrayBuffer()),
        });
      if (answer !== undefined) return route.fulfill({ json: answer });
      if (path === "/branding/logo")
        return route.fulfill({
          contentType: "image/svg+xml",
          body: Buffer.from(await Bun.file(resolve(here, "../../../../../../../packages/cloud/public/logo.svg")).arrayBuffer()),
        });
      if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
        return route.fulfill({ body: Buffer.from(await Bun.file(resolve(uiDist, `.${path}`)).arrayBuffer()) });
      return route.fulfill({ status: 404, body: "" });
    });
    await page.goto(`https://files.test/app/filesv2?state=${state}`);
    if (!options.live) {
      await page.addStyleTag({ content: css });
      await page.addStyleTag({ content: fonts });
    }
    await settled(page);
    return { page, context, errors };
  };
  return {
    open,
    close: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
