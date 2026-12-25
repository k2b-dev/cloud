import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Page as Tab } from "playwright";
import { createComponent } from "solid-js";
import { buildIslands } from "../../../ssr/src/build";
import { islandIdFromFile } from "../../../ssr/src/island-id";
import { launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../../src/contracts/shared";
import type { RuntimeContext } from "../../src/ssr/runtime";

// The collapsed sidebar of an app whose Workspace is an island, end to end: the real Layout reads the app's workspace
// cookie and renders the page, the real island build renders the Workspace again over it, and the real frame entry
// (`WorkspaceFrame`) writes the cookie. The browser's first render is the server's, in both states, so nothing moves.
const cloud = resolve(import.meta.dir, "../..");
const root = mkdtempSync(resolve(tmpdir(), "cloud-workspace-frame-"));
registerSsrTestPlugin({ dev: true, rootDir: cloud, componentRoots: [] });

const { defineApp } = await import("../../src/_internal/define-app");
const { person } = await import("../../src/_internal/define-app.test-fixture");
const rail = await import("../../src/services/rail-snapshot");
const settings = await import("../../src/server/middleware/settings");
const consent = await import("../../src/ssr/panel-consent");
const { defaultRailPreferences } = await import("../../src/contracts/rail-preferences");
const { appWorkspaceCookieName, readAppWorkspaceLayoutCookie } = await import("../../src/_internal/app-workspace-state");
const { Page } = await import("./Page");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];

const app = defineApp({
  id: "frame",
  name: "Auftrag",
  icon: "ti ti-briefcase",
  description: "Workspace frame fixture",
  baseUrl: "http://frame:3000",
  routes: ["/app/frame"],
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/frame", section: "primary" } }] });
    c.set("user", person);
    await next();
  })
  .get("/app/frame", ...app.ssr<Env>((c) => () => createComponent(Page, { c })));

const origin = "http://frame.test";
const cookieName = appWorkspaceCookieName("frame");
let browser: Browser;
let css: string;
let scripts: string[];
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: [resolve(cloud, "src/styles/global.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  const v2 = await Bun.build({ entrypoints: [resolve(cloud, "src/styles/v2-page.css")] });
  if (!v2.success) throw new AggregateError(v2.logs, "Could not build v2.css.");
  css = `${await build.outputs[0]!.text()}\n${await v2.outputs[0]!.text()}`;
  const islands: [string, string][] = [
    [import.meta.dir, "Frame.island.tsx"],
    [resolve(cloud, "src/ssr"), "WorkspaceFrame.island.tsx"],
  ];
  // Other suites in this process may compile a shared island first, with a root of their own: the page then carries the
  // file's absolute id. Build each island with the id the page carries, so it mounts in any order of suites.
  const page = await (await server.request("/app/frame")).text();
  scripts = [];
  for (const [directory, file] of islands) {
    const path = resolve(directory, file);
    const base = [cloud, root].find((each) => page.includes(`data-id="${islandIdFromFile(path, each)}"`));
    if (!base) throw new Error(`The page carries no id of ${file}.`);
    // Solid's development build, which warns about a computation without an owner (the launcher's guard, #5338)
    await buildIslands({ pattern: file, cwd: base, componentRoots: [directory], outdir: join(root, file), dev: true, verbose: false });
    scripts.push(`/islands/${file}/${islandIdFromFile(path, base)}.js`);
  }
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

/**
 * The Workspace's markup without what no one sees: made ids and what names them, hydration keys, the order of classes
 * and attributes, its own style rule, and what comes once the page is live (the most its grip may take, the grip's
 * place, the live parts' host, a symbol's own title and its hint's slot).
 */
const markup = (tab: Tab) =>
  tab.evaluate(() => {
    const unseen =
      /^(data-hk|id|for|aria-controls|aria-labelledby|aria-describedby|data-k2-ws|aria-valuemax|aria-valuenow|aria-valuetext)$/;
    const walk = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
      // a script shows nothing: the server's go before the page loads (see `open`), and the browser's render keeps an
      // empty one where a Workspace sends its call to the head's fold
      if (!(node instanceof HTMLElement) || /^(style|script)$/.test(node.localName) || node.dataset.k2WsLive !== undefined) return "";
      const attributes = [...node.attributes]
        // a symbol of the rail names itself in a hint once the page is live, in place of the browser's own
        .filter(({ name }) => !unseen.test(name) && !(/^(title|data-slot)$/.test(name) && node.matches(".k2-ws-side :is(.k2-btn, .k2-ni)")))
        .map(({ name, value }) => {
          if (name === "class") return `class=${value.split(/\s+/).filter(Boolean).sort().join(" ")}`;
          if (name !== "style") return `${name}=${value}`;
          const rules = value
            .split(";")
            .map((rule) => rule.trim().replace(/:\s+/, ":"))
            .filter((rule) => rule && !/^(container-name|--k2-grip-top)/.test(rule));
          return `style=${rules.sort().join(";")}`;
        })
        .filter((attribute) => attribute !== "style=")
        .sort();
      return `<${node.localName} ${attributes.join(" ")}>${[...node.childNodes].map(walk).join("")}</${node.localName}>`;
    };
    return walk(document.querySelector("[data-k2-workspace]")!);
  });

/** Where every part of the page stands. */
const boxes = (tab: Tab) =>
  tab.$$eval("[data-k2-workspace], [data-k2-workspace] [data-k2-part], .k2-ws-side, .k2-grip", (parts) =>
    parts
      .filter((part) => !part.closest("[data-k2-ws-live]"))
      .map((part) => {
        const box = part.getBoundingClientRect();
        return `${[...part.classList].join(" ")} ${[box.x, box.y, box.width, box.height].map(Math.round).join(",")}`.trim();
      }),
  );

const open = async (held?: Promise<void>) => {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "de" });
  tab.setDefaultTimeout(5000);
  const errors = pageErrors(tab);
  let sent = "";
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const island = /^\/islands\/(.+)$/.exec(url.pathname)?.[1];
    // a slow chunk: the one that brings the frame to life
    if (island && held && !scripts.includes(url.pathname) && readFileSync(join(root, island), "utf8").includes("k2WsLive")) await held;
    if (island) return route.fulfill({ contentType: "text/javascript", path: join(root, island) });
    if (url.pathname !== "/app/frame") return route.fulfill({ status: 204, body: "" });
    // cookie-store: the server request's header; a write of the page was awaited with storedCookie before the reload
    const cookie = (await tab.context().cookies(origin)).map(({ name, value }) => `${name}=${value}`).join("; ");
    const response = await server.request("/app/frame", { headers: { Cookie: cookie, "Accept-Language": "de" } });
    expect(response.status).toBe(200);
    // the page's other islands (the shell's) are not the subject: only the two under test run
    sent = (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "").replace(/<link\b[^>]*>/g, "");
    await route.fulfill({ contentType: "text/html", body: sent.replace("</head>", `<style>${css}</style></head>`) });
  });
  /** Loads the page as the server sends it, then lets the browser render it again: both say and place the same. */
  const load = async () => {
    await tab.goto(`${origin}/app/frame`);
    await settled(tab);
    const server = { markup: await markup(tab), boxes: await boxes(tab) };
    for (const script of scripts) await tab.addScriptTag({ type: "module", url: `${origin}${script}` });
    // the browser's own Workspace stands once its island took the server's markup (its hydration keys are gone)
    await tab.waitForFunction(() => document.querySelector("[data-k2-workspace] [data-k2-ws-live]") !== null);
    await settled(tab);
    expect(await markup(tab)).toBe(server.markup);
    expect(await boxes(tab)).toEqual(server.boxes);
    return sent;
  };
  return { tab, errors, load };
};

/** The sidebar is `px` wide. */
const wide = (tab: Tab, px: number) =>
  tab.waitForFunction((px) => Math.round(document.querySelector(".k2-ws-side")!.getBoundingClientRect().width) === px, px);

/** What the app's cookie says now, as the server will read it. */
const kept = async (tab: Tab) => {
  const cookie = await storedCookie(tab, cookieName);
  return readAppWorkspaceLayoutCookie(`${cookieName}=${cookie?.value}`, "frame")?.sidebarCollapsed;
};

test("an island's sidebar: the browser's first render is the server's, open and collapsed, and the cookie keeps it across reloads", async () => {
  const { tab, errors, load } = await open();
  try {
    const first = await load();
    expect(first).not.toContain('data-collapsed=""');
    expect(first).not.toContain("data-sidebar-collapsed");
    await wide(tab, 248);

    // collapsed: the cookie says so, and the next page comes collapsed from the server
    await tab.locator(".k2-ws-side + .k2-seam > .k2-grip").focus();
    await tab.keyboard.press("Enter");
    await wide(tab, 56);
    expect(await kept(tab)).toBe(true);
    const second = await load();
    expect(second).toMatch(/data-collapsed=""/);
    expect(second).toMatch(/data-sidebar-collapsed=""/);
    await wide(tab, 56);

    // the deeds of the rail call through after the reload
    await tab.locator(".k2-ws-side").getByRole("button", { name: "Neuer Auftrag" }).click();
    await tab.locator(".k2-ws-side").getByRole("button", { name: "In Auftrag suchen" }).click();
    expect(await tab.evaluate(() => window.__frameDeeds)).toEqual(["create", "search"]);

    // and open again
    await tab.locator(".k2-ws-side + .k2-seam > .k2-grip").focus();
    await tab.keyboard.press("Enter");
    await wide(tab, 248);
    expect(await kept(tab)).toBe(false);
    expect(await load()).not.toContain('data-collapsed=""');
    await wide(tab, 248);
    expect(errors).toEqual([]);
  } finally {
    await tab.context().close();
  }
}, 60_000);

test("a sidebar narrowed before the frame has loaded comes narrowed from the server after a reload", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { tab, errors } = await open(held);
  try {
    await tab.goto(`${origin}/app/frame`);
    await settled(tab);
    await tab.addScriptTag({ type: "module", url: `${origin}${scripts[0]}` });
    // the island's own Workspace took the server's markup; the frame that brings it to life is still on its way
    await tab.waitForFunction(() => document.querySelector("[data-k2-workspace] [data-hk]") === null);
    await tab.locator(".k2-ws-side + .k2-seam > .k2-grip").focus();
    await tab.keyboard.press("Enter");
    await wide(tab, 56);
    expect(await tab.locator("[data-k2-ws-live]").count()).toBe(0);
    expect(await kept(tab)).toBe(true);
    await tab.goto(`${origin}/app/frame`);
    await settled(tab);
    await wide(tab, 56);
    expect(await tab.locator(".k2-ws").getAttribute("data-collapsed")).toBe("");
    expect(errors).toEqual([]);
  } finally {
    release();
    await tab.context().close();
  }
}, 60_000);
