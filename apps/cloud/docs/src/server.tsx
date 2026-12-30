import { createFibelApp } from "@k2b/fibel";
import { routes as ssrRoutes } from "@k2b/ssr/hono";
import { parseAppWorkspaceLayoutState } from "@k2b/ui";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { extname, join, normalize, resolve } from "path";
import fibelConfig from "../fibel.config";
import { serverIdleSeconds } from "./assistant";
import { renderHome } from "./home/render-home";
import { siteTheme } from "./site-config";
import { html, config as ssrConfig } from "./ssr";
import { linkedChartSnapshot, parseGroupRequest } from "./ui/chart-group-data";
import { stagePath } from "./ui/showcase/ComponentShowcase";
import { showcases } from "./ui/showcase/components";
import { sampleLocale } from "./ui/showcase/Live";
import Stage from "./ui/showcase/Stage.island";
import { lineChartHref } from "./ui/showcase/shared-links";
import { readChoice } from "./ui/showcase/values";
import RecipeScreen from "./ui/topics/RecipeScreen.island";
import { isRecipeName, readRecipeTable, recipeLocale, resolveRecipeState } from "./ui/topics/recipes";
import { screensHref } from "./ui/topics/screens";
import WorkspaceHostDemo from "./ui/WorkspaceHostDemo.island";
import WorkspaceLevelsDemo from "./ui/WorkspaceLevelsDemo.island";

const fibelApp = await createFibelApp(fibelConfig);
const app = new Hono();
const assetsRoot = process.env.NODE_ENV === "production" ? join(import.meta.dir, "assets") : resolve(import.meta.dir, "..", "assets");

const themeFromRequest = (request: Request) => {
  const theme = request.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${siteTheme.cookieName}=(dark|light)(?:;|$)`))?.[1];
  return theme === "dark" ? "dark" : "light";
};

const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

const serveAsset = async (relativePath: string, request: Request) => {
  const path = normalize(join(assetsRoot, relativePath));
  if (!path.startsWith(`${assetsRoot}/`)) return new Response("Not found", { status: 404 });
  const file = Bun.file(path);
  if (!(await file.exists())) return new Response("Not found", { status: 404 });
  // Keep stable asset URLs fresh in development without resending the whole UI kit on every navigation.
  const tag = `"${file.size}-${file.lastModified}"`;
  const headers = { "Cache-Control": "no-cache", ETag: `W/${tag}` };
  const matches = request.headers
    .get("If-None-Match")
    ?.split(",")
    .some((value) => {
      const candidate = value.trim();
      return candidate === "*" || candidate.replace(/^W\//, "") === tag;
    });
  if (matches) return new Response(null, { status: 304, headers });
  return new Response(file, { headers: { ...headers, "Content-Type": contentTypes[extname(path)] ?? file.type } });
};

app.use("*", async (c, next) => {
  await next();

  const path = c.req.path;
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "SAMEORIGIN");
  c.header("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");

  if (!c.res.headers.has("Cache-Control")) {
    const contentType = c.res.headers.get("Content-Type") ?? "";

    if (path === "/health") {
      c.header("Cache-Control", "no-store");
    } else if (contentType.startsWith("text/html")) {
      c.header("Cache-Control", "private, no-cache");
      c.header("Vary", "Cookie", { append: true });
    } else {
      c.header("Cache-Control", "no-cache");
    }
  }
});

app.route("/_ssr", ssrRoutes(ssrConfig));
app.get("/", (c) => c.redirect("/en", 302));
app.get("/en", (c) => renderHome(fibelApp, c.req.raw));
// Keep shared API links, including the selected operation, when moving the reference into Apps.
app.get("/en/api", (c) => c.redirect(`/en/apps/api${new URL(c.req.url).search}`, 308));
app.get("/en/api.md", (c) => c.redirect(`/en/apps/api.md${new URL(c.req.url).search}`, 308));
app.get("/en/api/llms.txt", (c) => c.redirect(`/en/apps/llms.txt${new URL(c.req.url).search}`, 308));
app.get("/en/api/:file", (c) => {
  const match = /^([a-z0-9-]+)(\.md)?$/.exec(c.req.param("file"));
  if (!match) return c.notFound();
  return c.redirect(`/en/apps/${match[1]}/api${match[2] ?? ""}${new URL(c.req.url).search}`, 308);
});
// Projects are gone, and the page about chat files, Skills and personalization lost the word in its address.
app.get("/en/docs/ai/files-projects-and-personalization", (c) => c.redirect("/en/docs/ai/files-skills-and-personalization", 308));
app.get("/en/docs/ai/files-projects-and-personalization.md", (c) => c.redirect("/en/docs/ai/files-skills-and-personalization.md", 308));
app.get("/assets/:path{.+}", (c) => serveAsset(c.req.param("path"), c.req.raw));
// The charts once had an index, a gallery and an example page; all of it lives under one topic now.
app.get("/en/ui/chart", (c) => c.redirect("/en/ui/charts", 302));
app.get("/en/ui/chart/examples", (c) => c.redirect(lineChartHref(new URL(c.req.url).searchParams), 302));
app.get("/api/ui/chart-exploration", (c) => {
  const request = parseGroupRequest(new URL(c.req.url));
  if (!request) return c.json({ error: "Invalid chart filters" }, 400);
  return c.json(linkedChartSnapshot(request));
});
app.get("/health", (c) => c.json({ status: "ok", surfaces: ["/en", "/en/docs", "/en/ui", "/en/apps/api"] }));
app.get("/humans.txt", (c) =>
  c.text(`Cloud
Open-source application platform
Runtime: Bun
Docs: Fibel
UI: SolidJS

Try: g then d, or g then u
`),
);
app.get("/en/ui/demo/workspace-levels", (c) =>
  html(
    () => (
      <WorkspaceLevelsDemo
        level={c.req.query("level") ?? "model"}
        provider={c.req.query("provider") ?? "northstar"}
        model={c.req.query("model") ?? "atlas"}
        layoutState={parseAppWorkspaceLayoutState(getCookie(c, "ui_demo_workspace_levels"))}
      />
    ),
    {
      title: "Workspace levels — Cloud UI",
      description: "A settings area in three levels: areas, a provider with its models, and one model.",
      path: "/en/ui/demo/workspace-levels",
      theme: themeFromRequest(c.req.raw),
      styles: ["/assets/generated/cloud-ui.css"],
    },
  ),
);
app.get("/en/ui/demo/workspace-host", (c) =>
  html(() => <WorkspaceHostDemo host={c.req.query("host") === "860" ? 860 : c.req.query("host") === "1024" ? 1024 : 1440} />, {
    title: "Workspace host width — Cloud UI",
    description: "Mail in an app area beside a host panel, with a waiting contact detail.",
    path: "/en/ui/demo/workspace-host",
    theme: themeFromRequest(c.req.raw),
    styles: ["/assets/generated/cloud-ui.css"],
  }),
);
// The app demos are gone; the recipes show the same screens.
app.get("/en/ui/v2/screen/:name", (c) => c.redirect(screensHref, 301));
// A recipe of the skill k2b-ui on a page of its own, live; Fibel's Example frames it. `?state=` picks one of its states.
app.get("/en/ui/v2/recipe/:name", (c) => {
  const name = c.req.param("name");
  const state = c.req.query("state") || undefined;
  if (!isRecipeName(name) || !resolveRecipeState(name, state)) return c.notFound();
  const table = state ? undefined : readRecipeTable(name, c.req.raw);
  return html(() => <RecipeScreen name={name} state={state} table={table} />, {
    title: `Recipe ${name}${state ? ` · ${state}` : ""} — UI v2`,
    description: `The recipe ${name} of the skill k2b-ui, built with @k2b/ui/v2.`,
    path: `/en/ui/v2/recipe/${name}`,
    theme: themeFromRequest(c.req.raw),
    styles: ["/assets/generated/cloud-ui.css"],
    // the library's own words (and imperative UI such as toasts) follow the language of the recipe's sample text
    lang: recipeLocale(),
  });
});
// One example in a window of its own: the preview on its component page, and what "Open in a new tab" shows.
app.get(`${stagePath}/:slug`, (c) => {
  const slug = c.req.param("slug");
  if (!Object.hasOwn(showcases, slug)) return c.notFound();
  const { variant, values } = readChoice(showcases[slug]!, new URL(c.req.url).searchParams);
  return html(() => <Stage slug={slug} values={values} />, {
    title: `${variant} · ${slug} — @k2b/ui`,
    description: showcases[slug]!.lead,
    path: `${stagePath}/${slug}`,
    theme: themeFromRequest(c.req.raw),
    styles: ["/assets/generated/cloud-ui.css", "/assets/ui-showcase.css"],
    lang: sampleLocale,
  });
});
app.mount("/", fibelApp.fetch, { replaceRequest: false });
app.notFound((c) => c.text("Not found", 404));

export default {
  port: Number(process.env.PORT ?? 4187),
  idleTimeout: serverIdleSeconds,
  fetch: app.fetch,
};
