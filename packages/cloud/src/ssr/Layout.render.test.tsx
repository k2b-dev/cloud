import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Hono } from "hono";
import { parse } from "postcss";
import { createComponent } from "solid-js";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { appAccentStyle } from "./app-appearance";
import { appV2Ink } from "./app-color";
import type { RuntimeContext } from "./runtime";

const root = mkdtempSync(resolve(tmpdir(), "cloud-layout-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { defineApp } = await import("../_internal/define-app");
const { person } = await import("../_internal/define-app.test-fixture");
const railSnapshot = await import("../services/rail-snapshot");
const settingsMiddleware = await import("../server/middleware/settings");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");
const { default: Layout } = await import("./Layout");
const { default: MinimalLayout } = await import("./MinimalLayout");
const { useLocale } = await import("@k2b/ui");
const { default: AdminLayout } = await import("./AdminLayout");
const { AdminArea } = await import("./AdminArea");
const { AppWorkspace } = await import("@k2b/ui");
const { foldScript } = await import("@k2b/ui/v2");

const app = defineApp({
  id: "layout-render-probe",
  name: "Layout render probe",
  icon: "ti ti-layout",
  description: "Anonymous and minimal layout render probe",
  baseUrl: "http://layout-render-probe:3000",
  routes: ["/layout", "/minimal"],
});

type LayoutContextArg = Parameters<typeof Layout>[0]["c"];
/** The markup a browser keeps when the islands mount and render again. */
const withoutIslands = (html: string) => html.replace(/<solid-island\b[\s\S]*?<\/solid-island>/g, "");
type MinimalLayoutContextArg = Parameters<typeof MinimalLayout>[0]["c"];
const legalApp = {
  id: "legal-probe",
  routes: ["/minimal"],
  appearance: { accent: "#0f766e" },
  legalLinks: [{ label: "Imprint", href: "/legal/imprint" }],
  presentation: { baseLocale: "en", translations: { de: { legalLinks: { "/legal/imprint": "Impressum" } } } },
};

const badgeApps = [
  {
    id: "chat-probe",
    name: "Chat probe",
    icon: "ti ti-message",
    description: "Counts unread messages",
    routes: ["/app/chat-probe", "/api/chat-probe"],
    nav: { href: "/app/chat-probe", section: "primary", badge: "/api/chat-probe/badge" },
  },
  {
    id: "mail-probe",
    name: "Mail probe",
    icon: "ti ti-mail",
    description: "Declares no badge",
    routes: ["/app/mail-probe"],
    nav: { href: "/app/mail-probe", section: "primary" },
  },
];

const server = new Hono()
  .use("*", async (c, next) => {
    c.set("runtime" as never, { apps: [] } as never);
    if (c.req.query("cloudUrl")) c.set("settings" as never, { app: { url: c.req.query("cloudUrl") } } as never);
    await next();
  })
  .get(
    "/admin",
    ...app.ssr(
      (c) => () =>
        createComponent(AdminLayout, {
          c,
          title: "Settings",
          scroll: c.req.query("scroll") !== "false",
          get children() {
            return `Admin content locale=${createComponent(() => useLocale()(), {})}`;
          },
        }),
    ),
  )
  // Admin pages of Core (prefix `/admin`) and of an app (its own `/admin/...` prefix), signed in.
  .get(
    "/admin/*",
    async (c, next) => {
      const core = { id: "core-probe", name: "Core", icon: "ti ti-settings", description: "Core", routes: ["/admin"] };
      c.set("runtime" as never, { apps: [core, { ...badgeApps[1], routes: ["/app/mail-probe", "/admin/mail-probe"] }] } as never);
      c.set("user" as never, person as never);
      await next();
    },
    ...app.ssr(
      (c) => () =>
        createComponent(AdminLayout, {
          c,
          title: c.req.query("title") ?? "Settings",
          children: "Admin content",
        }),
    ),
  )
  .get(
    "/layout",
    ...app.ssr((c) => {
      const mode = c.req.query("mode") ?? "fullPage";
      return () =>
        createComponent(Layout, {
          c: c as unknown as LayoutContextArg,
          fullPage: mode === "fullPage",
          fullWidth: mode === "fullWidth",
          title: "Public tools",
          focusMode: c.req.query("focusMode") === "true",
          ui: c.req.query("ui") === "v2" ? "v2" : undefined,
          children: "Anonymous content",
        });
    }),
  )
  .get(
    "/app/amber-probe",
    async (c, next) => {
      c.set(
        "runtime" as never,
        {
          apps: [
            {
              id: "amber-probe",
              name: "Amber probe",
              icon: "ti ti-sun",
              description: "A light accent",
              routes: ["/app/amber-probe"],
              appearance: { accent: "#f59e0b" },
            },
          ],
        } as never,
      );
      await next();
    },
    ...app.ssr(
      (c) => () =>
        createComponent(Layout, {
          c: c as unknown as LayoutContextArg,
          title: "Amber",
          fullPage: true,
          ui: c.req.query("ui") === "v2" ? "v2" : undefined,
          children: "v2 content",
        }),
    ),
  )
  .get(
    "/signed-in",
    async (c, next) => {
      c.set("runtime" as never, { apps: badgeApps } as never);
      c.set("user" as never, person as never);
      await next();
    },
    ...app.ssr(
      (c) => () =>
        createComponent(Layout, {
          c: c as unknown as LayoutContextArg,
          title: [{ title: "Badges", href: "/app/badges" }, { title: c.req.query("title") ?? "Badges" }],
          focusMode: c.req.query("focusMode") === "true",
          printHint: c.req.query("printHint"),
          ui: c.req.query("ui") === "v2" ? "v2" : undefined,
          children: "Signed-in content",
        }),
    ),
  )
  .get(
    "/minimal/:mode",
    async (c, next) => {
      c.set("runtime" as never, { apps: [legalApp] } as never);
      await next();
    },
    ...app.ssr((c) => {
      const mode = c.req.param("mode");
      // "bottom-left" is a deprecated corner position that now means "show the footer".
      const preferences = mode === "off" ? false : mode === "bottom-left" ? "bottom-left" : undefined;
      return () =>
        createComponent(MinimalLayout, {
          c: c as unknown as MinimalLayoutContextArg,
          preferences,
          children: "Minimal content",
        });
    }),
  );

const accentServer = new Hono<{ Variables: { runtime: RuntimeContext } }>()
  .use("*", async (c, next) => {
    const accent = c.req.query("accent");
    // Deliberately malformed registry accents exercise the shell's runtime validation.
    // @ts-expect-error The fixture includes values forbidden by AppAppearance's hex type.
    c.set("runtime", {
      apps: [
        {
          id: "accent-probe",
          name: "Accent probe",
          icon: "ti ti-palette",
          description: "App color scope",
          routes: ["/accent", "/admin/accent"],
          ...(accent === undefined ? {} : { appearance: { accent, primary: c.req.query("primary") === "ai" ? "ai" : undefined } }),
        },
        { id: "core", name: "Cloud", icon: "ti ti-cloud", description: "Core", routes: ["/settings"], appearance: { accent: "#2563eb" } },
      ],
    });
    await next();
  })
  .get(
    "/accent",
    ...app.ssr(
      (c) => () =>
        createComponent(Layout, { c, title: "App colors", focusMode: c.req.query("focusMode") === "true", children: "App content" }),
    ),
  )
  .get("/admin/accent", ...app.ssr((c) => () => createComponent(AdminLayout, { c, title: "App admin", children: "Admin content" })))
  .get(
    "/admin/area",
    ...app.ssr(
      (c) => () =>
        createComponent(AdminArea, {
          c,
          label: "AI",
          sectionsLabel: "AI sections",
          href: "/admin/area",
          groups: [{ items: [{ id: "general", label: "General", href: "/admin/area?sec=general", icon: "ti ti-adjustments" }] }],
          current: "general",
          title: "General",
          get children() {
            return createComponent(AppWorkspace.MainPane, { id: "section", label: "General", children: "Section content" });
          },
        }),
    ),
  );

describe("Cloud layouts SSR", () => {
  test("the owning app's AI primary reaches the body on pages, focus pages and administration", async () => {
    for (const path of ["/accent", "/accent?focusMode=true", "/admin/accent"]) {
      const base = `${path}${path.includes("?") ? "&" : "?"}accent=%230f766e`;
      for (const primary of [undefined, "ai"]) {
        const response = await accentServer.request(`${base}${primary ? "&primary=ai" : ""}`);
        expect(response.status).toBe(200);
        const body = (await response.text()).match(/<body\b[^>]*>/)?.[0] ?? "";
        expect(body.includes('data-k2b-primary="ai"')).toBe(primary === "ai");
      }
    }
  });

  test("the page shell gives portalled dialogs the current app's accent without its canvas background", async () => {
    const style = appAccentStyle("#0f766e");
    expect(style).toBeDefined();
    expect(style).not.toContain("--app-canvas-");
    for (const path of ["/accent", "/accent?focusMode=true", "/admin/accent"]) {
      const response = await accentServer.request(`${path}${path.includes("?") ? "&" : "?"}accent=%230f766e`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html.match(/<body\b[^>]*>/)?.[0]).toBe(
        `<body class="k2b-ui app-accent-scope" style="${style}" data-k2b-app-workspace-controller="global">`,
      );
    }
  });

  test("invalid or absent app accents and minimal pages keep the plain page shell", async () => {
    for (const accent of [undefined, "red", "#fff", "#12345g", "#0f766e;color:red", '#0f766e" onload="x']) {
      const response = await accentServer.request(`/accent${accent === undefined ? "" : `?accent=${encodeURIComponent(accent)}`}`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html.match(/<body\b[^>]*>/)?.[0]).toBe('<body class="k2b-ui" data-k2b-app-workspace-controller="global">');
    }
    const minimal = await (await server.request("/minimal/default")).text();
    expect(minimal.match(/<body\b[^>]*>/)?.[0]).toBe('<body class="k2b-ui" data-k2b-app-workspace-controller="global">');
  });

  test("server-renders shell focus only on signed-in pages outside focusMode", async () => {
    const spies = [
      spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    ];
    try {
      for (const [path, cookie, hidden, controls] of [
        ["/signed-in", "cloud_shell_focus=1", true, true],
        ["/signed-in", "", false, true],
        ["/layout", "cloud_shell_focus=1", false, false],
        ["/signed-in?focusMode=true", "cloud_shell_focus=1", false, false],
      ] as const) {
        const response = await server.request(path, { headers: { Cookie: cookie } });
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html.includes('data-shell-focus="true"'), path + " focus").toBe(hidden);
        expect(html.includes('data-cloud-shell-focus-toggle="hide"'), path + " hide").toBe(controls);
        expect(html.includes('data-cloud-shell-focus-toggle="show"'), path + " show").toBe(controls);
        expect(html.includes("data-cloud-shell-focus-return")).toBe(controls);
        expect(html.includes('class="cloud-shell-show"')).toBe(false);
        expect(html.includes("data-cloud-shell-reveal")).toBe(controls);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
  test("an admin area resizes its sidebar and columns like any app workspace", async () => {
    const html = await (await accentServer.request("/admin/area")).text();
    expect(html).toContain('data-app-workspace-resize="sidebar"');
    expect(html).toContain(
      'data-workspace-main-region="area" data-workspace-mobile-active="false" data-workspace-panel-id="area" data-workspace-resizable="true"',
    );
  });

  test("full-page workspaces contain outer viewport overscroll", async () => {
    const html = await (await server.request("/layout")).text();
    expect(html).toContain('data-layout-full-page="true"');
    const css = await Bun.file(new URL("../styles/global.css", import.meta.url)).text();
    expect(css).toContain('html:has(> body > .cloud-app-canvas[data-layout-full-page="true"])');
    expect(css).toContain("overscroll-behavior: none;");
  });
  test("a v2 page's content is the v2 scope in the app's colour; every other page stays outside it", async () => {
    const main = async (query: string) =>
      (await (await server.request(`/layout${query}`)).text()).match(/<main[^>]*class="([^"]*layout-content-main[^"]*)"/)?.[1] ?? "";
    expect((await main("?ui=v2")).split(" ")).toContain("k2-ui");
    expect((await main("")).split(" ")).not.toContain("k2-ui");
    // A focus page has no shell around its content, and its area is the scope as well (#5779)
    const focus = async (query: string) =>
      (await (await server.request(`/layout?focusMode=true${query}`)).text()).match(
        /<main[^>]*class="([^"]*)"[^>]*data-cloud-app-area/,
      )?.[1] ?? "";
    expect((await focus("&ui=v2")).split(" ")).toEqual(["min-h-0", "min-w-0", "flex-1", "k2-ui"]);
    expect((await focus("")).split(" ")).toEqual(["min-h-0", "min-w-0", "flex-1"]);
    // The scope sets the v2 type and ink, so it never reaches the body, the shell or a v1 page.
    const html = await (await server.request("/layout?ui=v2")).text();
    expect(html.match(/<body[^>]*class="([^"]*)"/)?.[1]?.split(" ")).not.toContain("k2-ui");
    // The inks live in v2-app-ink.css, which global.css and Core's v2.css both import.
    const css = await Bun.file(new URL("../styles/v2-app-ink.css", import.meta.url)).text();
    expect(await Bun.file(new URL("../styles/global.css", import.meta.url)).text()).toContain('@import "./v2-app-ink.css";');
    // Cloud sets the app colour and the server-computed ink of each theme; v2 derives the tint, never Cloud.
    const scope = css.slice(css.indexOf(".app-accent-scope .k2-ui {"), css.indexOf("}", css.indexOf(".app-accent-scope .k2-ui {")));
    expect(scope).toContain("--k2-app: var(--app-accent");
    expect(scope).toContain("--k2-app-ink: var(--app-v2-ink-light)");
    // The dark ink follows exactly the ways into v2's dark theme that v2.css names, inside the accent scope.
    const selectorsOf = (source: string, has: (prop: string, value: string) => boolean) => {
      const found: string[][] = [];
      parse(source).walkRules((rule) => {
        const declarations: { prop: string; value: string }[] = [];
        rule.walkDecls((declaration) => void declarations.push(declaration));
        if (declarations.some((declaration) => has(declaration.prop, declaration.value))) found.push(rule.selectors);
      });
      return found;
    };
    const v2 = await Bun.file(resolve(import.meta.dir, "../../../ui/src/v2/v2.css")).text();
    const v2Dark = selectorsOf(v2, (prop, value) => prop === "--k2-surface" && value === "#11151b")[0]!;
    expect(selectorsOf(css, (prop, value) => prop === "--k2-app-ink" && value === "var(--app-v2-ink-dark)")).toEqual([
      v2Dark.map((selector) => selector.replace(".k2-ui", ".app-accent-scope .k2-ui")),
    ]);
    expect(css).not.toMatch(/--k2-app-tint\s*:/);
    expect(css).not.toMatch(/--k2-app-ink:\s*color-mix/);
    // A classic page outside a swap scope needs no v2 colours.
    // They sit on the body beside the accent, so an overlay a v2 page places on the body reads them too.
    const amber = async (query: string) =>
      (await (await server.request(`/app/amber-probe${query}`)).text()).match(/<body[^>]*>/)?.[0] ?? "";
    const ink = appV2Ink("#f59e0b");
    const v2Body = await amber("?ui=v2");
    expect(v2Body).toContain("--app-accent:#f59e0b;");
    expect(v2Body).toContain(`--app-v2-ink-light:${ink.light};--app-v2-ink-dark:${ink.dark}`);
    expect(await amber("")).not.toContain("--app-v2-ink");
  });
  test("the shell reserves a stable scrollbar gutter on the page scroller it owns", async () => {
    const render = async (mode: string) => {
      const html = await (await server.request(`/layout?mode=${mode}`)).text();
      return {
        main: html.match(/<main[^>]*class="([^"]*layout-content-main[^"]*)"/)?.[1],
        canvas: html.match(/<div[^>]*class="cloud-app-canvas[^>]*>/)?.[0],
      };
    };
    const [page, fullWidth, fullPage] = await Promise.all([render("page"), render("fullWidth"), render("fullPage")]);
    // From md, `main` scrolls regular pages; fullWidth and fullPage work surfaces own their scrolling.
    expect(page.main).toContain("lg:overflow-auto lg:[scrollbar-gutter:stable]");
    for (const { main } of [fullWidth, fullPage]) {
      expect(main).toContain("flex flex-col");
      expect(main).not.toContain("scrollbar-gutter");
    }
    // Below md only anonymous regular pages use the document scroller.
    expect(page.canvas).not.toContain("data-layout-full-page");
    expect(fullWidth.canvas).not.toContain("data-layout-full-page");
    expect(fullPage.canvas).toContain('data-layout-full-page="true"');
    const css = await Bun.file(new URL("../styles/global.css", import.meta.url)).text();
    const mobileStart = css.indexOf("@media not all and (min-width: 1024px) {");
    const mobileShell = css.slice(mobileStart, css.indexOf("\n}", mobileStart));
    expect(mobileShell).toMatch(
      /html:has\(> body > \.cloud-app-canvas:not\(\[data-layout-full-page\], \[data-layout-authenticated\]\)\) \{ scrollbar-gutter: stable; \}/,
    );
  });
  test("admin children inherit the request locale during SSR", async () => {
    for (const locale of ["de", "en", "de-CH"]) {
      const response = await server.request("/admin", { headers: { "Accept-Language": locale } });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain(`<html lang="${locale}"`);
      expect(html).toContain(`Admin content locale=${locale}`);
    }
  });
  test("admin shell is viewport-bound and delegates scrolling only when requested", async () => {
    const ordinary = await (await server.request("/admin")).text();
    const bounded = await (await server.request("/admin?scroll=false")).text();
    for (const html of [ordinary, bounded]) {
      expect(html).toContain("h-dvh overflow-hidden");
      expect(html).toContain("Admin content");
      expect(html).toContain('data-scroll-preserve="admin-sidebar"');
    }
    expect(ordinary).not.toMatch(/k2b-app-workspace__main[^>]+data-scroll="false"/);
    expect(bounded).toMatch(/k2b-app-workspace__main[^>]+data-scroll="false"/);
    expect(bounded).not.toContain("p-[var(--ui-space-shell)]");
  });
  test("every admin page is one level below Admin, whether Core or an app owns it", async () => {
    const spies = [
      spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    ];
    try {
      const trailOf = async (path: string) => {
        const html = await (await server.request(path, { headers: { "Accept-Language": "en" } })).text();
        return JSON.parse(html.match(/<script type="application\/json" data-k2b-page-trail>([^<]*)<\/script>/)?.[1] ?? "null");
      };
      expect(await trailOf("/admin/settings")).toEqual({ title: "Settings", ancestors: [] });
      expect(await trailOf("/admin/mail-probe/security?title=Mail%20security")).toEqual({ title: "Mail security", ancestors: [] });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("the shell gets the search list's width the person dragged, so the search opens at that width", async () => {
    const props = (html: string) => [...html.matchAll(/<!--ssr-props:([^>]*)-->/g)].map((match) => match[1]).join(" ");
    const saved = await (await server.request("/layout", { headers: { Cookie: "k2b-search-layout=list:520" } })).text();
    expect(props(saved)).toContain("listWidth");
    expect(props(saved)).toContain("520");
    // a value outside the bounds, or none, leaves the layout's default
    for (const cookie of ["k2b-search-layout=list:120", "k2b-search-layout=wide", ""]) {
      const html = await (await server.request("/layout", { headers: { Cookie: cookie } })).text();
      expect(props(html), cookie).not.toContain("listWidth");
    }
  });

  test("a page let past the maintenance wall tells the shell that only this person sees the Cloud", async () => {
    const props = (html: string) => [...html.matchAll(/<!--ssr-props:([^>]*)-->/g)].map((match) => match[1]).join(" ");
    const bypassed = await (await server.request("/layout", { headers: { "X-Cloud-Maintenance-Bypass": "1" } })).text();
    expect(props(bypassed)).toContain("bypass");
    // Not an administrator: nothing offers to end the maintenance.
    expect(props(bypassed)).not.toContain("canEnd");
    const ordinary = await (await server.request("/layout")).text();
    expect(props(ordinary)).not.toContain("bypass");
  });

  test("keeps anonymous login and preferences visible without rendering the application rail", async () => {
    const response = await server.request("/layout", {
      headers: { Cookie: "theme=dark", "Accept-Language": "de-CH" },
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<html lang="de-CH" class="dark"');
    expect(html).toContain("layout-header");
    expect(html).toContain("Anmelden");
    // Language and appearance are two controls that name their value, not one menu behind a sliders icon.
    expect(html).toContain('aria-label="Sprache: Deutsch"');
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Darstellung: Dunkel. Wechselt zu Automatisch."');
    expect(html).toContain('<i class="ti ti-moon" aria-hidden="true"></i>');
    expect(html).not.toContain("ti-adjustments-horizontal");
    expect(html).toContain("English");
    expect(html).not.toContain("layout-rail-navigation");
    expect(html).not.toContain('data-layout-authenticated="true"');
    expect(html).not.toContain('href="/me"');
  });

  test("anonymous pages keep their header with the same controls at every width, the app name from md, and breadcrumbs from lg", async () => {
    const html = await (await server.request("/layout?mode=fullWidth&view=list", { headers: { "Accept-Language": "en" } })).text();
    const header = html.match(/<header[^>]*class="(layout-header[^"]*)"/)?.[1];
    expect(header).toBeDefined();
    expect(header).not.toContain("md:hidden");
    expect(html).toContain('<div class="min-w-0 items-center max-lg:hidden lg:flex">');
    expect(html).toContain('<div class="min-w-0 items-center max-md:hidden md:flex lg:hidden">');
    // No breakpoint hides the controls: language, appearance, and Sign in stay at every width (#2921). The
    // browser test measures it at 390, 900, and 1280 px.
    const controls = html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(controls).toContain('<div class="flex shrink-0 items-center gap-1"><div class="flex items-center gap-1">');
    for (const name of ['aria-label="Language: English"', 'aria-label="Appearance: Automatic. Switches to Light."'])
      expect(controls).toContain(name);
    // Home and Sign in stay server markup, so focus on them survives the shell's mount. Sign in returns to this page.
    const chrome = withoutIslands(html).match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(chrome).toContain('href="/"');
    expect(chrome).toContain(`href="/auth/login?redirectTo=${encodeURIComponent("/layout?mode=fullWidth&view=list")}"`);
    expect(chrome).toContain(">Sign in</span></a>");
    expect(html).not.toContain('class="cloud-tab-bar"');
  });

  test("a plain v2 Layout with a rail marks its scope as the phone bar owner", async () => {
    const spies = [
      spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    ];
    try {
      const html = await (await server.request("/signed-in?ui=v2")).text();
      const main = html.match(/<main\b[^>]*\bk2-ui\b[^>]*>/)?.[0];
      expect(main).toContain('data-k2-host-navigation=""');
      expect(main).toContain('data-k2-host-search=""');
      expect(html).toContain('class="layout-rail ');
      // the bar's title is the host's button for that navigation, and the bar's "…" for the head's hosted "…"; a v1
      // page's carry no such marks
      expect(html.match(/<button\b[^>]*\blayout-header-title-menu\b[^>]*>/)?.[0]).toContain('data-k2-host-navigation-button=""');
      expect(html.match(/<button\b[^>]*\bdata-k2-host-menu-button\b[^>]*>/)?.[0]).toBeDefined();
      const v1 = await (await server.request("/signed-in")).text();
      expect(v1).toContain("layout-header-title-menu");
      expect(v1).toContain("layout-header-page-menu");
      expect(v1).not.toContain("data-k2-host-navigation-button");
      expect(v1).not.toContain("data-k2-host-menu-button");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("signed-in pages trade the header for the rail from md and publish the page trail", async () => {
    const spies = [
      spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    ];
    let html: string;
    try {
      const title = encodeURIComponent('Q4 "Plan" \\ <notes>');
      html = await (await server.request(`/signed-in?title=${title}`, { headers: { "Accept-Language": "en" } })).text();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    // The header remains for phones only, and it never carries breadcrumbs or an avatar.
    expect(html.match(/<header[^>]*class="(layout-header[^"]*)"/)?.[1]).toContain("lg:hidden");
    expect(html).not.toContain("min-w-0 items-center max-lg:hidden lg:flex");
    expect(html.split('class="layout-profile-preferences"').length - 1).toBe(1);
    const actions = html.slice(html.indexOf('class="layout-rail-actions'), html.indexOf('class="layout-profile-preferences"'));
    expect(actions).toContain("aria-keyshortcuts");
    expect(actions.indexOf("cloud-privacy-countdown")).toBeLessThan(actions.indexOf("aria-keyshortcuts"));
    expect(html).toContain('class="layout-rail w-14 shrink-0 flex-col max-lg:hidden lg:flex"');
    // Home stays in the rail. Phones have no bottom dock: their title row holds search, the panel and the app menu, which
    // leads with Start, and a panel button when a provider is available.
    const chrome = withoutIslands(html);
    // The saved names setting is on by default; the installation's name beside the logo is part of Home's name.
    expect(chrome).toMatch(
      /<aside aria-label="Navigation" class="layout-rail[^"]*" data-rail-names=""><div class="layout-rail-logo[^"]*"><a href="\/" aria-label="Cloud, Home">/,
    );
    const header = html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(withoutIslands(header)).not.toContain('href="/"');
    expect(html).not.toContain("cloud-tab-bar");
    expect(header).toContain('aria-label="Open apps"');
    expect(header).not.toContain("data-cloud-panel-toggle");
    // The page trail travels as JSON that cannot end its script element or carry markup.
    const source = html.match(/<script type="application\/json" data-k2b-page-trail>([^<]*)<\/script>/)?.[1] ?? "";
    expect(source).toContain("\\u003cnotes>");
    expect(JSON.parse(source).title).toBe('Q4 "Plan" \\ <notes>');
  });

  test("hands the rail and the app grid each app's badge route but renders no count on the server", async () => {
    // The signed-in shell preloads the person's rail and announcements; neither matters for badges.
    const spies = [
      spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    ];
    let status: number;
    let html: string;
    try {
      const response = await server.request("/signed-in", { headers: { "Accept-Language": "en" } });
      status = response.status;
      html = await response.text();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(status).toBe(200);
    const embedded = (id: string) => JSON.parse(html.match(new RegExp(`<script id="${id}" type="application/json">(.*?)</script>`))![1]!);
    const badges = (apps: { id: string; badge?: string }[]) => Object.fromEntries(apps.map((entry) => [entry.id, entry.badge ?? null]));
    const expected = { "chat-probe": "/api/chat-probe/badge", "mail-probe": null };
    expect(badges(embedded("cloud-shell-data").apps)).toEqual(expected);
    expect(html.match(/id="cloud-shell-data"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Chat probe"');
    expect(html).not.toContain("cloud-app-badge");
  });

  test("ends minimal pages with legal links and labeled language and theme settings", async () => {
    for (const mode of ["default", "bottom-left"]) {
      const response = await server.request(`/minimal/${mode}`, { headers: { "Accept-Language": "en-US" } });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toMatch(/<div class="minimal-layout">Minimal content.*<footer class="minimal-layout-footer">/s);
      expect(html).toContain('<nav class="minimal-layout-footer__links" aria-label="Legal">');
      expect(html).toContain('href="/legal/imprint" target="_blank" rel="noopener"');
      expect(html).toContain(">Imprint</a>");
      expect(html).toContain('aria-label="Language: English"');
      expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(1);
      expect(html).toContain('aria-label="Appearance: Automatic. Switches to Light."');
      expect(html).not.toContain("Appearance and language");
      expect(html).not.toContain("cloud-app-canvas");
      expect(html).not.toContain("layout-header");
      expect(html).not.toContain("layout-rail");
    }
  });

  test("renders the footer in the visitor's language and theme", async () => {
    const response = await server.request("/minimal/default", {
      headers: { "Accept-Language": "de-DE,de;q=0.9,en;q=0.8", Cookie: "theme=dark" },
    });
    const html = await response.text();
    expect(html).toContain('<html lang="de-DE" class="dark"');
    expect(html).toContain('aria-label="Rechtliches"');
    expect(html).toContain(">Impressum</a>");
    expect(html).toContain('aria-label="Sprache: Deutsch"');
    expect(html).toContain('aria-label="Darstellung: Dunkel. Wechselt zu Automatisch."');
  });

  test("an explicit language choice outranks the browser language on anonymous pages", async () => {
    const html = await (
      await server.request("/minimal/default", { headers: { "Accept-Language": "de-DE,de;q=0.9", Cookie: "cloud.locale=en" } })
    ).text();
    expect(html).toContain('<html lang="en"');
    expect(html).toContain('aria-label="Language: English"');
  });

  test("can leave out the footer completely", async () => {
    const response = await server.request("/minimal/off");
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("Minimal content");
    expect(html).not.toContain("minimal-layout");
    expect(html).not.toContain("<footer");
  });
});

for (const focusMode of [false, true]) {
  test(`renders the app print hint last in the canvas (focus=${focusMode})`, async () => {
    const spy = spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences());
    const announcements = spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined);
    try {
      const html = await (await server.request(`/signed-in?focusMode=${focusMode}&printHint=Download%20the%20PDF`)).text();
      expect(html).toMatch(/data-print-fallback(?:="")?>/);
      expect(html).toContain("This view does not print well.");
      expect(html).toContain("Download the PDF");
      expect(html).toMatch(/Download the PDF<\/p><\/div><\/div>/);
    } finally {
      spy.mockRestore();
      announcements.mockRestore();
    }
  });
}

const swapApp = defineApp({
  id: "swap",
  name: "Swap",
  icon: "ti ti-box",
  description: "Page swap render fixture",
  baseUrl: "http://swap:3000",
  routes: ["/app/swap"],
  pageSwap: true,
});
const swapServer = new Hono<{ Variables: { runtime: RuntimeContext; user: import("../contracts/shared").User | undefined } }>()
  .use(async (c, next) => {
    c.set("runtime", {
      apps: [
        { id: "nested", name: "Nested", icon: "ti ti-box", description: "Nested", routes: ["/app/swap/admin", "/app/swaps", "/another"] },
        {
          id: "swap",
          name: "Swap",
          icon: "ti ti-box",
          description: "Swap",
          routes: ["/app/swap"],
          nav: { href: "/app/swap", section: "primary" },
          panel: { href: "/app/swap/panel", label: "Panel", icon: "ti ti-box" },
          appearance: c.req.query("accent") ? { accent: "#0f766e", primary: c.req.query("ai") ? "ai" : undefined } : undefined,
        },
      ],
    });
    if (c.req.query("cloudUrl")) c.set("settings" as never, { app: { url: c.req.query("cloudUrl") } } as never);
    if (c.req.query("anonymous") !== "true") c.set("user", person);
    await next();
  })
  .get(
    "/app/swap",
    ...swapApp.ssr(
      (c) => () =>
        createComponent(Layout, {
          c,
          title: "Swap page",
          fullPage: c.req.query("fullPage") === "true",
          fullWidth: c.req.query("fullWidth") === "true",
          focusMode: c.req.query("focusMode") === "true",
          ...(c.req.query("ui") === "v2" ? { ui: "v2" as const } : {}),
          children: "Swappable content",
        }),
    ),
  );

test("page swap replaces only the content column and its page data", async () => {
  const { createDomTestHarness } = await import("../../../ui/test/dom");
  const spies = [
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  ];
  const dom = createDomTestHarness();
  const window = dom.window;
  try {
    let signature: string | null = null;
    let canvasClass: string | null = null;
    for (const query of ["", "?fullPage=true", "?fullWidth=true"]) {
      window.document.body.innerHTML = await (await swapServer.request(`/app/swap${query}`)).text();
      const canvas = window.document.querySelector(".cloud-app-canvas")!;
      const column = canvas.querySelector(".layout-shell-content")!;
      expect(canvas.getAttribute("data-nav-shell")).toMatch(/^[a-f0-9]{32}$/);
      expect(canvas.getAttribute("data-nav-transition")).toBe("none");
      expect(canvas.getAttribute("data-nav-exclude")).toBe("/app/swap/admin");
      expect(canvas.getAttribute("data-nav-scope")).toBe("/app/swap");
      expect(canvas.getAttribute("data-nav-attributes")).toBe("data-layout-full-page data-workspace-sidebar-collapsed");
      signature ??= canvas.getAttribute("data-nav-shell");
      canvasClass ??= canvas.getAttribute("class");
      expect(canvas.getAttribute("data-nav-shell")).toBe(signature);
      expect(canvas.getAttribute("class")).toBe(canvasClass);
      expect(canvasClass).toBe("cloud-app-canvas relative flex w-full min-h-dvh lg:h-dvh lg:overflow-hidden");
      expect(canvas.querySelectorAll("[data-nav-root]")).toHaveLength(1);
      expect(column.hasAttribute("data-nav-root")).toBe(true);
      expect(column.firstElementChild?.id).toBe("cloud-shell-data");
      expect(column.lastElementChild?.hasAttribute("data-print-fallback")).toBe(true);
      expect(window.document.querySelectorAll("#cloud-shell-data")).toHaveLength(1);
      // Not a keyed region: nav keeps keyed regions across pushes, and a new page starts at the top as after a load.
      expect(column.querySelector("main")?.getAttribute("data-scroll-preserve")).toBe("cloud-main");
      expect(column.querySelector("main")?.getAttribute("data-scroll-page")).toBe("");
      expect(canvas.querySelector(".cloud-tab-bar")).toBeNull();
      for (const selector of ["#cloud-panel", ".layout-rail", ".cloud-shell-reveal"]) {
        expect(canvas.querySelector(selector)).not.toBeNull();
        expect(column.querySelector(selector)).toBeNull();
      }
      expect(column.querySelectorAll("solid-island,solid-client")).toHaveLength(1);
      expect(canvas.querySelectorAll("solid-island,solid-client").length).toBeLessThanOrEqual(4);
      expect(canvas.firstElementChild?.tagName).toBe("SOLID-ISLAND"); // ShellRuntime stays in the document.
    }
    window.document.body.innerHTML = await (await swapServer.request("/app/swap?focusMode=true")).text();
    expect(window.document.querySelector("[data-nav-shell],[data-nav-root],[data-nav-scope],[data-nav-transition]")).toBeNull();
    window.document.body.innerHTML = await (await swapServer.request("/app/swap?anonymous=true")).text();
    expect(window.document.querySelector("[data-nav-root] #cloud-shell-data")).not.toBeNull();
    expect(window.document.querySelector("[data-nav-shell]")?.getAttribute("data-nav-shell")).not.toBe(signature);
  } finally {
    dom.cleanup();
    for (const spy of spies) spy.mockRestore();
  }
});

const scopedApp = defineApp({
  id: "scoped",
  name: "Scoped",
  icon: "ti ti-box",
  description: "Page swap paths render fixture",
  baseUrl: "http://scoped:3000",
  routes: ["/app/scoped"],
  pageSwap: ["/app/scoped/:itemId/code"],
});
const scopedServer = new Hono<{ Variables: { runtime: RuntimeContext; user: import("../contracts/shared").User | undefined } }>()
  .use(async (c, next) => {
    c.set("runtime", {
      apps: [
        {
          id: "scoped",
          name: "Scoped",
          icon: "ti ti-box",
          description: "Scoped",
          routes: ["/app/scoped"],
          nav: { href: "/app/scoped", section: "primary" },
        },
      ],
    });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/scoped/*",
    ...scopedApp.ssr((c) => () => createComponent(Layout, { c, title: "Scoped page", fullPage: true, children: "Content" })),
  );

test("an app that names its swap paths swaps only there, within the matched path", async () => {
  const { createDomTestHarness } = await import("../../../ui/test/dom");
  const spies = [
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  ];
  const dom = createDomTestHarness();
  const window = dom.window;
  try {
    for (const path of ["/app/scoped/A1/code", "/app/scoped/A1/code?tab=runs", "/app/scoped/A1/code/catch-up"]) {
      window.document.body.innerHTML = await (await scopedServer.request(path)).text();
      const canvas = window.document.querySelector(".cloud-app-canvas")!;
      expect(canvas.getAttribute("data-nav-shell")).toMatch(/^[a-f0-9]{32}$/);
      expect(canvas.getAttribute("data-nav-transition")).toBe("none");
      // Links to the item itself or another item's Code leave the scope and load a document.
      expect(canvas.getAttribute("data-nav-scope")).toBe("/app/scoped/A1/code");
      expect(canvas.querySelectorAll("[data-nav-root]")).toHaveLength(1);
    }
    for (const path of ["/app/scoped/A1", "/app/scoped/A1/settings", "/app/scoped/A1/coder"]) {
      window.document.body.innerHTML = await (await scopedServer.request(path)).text();
      expect(window.document.querySelector("[data-nav-shell],[data-nav-root],[data-nav-scope],[data-nav-transition]")).toBeNull();
      // Without a swap, a full page keeps its window-bound canvas.
      expect(window.document.querySelector(".cloud-app-canvas")?.getAttribute("class")).toContain("h-dvh overflow-hidden");
    }
  } finally {
    dom.cleanup();
    for (const spy of spies) spy.mockRestore();
  }
});

// The launcher consumes precisely this shell catalog, including Core's virtual Admin destination.
test("launcher catalog follows live app navigation, roles and request locale in SSR", async () => {
  const probes = [
    {
      ...badgeApps[0]!,
      id: "public-launcher",
      name: "Tools",
      nav: { href: "/tools", section: "more" as const },
      presentation: { baseLocale: "en", translations: { de: { name: "Werkzeuge" } } },
      searchLinks: [{ label: "Tools", href: "/tools", keywords: ["utilities"] }],
    },
    { ...badgeApps[1]!, id: "private-launcher", nav: { href: "/private", section: "more" as const, requiresAuth: true } },
    {
      ...badgeApps[1]!,
      id: "restricted-launcher",
      nav: { href: "/restricted", section: "more" as const, requiresRoles: ["admin" as const] },
    },
    { ...badgeApps[1]!, id: "hidden-launcher", nav: { href: "/hidden", section: "hidden" as const } },
    { ...badgeApps[1]!, id: "internal-launcher", nav: undefined },
  ];
  const launcherServer = new Hono().get(
    "/launcher",
    async (c, next) => {
      c.set("runtime" as never, { apps: probes } as never);
      const role = c.req.query("role");
      if (role) c.set("user" as never, { ...person, roles: role === "admin" ? [...person.roles, "admin"] : person.roles } as never);
      await next();
    },
    ...app.ssr((c) => () => createComponent(Layout, { c: c as unknown as LayoutContextArg, panel: false, children: "Launcher probe" })),
  );
  const spies = [
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  ];
  try {
    for (const locale of ["en", "de"]) {
      for (const role of ["", "user", "admin"]) {
        const response = await launcherServer.request(`/launcher?role=${role}`, { headers: { "Accept-Language": locale } });
        expect(response.status).toBe(200);
        const html = await response.text();
        const shell = JSON.parse(html.match(/<script id="cloud-shell-data" type="application\/json">(.*?)<\/script>/)![1]!);
        expect(shell.apps.map((entry: { id: string }) => entry.id).sort()).toEqual(
          ["public-launcher", ...(role ? ["private-launcher"] : []), ...(role === "admin" ? ["admin", "restricted-launcher"] : [])].sort(),
        );
        expect(shell.apps.find((entry: { id: string }) => entry.id === "public-launcher").label).toBe(
          locale === "de" ? "Werkzeuge" : "Tools",
        );
        expect(shell.apps.find((entry: { id: string }) => entry.id === "admin")?.label).toBe(
          role === "admin" ? (locale === "de" ? "Administration" : "Admin") : undefined,
        );
        expect(Object.keys(shell.searchLinks)).toEqual(["public-launcher"]);
        for (const absent of ["hidden-launcher", "internal-launcher", ...(role === "admin" ? [] : ["restricted-launcher"])])
          expect(html).not.toContain(absent);
      }
    }
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("focus pages retain the signed-in profile for access UI and omit it for anonymous readers", async () => {
  const spies = [
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  ];
  try {
    const embedded = async (path: string) => {
      const html = await (await server.request(path)).text();
      return JSON.parse(html.match(/<script id="cloud-shell-data" type="application\/json">([^<]*)<\/script>/)?.[1] ?? "null");
    };
    const regular = await embedded("/signed-in");
    const focus = await embedded("/signed-in?focusMode=true");
    expect(regular.profile.userId).toBe(person.id);
    expect(focus.profile).toEqual(regular.profile);
    expect(await embedded("/layout?focusMode=true")).not.toHaveProperty("profile");
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("Layout and AdminLayout serialize the canonical configured origin; MinimalLayout has no shell data", async () => {
  const parameter = new URLSearchParams({ cloudUrl: "https://canonical.example/cloud/" });
  for (const path of ["/layout", "/admin", "/layout?focusMode=true"]) {
    const html = await (await server.request(`${path}${path.includes("?") ? "&" : "?"}${parameter}`)).text();
    const data = JSON.parse(html.match(/<script id="cloud-shell-data" type="application\/json">([^<]*)<\/script>/)?.[1] ?? "null");
    expect(data?.cloudOrigin).toBe("https://canonical.example");
  }
  const unset = await (await server.request("/layout")).text();
  const data = JSON.parse(unset.match(/<script id="cloud-shell-data" type="application\/json">([^<]*)<\/script>/)?.[1] ?? "null");
  expect(data).not.toHaveProperty("cloudOrigin");
  const minimal = await (await server.request(`/minimal/on?${parameter}`)).text();
  expect(minimal).not.toContain('id="cloud-shell-data"');
});

test("classic and v2 columns share a shell only while the app appearance stays the same", async () => {
  const spies = [
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  ];
  try {
    const page = async (query: string) => {
      const html = await (await swapServer.request(`/app/swap${query}`)).text();
      return {
        signature: html.match(/data-nav-shell="([^"]+)"/)?.[1],
        body: html.match(/<body[^>]*>/)?.[0],
        fold: html.includes(`<script>${foldScript}</script>`),
      };
    };
    const [v1, v2, v2Wide] = [await page("?accent=1"), await page("?accent=1&ui=v2"), await page("?accent=1&ui=v2&fullWidth=true")];
    expect(v1.signature).toBeDefined();
    expect(v2.signature).toBeDefined();
    const ink = appV2Ink("#0f766e");
    expect(v1.body).toContain(`--app-v2-ink-light:${ink.light};--app-v2-ink-dark:${ink.dark}`);
    expect(v2.body).toBe(v1.body);
    expect(v1.fold).toBe(false);
    expect(v2.fold).toBe(true);
    expect(v2.signature).toBe(v1.signature);
    expect(v2Wide.signature).toBe(v2.signature);
    expect((await page("?ui=v2")).signature).not.toBe(v2.signature);
    // The app icon and conditionally visible navigation entry can both stay the same.
    expect((await page("?accent=1&ai=1")).signature).not.toBe(v2.signature);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("changing the canonical origin changes the kept shell's page-swap signature", async () => {
  const spies = [
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  ];
  try {
    const signatures = [];
    for (const cloudUrl of ["https://first.example", "https://second.example"]) {
      const html = await (await swapServer.request(`/app/swap?${new URLSearchParams({ cloudUrl })}`)).text();
      signatures.push(html.match(/data-nav-shell="([^"]+)"/)?.[1]);
    }
    expect(signatures[0]).toBeDefined();
    expect(signatures[1]).toBeDefined();
    expect(signatures[0]).not.toBe(signatures[1]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

for (const [userAgent, platform] of [
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", "apple"],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "other"],
  ["", "other"],
]) {
  test(`resolves keyboard platform ${platform} from ${userAgent || "an absent User-Agent"}`, async () => {
    const html = await (await server.request("/layout", { headers: { "User-Agent": userAgent! } })).text();
    const data = JSON.parse(html.match(/<script id="cloud-shell-data" type="application\/json">([^<]*)<\/script>/)?.[1] ?? "null");
    expect(data?.platform).toBe(platform);
  });
}
