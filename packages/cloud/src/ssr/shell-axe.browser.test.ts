import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";
import type { RuntimeContext } from "./runtime";

// The shell around every v2 page passes axe (WCAG 2.1 A and AA, and the landmark rules) at 1920, 1440 and 390 px, so an app
// page's check finds only what the app owns: the rail, the phone bar, the search, the profile and the notices above the
// page. The page is the real `Layout`'s server HTML with the global stylesheet, as Chat on v2 draws it (a sidebar, no
// head), for a complete profile and for the worst case (no names, an account that runs out in three days).
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });

const { defineApp } = await import("../_internal/define-app");
const { person } = await import("../_internal/define-app.test-fixture");
const { default: Layout } = await import("./Layout");
const rail = await import("../services/rail-snapshot");
const settings = await import("../server/middleware/settings");
const help = await import("./help");
const consent = await import("./panel-consent");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");
const { List, Nav, Pane, Row, Workspace } = await import("@k2b/ui/v2");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(help, "preloadLayoutHelp").mockResolvedValue(null),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];

const NOW = new Date("2026-11-20T09:00:00Z");
/** No names, and the account runs out in three days: every notice the shell shows above a page. */
const worst = {
  ...person,
  displayName: "",
  givenname: "",
  sn: "",
  accountExpires: "2026-11-23T09:00:00Z",
} satisfies User;

const workspace = () =>
  createComponent(Workspace, {
    get sidebar() {
      return createComponent(Nav, {
        title: "Chat",
        icon: "messages",
        primary: { label: "Neuer Chat", icon: "plus", href: "/app/axe/new" },
        groups: [{ items: [{ label: "Ungelesen", icon: "mail", count: 2, href: "/app/axe", current: true }] }],
      });
    },
    primary: { label: "Neuer Chat", icon: "plus", href: "/app/axe/new" },
    get children() {
      return createComponent(Pane, {
        label: "Ungelesen",
        get children() {
          return createComponent(List, {
            label: "Chats",
            get children() {
              return createComponent(Row, { lines: ["Werkstatt Nord", "Lena: Fotos sind da."], href: "/app/axe/c/1" });
            },
          });
        },
      });
    },
  });

const app = defineApp({
  id: "axe",
  name: "Chat",
  icon: "ti ti-messages",
  description: "Shell accessibility fixture",
  baseUrl: "http://axe:3000",
  routes: ["/app/axe"],
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/axe", section: "primary" } }] });
    c.set("user", c.req.query("who") === "worst" ? worst : person);
    await next();
  })
  .get(
    "/app/axe",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          fullPage: true,
          title: [{ title: "Start", href: "/" }, { title: "Chat", href: "/app/axe" }, { title: "Ungelesen" }],
          get children() {
            return workspace();
          },
        }),
    ),
  );

/** WCAG 2.0 and 2.1 at A and AA, and axe's landmark and region rules (best practice), as app ports run them. */
const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"];
/** The page's level-one heading is the page's own (its title), not the shell's: an app's check finds it. */
const appOwned = ["page-has-heading-one"];
// axe-core is a test dependency of @k2b/ui, whose browser helpers this test already uses
const axeSource = readFileSync(createRequire(resolve(import.meta.dir, "../../../ui/package.json")).resolve("axe-core/axe.min.js"), "utf8");

let browser: Browser;
let css: string;
beforeAll(async () => {
  setSystemTime(NOW);
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  setSystemTime();
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

/** The real page from Layout's server HTML with the global stylesheet, at `width`. */
const open = async (width: number, who: "person" | "worst", lang: "de" | "en"): Promise<Page> => {
  const response = await server.request(`/app/axe?who=${who}`, { headers: { "Accept-Language": lang } });
  expect(response.status).toBe(200);
  const phone = width < 768;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
  await page.setContent(await response.text());
  await page.addStyleTag({ content: css });
  await settled(page);
  return page;
};

/** One line per violation: `id: help — target, target`. */
const violations = async (page: Page): Promise<string[]> => {
  await page.addScriptTag({ content: axeSource });
  const result = (await page.evaluate(
    ({ tags, appOwned }) =>
      (window as unknown as { axe: { run: (context: Document, options: object) => Promise<unknown> } }).axe.run(document, {
        runOnly: { type: "tag", values: tags },
        rules: Object.fromEntries(appOwned.map((id) => [id, { enabled: false }])),
      }),
    { tags, appOwned },
  )) as { violations: { id: string; help: string; nodes: { target: unknown[] }[] }[] };
  return result.violations.map((found) => `${found.id}: ${found.help} — ${found.nodes.map((node) => node.target.join(" ")).join(", ")}`);
};

const cases = [
  { who: "person", lang: "de", name: "a complete profile" },
  { who: "worst", lang: "de", name: "the worst case" },
  { who: "worst", lang: "en", name: "the worst case in English" },
] as const;
// 1920 px: the rail spreads out with its names and the search's shortcut
for (const width of [1920, 1440, 390])
  for (const { who, lang, name } of cases)
    test(`${width} px, ${name}: the shell has no axe violations`, async () => {
      const page = await open(width, who, lang);
      try {
        expect(await violations(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
