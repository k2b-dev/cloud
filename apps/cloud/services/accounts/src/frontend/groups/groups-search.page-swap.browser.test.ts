import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService, coreSettings } from "@k2b/cloud/services";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Page } from "playwright";
import { buildIslands } from "../../../../../../../packages/ssr/src/build";
import { launchBrowser, launchHookMs, pageErrors } from "../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";

// The group list's head search on a running page: the real page with the real `Layout`, its islands and the shell's
// page swap (`installPageSwap()`), at 390 px on a touch phone, where search stays above the filters, and at
// 1280 px. Enter searches through a page swap; the person goes on typing while the list loads, and the field keeps
// those words, the caret and the focus on the page that arrives, so a second Enter sends them.
setDefaultTimeout(60_000);
const repository = resolve(import.meta.dir, "../../../../../../..");
const accounts = resolve(import.meta.dir, "../../..");
// Island ids follow each file's path from the repository, the same root for the server's markup and the browser build.
registerSsrTestPlugin({ dev: true, rootDir: repository, componentRoots: [] });
const { default: handler } = await import("./page");

/** Invented member who opens the list. */
const member = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "j.ortmann",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Jona",
  sn: "Ortmann",
  displayName: "Jona Ortmann",
  mail: "j.ortmann@holzwerk-brandt.example",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const apps: CloudRuntime["apps"] = [
  {
    id: "accounts",
    name: "Accounts",
    icon: "ti ti-users-group",
    description: "",
    routes: ["/app/accounts"],
    nav: { href: "/app/accounts", section: "primary" },
  },
];

/** Invented groups the list shows. */
const GROUPS = ["Vertrieb", "Verwaltung", "Versand", "Werkstatt", "Lager"].map((name, index) => ({
  id: `33333333-3333-4333-8333-${String(index + 1).padStart(12, "0")}`,
  name,
  provider: "local" as const,
  description: null,
  gidnumber: null,
  personalOwner: null,
}));

const teams = Array.from({ length: 203 }, (_, i) => ({
  ...GROUPS[0]!,
  id: `44444444-4444-4444-8444-${String(i + 1).padStart(12, "0")}`,
  name: `team-${i + 1}`,
  label: `Team ${i + 1}`,
}));

const spies = [
  stubRailSnapshot(),
  spyOn(coreSettings, "get").mockResolvedValue(false),
  spyOn(accountsAppService.group, "list").mockImplementation(async (config) => {
    const search = config?.filter?.search?.toLowerCase() ?? "";
    if (search === "team") {
      const page = config?.pagination?.page ?? 1;
      const perPage = config?.pagination?.perPage ?? 100;
      return {
        items: teams.slice((page - 1) * perPage, page * perPage),
        page,
        perPage,
        total: teams.length,
        hasNext: page * perPage < teams.length,
      };
    }
    const items = GROUPS.filter((group) => group.name.toLowerCase().includes(search));
    return { items, page: 1, perPage: items.length, total: items.length, hasNext: false };
  }),
];

const pages = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
pages.use("*", async (c, next) => {
  c.set("actor", { kind: "user", user: member });
  c.set("accessSubject", { type: "user", userId: member.id });
  c.set("credentialKind", "session");
  c.set("user", member);
  c.set("runtime", { apps });
  await next();
});
pages.get("/app/accounts/groups", ...handler);

let browser: Awaited<ReturnType<typeof launchBrowser>>;
let served: ReturnType<typeof Bun.serve>;
let output: string;
let origin: string;
/** While set, the swap's fetch of a searched list waits for it; `asked` resolves when one arrived. */
let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let asked = Promise.withResolvers<void>();

beforeAll(async () => {
  output = mkdtempSync(join(tmpdir(), "accounts-groups-search-"));
  await buildIslands({
    pattern: "**/*.{island,client}.tsx",
    cwd: repository,
    componentRoots: [resolve(repository, "packages/cloud/src"), resolve(accounts, "src/frontend")],
    outdir: output,
    // Solid's development build, which warns about a computation without an owner (the launcher's guard, #5338)
    dev: true,
    verbose: false,
  });
  const styles = [resolve(repository, "packages/cloud/src/styles/global.css"), resolve(accounts, "src/styles/app.css")];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const css = [
    ...(await Promise.all(built.map((build) => build.outputs[0]!.text()))),
    readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8"),
  ].join("\n");
  served = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/fixture.css") return new Response(css, { headers: { "content-type": "text/css" } });
      // The shipped loader asks for <prefix>/<entry>.js; every prefix serves this one build.
      if (url.pathname.includes("/_ssr/")) {
        const file = Bun.file(join(output, url.pathname.split("/").at(-1)!));
        return (await file.exists())
          ? new Response(file, { headers: { "content-type": "text/javascript" } })
          : new Response("missing", { status: 404 });
      }
      if (url.pathname !== "/app/accounts/groups") return new Response(null, { status: 204 });
      if (request.headers.get("sec-fetch-dest") !== "document" && url.searchParams.has("q") && gate) {
        asked.resolve();
        await gate.promise;
      }
      const response = await pages.fetch(request);
      if (!response.headers.get("content-type")?.includes("text/html")) return response;
      // Keep the shipped island loader; drop the other module scripts and the stylesheets this server does not build.
      const html = (await response.text())
        .replace(/<script type="module"(?![^>]*data-ssr-assets)[^>]*>[\s\S]*?<\/script>/g, "")
        .replace(/<link\b[^>]*rel="stylesheet"[^>]*>/g, "")
        .replace("</head>", '<link rel="stylesheet" href="/fixture.css"></head>');
      return new Response(html, { status: response.status, headers: response.headers });
    },
  });
  origin = `http://127.0.0.1:${served.port}`;
}, 60_000);
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);

afterAll(async () => {
  gate?.resolve();
  try {
    await browser?.close();
  } finally {
    try {
      await served?.stop(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
      if (output) rmSync(output, { recursive: true, force: true });
    }
  }
});

const FIELD = 'main [data-k2-part="FilterBar"] input[type="search"][name="q"]';

/** The head's search field: words, caret, focus, and the list's rows the page shows. */
const field = (page: Page) =>
  page.evaluate((selector) => {
    const input = document.querySelector<HTMLInputElement>(selector);
    return {
      value: input?.value,
      caret: [input?.selectionStart, input?.selectionEnd],
      focused: input !== null && document.activeElement === input,
      searched: new URL(location.href).searchParams.get("q"),
    };
  }, FIELD);

/** The list's page with its islands mounted and the shell's page swap installed, and the errors it throws. */
const open = async (width: number, address = ""): Promise<{ page: Page; errors: string[] }> => {
  const phone = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone,
    hasTouch: phone,
    locale: "en",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  });
  const errors = pageErrors(page);
  // The browser's time zone is known, so the shell does not load the page a second time to render with it.
  await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: origin }]);
  await page.goto(`${origin}/app/accounts/groups${address}`);
  await mounted(page);
  return { page, errors };
};

/**
 * Every island of the page mounted (the runtime takes each wrapper's props comment when it renders it), and the shell
 * installed the swap (nav's live region). The server's markup already shows the search field before that.
 */
const mounted = (page: Page) =>
  page.waitForFunction(
    () =>
      document.querySelector("[data-nav-announcer]") !== null &&
      [...document.querySelectorAll("solid-island,solid-client")].every(
        (island) => ![...island.childNodes].some((node) => node.nodeType === Node.COMMENT_NODE && node.nodeValue?.startsWith("ssr-props:")),
      ),
  );

/** Focuses the search as the person does: tap on a phone, click on a desk. */
const focusSearch = async (page: Page, width: number) => {
  if (width < 600) await page.locator(FIELD).tap();
  else await page.locator(FIELD).click();
  await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), FIELD);
};

for (const width of [390, 1280])
  test(`${width} px: words typed while the searched list loads stay in the head's field, with caret and focus`, async () => {
    const { page, errors } = await open(width);
    try {
      await focusSearch(page, width);
      await page.keyboard.type("ver");
      gate = Promise.withResolvers<void>();
      await page.keyboard.press("Enter");
      await asked.promise;
      // the person goes on typing, and puts the caret back before the last letters
      await page.keyboard.type("trieb");
      await page.evaluate((selector) => {
        const input = document.querySelector<HTMLInputElement>(selector)!;
        input.setSelectionRange(5, 5);
        Object.assign(window, { departing: input });
      }, FIELD);
      gate.resolve();
      gate = undefined;
      await page.waitForFunction(() => {
        const departing = (window as unknown as { departing: Element }).departing;
        return !departing.isConnected && new URL(location.href).searchParams.get("q") === "ver";
      });
      // the list of "ver" arrived; the field keeps "vertrieb" with the caret where it was, and the focus
      expect(await field(page)).toEqual({ value: "vertrieb", caret: [5, 5], focused: true, searched: "ver" });
      expect(await page.evaluate(() => document.querySelector("main")?.textContent)).toContain("Versand");
      // the field's island heard the words: a second Enter searches them
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => new URL(location.href).searchParams.get("q") === "vertrieb");
      await page.waitForFunction(() => !document.querySelector("main")?.textContent?.includes("Versand"));
      expect(await field(page)).toMatchObject({ value: "vertrieb", focused: true, searched: "vertrieb" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const width of [390, 1280])
  test(`${width} px: scrolling from a saved group page retains labels, ownership and the original list link`, async () => {
    const { page, errors } = await open(width, "?scope=all&provider=local&q=team&page=2");
    try {
      const calls: string[] = [];
      await page.route("**/api/accounts/groups?**", (route) => {
        calls.push(route.request().url());
        return route.fulfill({
          json: {
            groups: teams.slice(200).map((group, i) => ({ ...group, managed: i === 2, gidnumber: i === 0 ? 1234 : null })),
            pagination: { page: 3, per_page: 100, total: teams.length, total_pages: 3, has_next: false },
          },
        });
      });
      const viewport = page.locator(".k2-pane > .k2-scroll").last();
      expect(await page.locator("[data-virtual-index]:visible").count()).toBeLessThan(100);
      await viewport.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const last = page.locator('[data-virtual-index="102"]:visible');
      await last.waitFor();
      expect(await last.textContent()).toContain("Team 203");
      expect(await last.textContent()).toContain("Managed");
      const link = await last.locator("a").first().getAttribute("href");
      const detail = new URL(link!, origin);
      expect(detail.pathname).toBe(`/app/accounts/groups/${teams.at(-1)!.id}`);
      expect(Object.fromEntries(detail.searchParams)).toEqual({
        list_page: "2",
        list_scope: "all",
        list_provider: "local",
        list_search: "team",
      });
      expect(calls).toHaveLength(1);
      expect(Object.fromEntries(new URL(calls[0]!).searchParams)).toEqual({
        page: "3",
        per_page: "100",
        scope: "all",
        provider: "local",
        search: "team",
      });
      expect(await page.locator("[data-status-row]").textContent()).toContain("1 managed by me");
      expect(await page.locator("[data-virtual-index]:visible").count()).toBeLessThan(100);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("when access to groups is lost a retry reads the list from the server again", async () => {
  const { page, errors } = await open(1280, "?q=team");
  try {
    await page.route("**/api/accounts/groups?**", (route) => route.fulfill({ status: 403, json: { message: "Forbidden" } }), { times: 1 });
    await page.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const retry = page.getByRole("button", { name: /try again|retry/i });
    await retry.waitFor();
    expect(await page.locator("[data-virtual-index]").count()).toBe(0);
    const retried: string[] = [];
    await page.route("**/api/accounts/groups?**", (route) => {
      retried.push(route.request().url());
      return route.fulfill({
        json: {
          groups: [{ ...teams[0]!, label: "Team restored", managed: false }],
          pagination: { page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false },
        },
      });
    });
    await retry.click();
    await page.getByText("Team restored", { exact: true }).first().waitFor();
    expect(retried).toHaveLength(1);
    expect(new URL(retried[0]!).searchParams.get("search")).toBe("team");
    expect(new URL(retried[0]!).searchParams.get("page")).toBe("1");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
