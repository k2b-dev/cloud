import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page, Request, Route } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../ui/test/browser";
import { iconFontFile, iconSheet } from "../../../../ui/test/icon-font";
import { watchWindows } from "../../../../ui/test/windows";
import type { Account } from "./api";

// The section "Service accounts" in a real browser, against a small server of this file: every state of the list, a key
// that cannot be lost by accident, and every change of an account. Invented names only.
const cloud = resolve(import.meta.dir, "../../..");
const ui = resolve(cloud, "../ui");
const origin = "https://cloud.example.test";
setDefaultTimeout(30_000);
/** With a folder here every state is also saved as a picture. */
const shots = process.env.CLOUD_SERVICE_ACCOUNT_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");
const NOW = new Date("2027-03-10T10:00:00Z");
/** Holds the page at this moment. Only `Date` stands still, so timers and animations run as they do for a person. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(at);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return at;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "ServiceAccounts.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-service-accounts-test",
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
  if (!build.success) throw new AggregateError(build.logs, "The harness did not build");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
/** The fonts that Cloud ships, so the pictures and the lines of a key have the widths that people see. */
const fontsPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
beforeAll(async () => {
  const [script, styles, started] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(cloud, "src/styles/global.css")], plugins: [tailwind] }),
    launchBrowser(),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  harness = script;
  browser = started;
  css = ["@layer properties, theme, base, components, utilities;", await styles.outputs[0]!.text(), v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const uuid = (id: number) => `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const key = (id: number, expiresAt: string | null, lastUsedAt: string | null = null): NonNullable<Account["key"]> => ({
  id: uuid(900 + id),
  state: "active",
  createdAt: "2027-01-01T08:00:00Z",
  expiresAt,
  lastUsedAt,
});
const account = (id: number, name: string, more: Partial<Account> = {}): Account => ({
  id: uuid(id),
  name,
  avatarHash: null,
  level: "write",
  status: "active",
  key: key(id, "2027-06-30T10:00:00Z"),
  managedBy: null,
  createdAt: "2027-01-01T08:00:00Z",
  ...more,
});
const usual = (): Account[] => [
  account(1, "Website form", { key: key(1, "2027-06-30T10:00:00Z", "2027-03-10T08:40:00Z") }),
  account(2, "Scale", { level: "read", key: key(2, "2027-03-29T12:00:00Z", "2027-03-09T15:02:00Z") }),
  account(3, "Night backup", { level: "read", key: key(3, "2027-02-01T10:00:00Z", "2027-01-31T10:00:00Z") }),
  account(4, "Old import", { status: "disabled", key: key(4, null) }),
  account(5, "Label printer", { key: null }),
  account(6, "Weekly order", {
    key: null,
    managedBy: { appId: "core", for: { type: "core.code", id: "code-1" }, lastRunAt: "2027-03-09T15:02:00Z" },
  }),
  account(7, "Restock reminder", {
    key: null,
    managedBy: { appId: "shelves", for: { type: "shelves.reminder", id: "r1" }, lastRunAt: null },
  }),
];

const stateOf = ({ status, key: known }: Account, now: Date) => {
  if (known?.expiresAt && Date.parse(known.expiresAt) <= now.getTime()) return "expired";
  return status === "active" ? "active" : status === "disabled" ? "account_disabled" : "account_waiting";
};

/** As long as a real key. */
const tokenOf = (id: number) => `cld_${"a1b2c3d4".repeat(3)}_${"0O1lI8B5".repeat(7)}${String(id).padStart(8, "0")}`;

type Refusal = { status: number; code?: string; html?: true };
/** The routes that Cloud adds to an application, as far as the section can tell. */
class Server {
  levels = ["read", "write", "admin"];
  requests: { method: string; path: string; body: unknown }[] = [];
  /** Answers the next matching requests instead of the routes. */
  refuse: ((method: string, path: string, search: URLSearchParams) => Refusal | undefined) | undefined;
  /** Holds every answer back until it resolves. */
  hold: Promise<void> | undefined;
  /** Does what is asked, and then the answer gets lost on its way: the connection ends, or the gateway answers for the app. */
  loseAnswer: "connection" | "gateway" | undefined;
  private keys = 0;
  /** What the clock of the server says. */
  now = NOW;
  constructor(
    public accounts: Account[],
    readonly objectId = "harbour 1",
  ) {}

  readonly offerPath = "/api/resources/types/shelves.shelf/service-accounts";
  readonly path = "/api/shelves/_cloud/service-accounts/shelf";

  async answer(route: Route, request: Request) {
    const url = new URL(request.url());
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : undefined;
    this.requests.push({ method, path: url.pathname, body });
    await this.hold;
    const refusal = this.refuse?.(method, url.pathname, url.searchParams);
    if (refusal)
      return refusal.html
        ? route.fulfill({ status: refusal.status, contentType: "text/html", body: "<h1>Bad gateway</h1>" })
        : route.fulfill({ status: refusal.status, json: { code: refusal.code, message: "Refused" } });
    // The clock of the server decides whether a key works, whatever the device of the person says.
    this.accounts = this.accounts.map((entry) => ({ ...entry, key: entry.key && { ...entry.key, state: stateOf(entry, this.now) } }));
    const [status, json] = this.handle(method, url, body);
    if (this.loseAnswer === "connection" && method !== "GET") return route.abort("connectionreset");
    if (this.loseAnswer && method !== "GET")
      return route.fulfill({ status: 504, contentType: "text/html", body: "<h1>Gateway timeout</h1>" });
    return route.fulfill({ status, json });
  }
  private newKey(expiresAt: string | null) {
    return { ...key(100 + ++this.keys, expiresAt), createdAt: this.now.toISOString(), token: tokenOf(this.keys) };
  }
  private handle(method: string, url: URL, body: Record<string, unknown> = {}): [number, unknown] {
    if (url.pathname === this.offerPath) return [200, { path: this.path, levels: this.levels }];
    const [object, id, part, keyId] = url.pathname.slice(this.path.length + 1).split("/");
    if (object !== encodeURIComponent(this.objectId)) return [404, { message: "Not found" }];
    if (!id && method === "GET") {
      const page = Number(url.searchParams.get("page"));
      const size = Number(url.searchParams.get("per_page"));
      const total = this.accounts.length;
      const pagination = { page, per_page: size, total, total_pages: Math.ceil(total / size), has_next: page * size < total };
      return [200, { items: this.accounts.slice((page - 1) * size, page * size), pagination }];
    }
    if (!id) {
      const wanted = body as { name: string; level: Account["level"]; key: { expiresAt: string | null } | null };
      const made = wanted.key && this.newKey(wanted.key.expiresAt);
      const created = account(200 + this.accounts.length, wanted.name, {
        level: wanted.level,
        key: made && { id: made.id, state: "active", createdAt: made.createdAt, expiresAt: made.expiresAt, lastUsedAt: null },
      });
      this.accounts = [...this.accounts, created];
      return [201, { account: created, key: made && { id: made.id, expiresAt: made.expiresAt, token: made.token } }];
    }
    const known = this.accounts.find((entry) => entry.id === id);
    if (!known) return [404, { message: "Not found" }];
    const change = (now: Partial<Account>) => {
      const changed = { ...known, ...now };
      this.accounts = this.accounts.map((entry) => (entry.id === id ? changed : entry));
      return changed;
    };
    if (part === "avatar") {
      const { avatarHash } = method === "GET" ? known : change({ avatarHash: "new" });
      return [200, { kind: "built", built: body.built ?? robotAvatarFromSeed(known.id), hasPhoto: false, photo: null, avatarHash }];
    }
    if (part === "key" && method === "POST") {
      // As in the service: a new key takes the place of the one that is there now, or of none.
      if (known.key?.id !== keyId) return [409, { message: "The key changed" }];
      const keeps = keyId && !("expiresAt" in body);
      const expiresAt = keeps ? (known.key?.expiresAt ?? null) : (body.expiresAt as string | null);
      if (expiresAt !== null && Date.parse(expiresAt) <= this.now.getTime())
        return [400, { code: "API_KEY_END_IN_PAST", message: "Expiry must be in the future" }];
      const { token, ...made } = this.newKey(expiresAt);
      return [201, { account: change({ key: made }), key: { id: made.id, expiresAt, token } }];
    }
    if (part === "key") return [200, change({ key: null })];
    if (method === "PATCH") return [200, change(body)];
    this.accounts = this.accounts.filter((entry) => entry.id !== id);
    return [200, { deleted: true }];
  }
  changes() {
    return this.requests.filter(({ method }) => method !== "GET");
  }
}

type View = { width: number; height: number; name: string };
const desktop: View = { width: 1440, height: 900, name: "1440" };
const phone: View = { width: 390, height: 844, name: "390" };
type Options = {
  view?: View;
  locale?: "en" | "de";
  dark?: boolean;
  timeZone?: string;
  clipboard?: "refuses";
  views?: true;
  second?: Server;
  /** What the application says about the level "Edit". */
  edit?: string;
  /** What the clock of the person's device says. */
  clock?: Date;
};

/** Opens the page, runs `run`, and fails for every error of the page. */
const withPage = async (
  server: Server,
  { view = desktop, locale = "en", dark = false, timeZone = "Europe/Berlin", clipboard, views, second, edit = "", clock = NOW }: Options,
  run: (tab: Page) => Promise<void>,
) => {
  const phoneView = view.width < 1024;
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: phoneView,
    hasTouch: phoneView,
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
    timezoneId: timeZone,
    locale: locale === "de" ? "de-DE" : "en-GB",
  });
  try {
    const tab = await context.newPage();
    tab.setDefaultTimeout(10_000);
    await tab.addInitScript(pinPageClock, clock.getTime());
    const errors = pageErrors(tab);
    await tab.addInitScript((refuses) => {
      const copied: string[] = [];
      Object.assign(window, { copied });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (text: string) => {
            if (refuses) return Promise.reject(new Error("refused"));
            copied.push(text);
            return Promise.resolve();
          },
        },
      });
      if (refuses) document.execCommand = () => false;
    }, clipboard === "refuses");
    await tab.route(`${origin}/**`, async (route, request) => {
      const { pathname } = new URL(request.url());
      if (pathname === "/shelf")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body:
            `<!doctype html><html lang="${locale}" data-object="${server.objectId}" data-edit="${edit}" class="${dark ? "dark" : "light"}"><head><meta charset="utf-8"><title>Shelf</title>` +
            `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/tabler-icons.css">` +
            `<style>${css}</style><style>html,body{margin:0;height:100%}[data-object] .k2-ui:has(>.k2-ws){position:fixed;inset:0;display:flex}</style></head>` +
            `<body class="k2b-ui"><script src="/harness.js"></script></body></html>`,
        });
      if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
      if (pathname === "/fonts.css") return route.fulfill({ path: fontsPath });
      if (pathname.startsWith("/fonts/")) return route.fulfill({ path: join(dirname(fontsPath), "fonts", basename(pathname)) });
      if (pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
      if (pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(pathname) });
      if (pathname.startsWith("/api/accounts/users/"))
        return route.fulfill({ contentType: "image/svg+xml", body: robot(pathname.split("/")[4] ?? "") });
      const ofSecond = second && pathname.startsWith(`${second.path}/${encodeURIComponent(second.objectId)}`);
      return (ofSecond ? second : server).answer(route, request);
    });
    // With views the section stands behind one of them, so the page has an entry in the history to go back to.
    await tab.goto(`${origin}/shelf${second ? `?object=${server.objectId}` : views ? "?view=boxes" : ""}`);
    if (views) await tab.getByRole("button", { name: "Show the accounts" }).click();
    await tab.getByRole("heading", { name: locale === "de" ? "Dienstkonten" : "Service accounts" }).waitFor();
    await run(tab);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const { renderAvatarSvg } = await import("../../shared/avatar-art");
const { robotAvatarFromSeed } = await import("../../contracts/avatar");
const robot = (seed: string) => renderAvatarSvg(robotAvatarFromSeed(seed));

const picture = async (tab: Page, name: string) => {
  if (!shots) return;
  await settled(tab);
  await tab.screenshot({ path: join(shots, `${name}.png`) });
};
const section = (tab: Page) =>
  tab.locator("section").filter({ has: tab.getByRole("heading", { name: /^(Service accounts|Dienstkonten)$/ }) });
const row = (tab: Page, name: string) => section(tab).getByRole("button", { name });
/** Everything that the row of this account says. */
const line = async (tab: Page, name: string) =>
  (await row(tab, name).first().locator("xpath=ancestor-or-self::*[@data-k2-part='Row']").innerText()).replace(/\s+/g, " ");
const dialog = (tab: Page, name: string | RegExp) => tab.getByRole("dialog", { name });
const DISABLED = "An administrator has disabled this service account. Only an administrator can enable it.";
const question = (tab: Page) => tab.getByRole("alertdialog");
/** What the dialog says about an account that the server no longer has for this person. */
const DELETED = {
  en: { title: "This service account is no longer available", close: "Close", name: "Name" },
  de: { title: "Dieses Dienstkonto ist nicht mehr verfügbar", close: "Schließen", name: "Name" },
};
/** Nothing in the frame can be pressed but the ways out of it. */
const onlyCloses = async (frame: Locator, close: string) => {
  const names = await frame
    .locator("button:not(:disabled)")
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? one.textContent));
  expect(new Set(names)).toEqual(new Set([close]));
};
/** The person comes back to this tab from another one. */
const comeBackTo = (tab: Page) => tab.evaluate(() => window.dispatchEvent(new Event("focus")));
/** Waits until the dialog has this name in its field. */
const nameIs = async (frame: Locator, name: string) => {
  const field = await frame.getByRole("textbox", { name: "Name" }).elementHandle();
  await frame
    .page()
    .waitForFunction(([input, wanted]) => input instanceof HTMLInputElement && input.value === wanted, [field, name] as const);
};
/** Whether the focus stands on a control inside this part and has not fallen to the page. */
const holdsFocus = (part: Locator) =>
  part.evaluate((element) => element !== document.activeElement && element.contains(document.activeElement));
/** Every way to try again that the page offers. */
const retries = (tab: Page) => tab.getByRole("button", { name: /^(Try again|Retry)$/ });
/** Nothing stands over the page. The title that went away says less: another step of the dialog can have taken its place. */
const allClosed = async (tab: Page) => {
  for (const role of ["dialog", "alertdialog"] as const) await tab.getByRole(role).first().waitFor({ state: "detached" });
};
/** Whether the words of the title stand inside the frame, and left of a close button at their height. */
const titleFits = (frame: Locator) =>
  frame.evaluate((element) => {
    const title = element.querySelector("h1, h2, h3");
    if (!title) throw new Error("The dialog has no title");
    const words = document.createRange();
    words.selectNodeContents(title);
    const [text, own] = [words.getBoundingClientRect(), element.getBoundingClientRect()];
    const bar = element.querySelector("[data-slot='head'] > .k2-bar");
    const close = bar?.querySelector("button")?.getBoundingClientRect();
    const end = bar ? own.right - Number.parseFloat(getComputedStyle(bar).paddingRight) : 0;
    return text.left >= own.left && text.right <= (close ? close.left : end);
  });
/** The page goes to another address of its own, or shows another object without a step in the history. */
const openAddress = (tab: Page, search: string) => tab.evaluate((next) => Reflect.get(window, "openAddress")(next), search);
const showObject = (tab: Page, id: string) => tab.evaluate((next) => Reflect.get(window, "showObject")(next), id);
const copied = (tab: Page) => tab.evaluate(() => Reflect.get(window, "copied") as string[]);
const selected = (tab: Page) => tab.evaluate(() => document.getSelection()?.toString());
/** No fault of the design system, nothing wider than the page, and no violation of WCAG 2.2 AA. */
const clean = async (tab: Page) => {
  await settled(tab);
  const outline = await describeV2Page(tab);
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await tab.addScriptTag({ content: axeSource });
  const violations = await tab.evaluate(async () => {
    type Violation = { id: string; nodes: { target: string[] }[] };
    type Axe = { run: (context: Document, options: unknown) => Promise<{ violations: Violation[] }> };
    const result = await (Reflect.get(window, "axe") as Axe).run(document, {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return result.violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
  expect(violations).toEqual([]);
};

const looks: (Options & { name: string })[] = [
  { name: "1440", view: desktop },
  { name: "390", view: phone },
  { name: "1440-de", view: desktop, locale: "de" },
  { name: "390-de-dark", view: phone, locale: "de", dark: true },
  { name: "1440-dark", view: desktop, dark: true },
];

describe("the section", () => {
  test("a finger opens an account anywhere on its row, also on the arrow at the end", async () => {
    await withPage(new Server(usual()), { view: phone }, async (tab) => {
      await row(tab, "Website form").waitFor();
      const box = await section(tab).locator(".k2-row").filter({ hasText: "Website form" }).boundingBox();
      if (!box) throw new Error("The row is not on the page");
      await tab.touchscreen.tap(box.x + box.width - 24, box.y + box.height / 2);
      await dialog(tab, "Service account").waitFor();
    });
  });

  test.each([desktop, phone])("$name: a new key shows every character inside its field", async (view) => {
    await withPage(new Server(usual()), { view }, async (tab) => {
      await section(tab).getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const field = dialog(tab, "Harbour scale is ready").getByRole("group", { name: "API key" });
      const value = field.locator("code");
      await value.waitFor();
      await settled(tab);
      const look = () =>
        value.evaluate((element) => {
          const own = element.getBoundingClientRect();
          const frame = element.parentElement?.getBoundingClientRect();
          return {
            inside: !!frame && own.top >= frame.top && own.bottom <= frame.bottom && element.scrollWidth <= element.clientWidth,
            height: own.height,
            // WebKit writes the name without quotes.
            font: getComputedStyle(element).fontFamily.split(",")[0]?.replaceAll('"', ""),
            loaded: document.fonts.check('400 13px "Geist Mono"'),
          };
        });
      const before = await look();
      expect(before).toMatchObject({ inside: true, font: "Geist Mono", loaded: true });
      expect(await value.innerText()).toBe(tokenOf(1));
      await field.getByRole("button", { name: "Copy" }).click();
      await field.getByRole("button", { name: "Copied" }).waitFor();
      expect(await look()).toEqual(before);
    });
  });

  test.each(looks)("$name: the list, a new account and an opened one are clean", async (look) => {
    const german = look.locale === "de";
    const add = german ? "Neues Dienstkonto" : "New service account";
    await withPage(new Server(usual()), look, async (tab) => {
      await row(tab, "Website form").waitFor();
      await clean(tab);
      await picture(tab, `list-${look.name}`);

      await section(tab).getByRole("button", { name: add }).click();
      await dialog(tab, add).getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await clean(tab);
      await picture(tab, `new-${look.name}`);
      await dialog(tab, add)
        .getByRole("button", { name: german ? "Erstellen" : "Create", exact: true })
        .click();
      const ready = dialog(tab, german ? "Harbour scale ist bereit" : "Harbour scale is ready");
      await ready.waitFor();
      await clean(tab);
      await picture(tab, `ready-${look.name}`);
      await ready.getByRole("button", { name: german ? "Kopieren" : "Copy" }).click();
      await ready.getByRole("button", { name: german ? "Fertig" : "Done" }).click();

      await row(tab, "Scale").first().click();
      const opened = dialog(tab, german ? "Dienstkonto" : "Service account");
      await opened.waitFor();
      await clean(tab);
      await picture(tab, `opened-${look.name}`);
      await opened.getByRole("button", { name: german ? "Ersetzen" : "Replace" }).click();
      await dialog(tab, german ? "Schlüssel ersetzen?" : "Replace the API key?").waitFor();
      await clean(tab);
      await picture(tab, `replace-${look.name}`);
    });
  });

  test.each(["en", "de"] as const)("%s: on a phone the line of an account wraps, and nothing of it is cut off", async (locale) => {
    await withPage(new Server(usual()), { view: phone, locale }, async (tab) => {
      await row(tab, "Website form").first().waitFor();
      expect(await line(tab, "Website form")).toContain(
        locale === "de"
          ? "Darf bearbeiten · Schlüssel bis 30. Juni 2027 · zuletzt heute um 09:40"
          : "Can edit · Key until Jun 30, 2027 · last used today at 09:40",
      );
      await settled(tab);
      const cut = await section(tab)
        .locator(".k2-row *")
        .evaluateAll((parts) =>
          parts
            .filter(
              (part) => part.clientWidth > 0 && (part.scrollWidth > part.clientWidth + 1 || part.scrollHeight > part.clientHeight + 4),
            )
            .map((part) => `${part.className}: ${part.textContent}`),
        );
      expect(cut).toEqual([]);
    });
  });

  test("a row says the level, the end of the key and the last use in the time zone of the person", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      await row(tab, "Website form").waitFor();
      expect(await line(tab, "Website form")).toContain("Can edit · Key until Jun 30, 2027 · last used today at 09:40");
      expect(await line(tab, "Scale")).toContain("Can view · Key until Mar 29, 2027 · last used yesterday at 16:02");
      expect(await line(tab, "Scale")).toContain("Ends in 19 days");
      expect(await line(tab, "Night backup")).toContain("Key ended on Feb 1, 2027 · last used on Jan 31, 2027");
      expect(await line(tab, "Night backup")).toContain("Key ended");
      expect(await line(tab, "Old import")).toContain("Key without an end · never used");
      expect(await line(tab, "Old import")).toContain("Disabled");
      expect(await line(tab, "Label printer")).toContain("Can edit · No API key");
      expect(await line(tab, "Weekly order")).toContain("Can edit · Code · last used yesterday at 16:02");
      expect(await line(tab, "Restock reminder")).toEndWith("Can edit · Kept by the app");
    });
    await withPage(new Server(usual()), { locale: "de", timeZone: "Pacific/Auckland" }, async (tab) => {
      await row(tab, "Website form").waitFor();
      expect(await line(tab, "Weekly order")).toContain("Darf bearbeiten · Code · zuletzt heute um 04:02");
      // 08:40 in London is 21:40 of the same day in Auckland, where it is 23:00 now.
      expect(await line(tab, "Website form")).toContain("Darf bearbeiten · Schlüssel bis 30. Juni 2027 · zuletzt heute um 21:40");
      expect(await line(tab, "Scale")).toContain("Läuft in 20 Tagen ab");
    });
  });

  test.each([desktop, phone])("$name: loading, an empty list, and the first account", async (view) => {
    const server = new Server([]);
    let release = () => {};
    server.hold = new Promise((done) => {
      release = done;
    });
    await withPage(server, { view }, async (tab) => {
      await section(tab).locator('[data-k2-part="Loading"]').waitFor();
      expect(await tab.getByRole("button", { name: "New service account" }).count()).toBe(0);
      await picture(tab, `loading-${view.name}`);
      release();
      await tab.getByText("A service account is an account for a program", { exact: false }).waitFor();
      await clean(tab);
      await picture(tab, `empty-${view.name}`);
      await tab.getByRole("button", { name: "New service account" }).click();
      await dialog(tab, "New service account").waitFor();
    });
  });

  test("a list that was empty and cannot be read again says so and can be tried again", async () => {
    const server = new Server([]);
    await withPage(server, {}, async (tab) => {
      await tab.getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByRole("textbox", { name: "Name" }).fill("Scale");
      server.refuse = (method) => (method === "GET" ? { status: 502, html: true } : undefined);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Scale is ready");
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      await section(tab).getByText("The list may be out of date").waitFor();
      await clean(tab);
      await picture(tab, "empty-stale-1440");
      server.refuse = undefined;
      await retries(tab).press("Enter");
      await row(tab, "Scale").waitFor();
      expect(await retries(tab).count()).toBe(0);
      expect(await holdsFocus(tab.getByRole("region", { name: "Service accounts" }))).toBe(true);
    });
  });

  test("a failure says so and can be tried again; the list stays when only a refresh fails", async () => {
    const server = new Server(usual());
    server.refuse = () => ({ status: 502, html: true });
    await withPage(server, {}, async (tab) => {
      await tab.getByText("The app does not answer at the moment. Try again shortly.").waitFor();
      await clean(tab);
      await picture(tab, "failed-1440");
      server.refuse = undefined;
      await tab.getByRole("button", { name: "Try again" }).click();
      await row(tab, "Label printer").click();
      await dialog(tab, "Service account").getByRole("textbox", { name: "Name" }).fill("Big printer");
      server.refuse = (method) => (method === "GET" ? { status: 500 } : undefined);
      await dialog(tab, "Service account").getByRole("button", { name: "Save" }).click();
      await tab.getByText("The list may be out of date").waitFor();
      expect(await row(tab, "Label printer").count()).toBe(1);
      const refused = tab.waitForResponse((answer) => answer.status() === 500);
      await retries(tab).press("Enter");
      await refused;
      await settled(tab);
      expect(await retries(tab).evaluate((button) => button === document.activeElement)).toBe(true);
      server.refuse = undefined;
      await section(tab).getByRole("button", { name: "Try again" }).press("Enter");
      await row(tab, "Big printer").waitFor();
      await tab.getByText("The list may be out of date").waitFor({ state: "detached" });
      expect(await holdsFocus(tab.getByRole("region", { name: "Service accounts" }))).toBe(true);
    });
  });

  test.each([
    ["somebody who does not manage the object", { status: 403 }, "Only people who manage this can see and change its service accounts."],
    ["a type without service accounts", { status: 404, code: "SERVICE_ACCOUNTS_NOT_OFFERED" }, "There are no service accounts here."],
  ] as const)("%s sees one quiet sentence and nothing to press", async (_, refusal, words) => {
    const server = new Server(usual());
    server.refuse = () => refusal;
    await withPage(server, {}, async (tab) => {
      await tab.getByText(words).waitFor();
      expect(await section(tab).getByRole("button").count()).toBe(0);
      await clean(tab);
    });
  });

  test("somebody who loses the right meanwhile reads it in the dialog, and the list goes", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      await row(tab, "Website form").click();
      const opened = dialog(tab, "Service account");
      await opened.getByRole("radio", { name: /View/ }).check();
      server.refuse = () => ({ status: 403, code: "FORBIDDEN" });
      await opened.getByRole("button", { name: "Save" }).click();
      await opened.getByText("Only people who manage this can see and change its service accounts.").waitFor();
      // The list is read again after the refusal, so its rows go a moment later.
      await tab.getByText("Website form").waitFor({ state: "detached" });
    });
  });

  test("the levels are those of the type; with one level there is nothing to choose", async () => {
    const server = new Server([]);
    server.levels = ["write"];
    await withPage(server, {}, async (tab) => {
      await tab.getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByText("Can edit").waitFor();
      expect(await create.getByRole("radio").count()).toBe(0);
      await create.getByRole("textbox", { name: "Name" }).fill("Scale");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Scale is ready").waitFor();
      expect(server.changes()[0]?.body).toMatchObject({ level: "write" });
    });
  });

  test("where nobody can choose a level, the dialog says the sentence of the application too", async () => {
    const edit = "Books boxes and reads the drafts.";
    for (const [options, sentence] of [
      [{}, "Access"],
      [{ edit }, edit],
    ] as const) {
      const server = new Server(usual());
      server.levels = ["write"];
      await withPage(server, options, async (tab) => {
        await tab.getByRole("button", { name: "New service account" }).click();
        const create = dialog(tab, "New service account");
        await create.getByText("Can edit").waitFor();
        expect(await create.getByText(sentence, { exact: true }).count()).toBe(1);
        await create.getByRole("button", { name: "Close" }).first().click();
        // One that people manage, one of Code and one of the app.
        for (const name of ["Website form", "Weekly order", "Restock reminder"]) {
          await row(tab, name).click();
          const opened = dialog(tab, "Service account");
          await opened.getByText("Can edit").waitFor();
          expect([name, await opened.getByText(sentence, { exact: true }).count()]).toEqual([name, 1]);
          await opened.getByRole("button", { name: "Close" }).first().click();
          await opened.waitFor({ state: "detached" });
        }
      });
    }
  });

  test("where nobody can choose a level, the sentence of the application and what the level covers both show", async () => {
    const edit = "Books boxes and reads the drafts.";
    const server = new Server(usual());
    server.levels = ["write"];
    await withPage(server, { edit }, async (tab) => {
      await tab.evaluate(
        (code) => Reflect.get(window, "setLimits")({ [code]: { write: "Only two boxes" }, new: { write: "All boxes" } }),
        uuid(6),
      );
      await tab.getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByText("All boxes", { exact: true }).waitFor();
      expect(await visibleCount(create.getByText(edit, { exact: true }))).toBe(1);
      await create.getByRole("button", { name: "Close" }).first().click();
      await create.waitFor({ state: "detached" });
      await row(tab, "Weekly order").click();
      const opened = dialog(tab, "Service account");
      await opened.getByText("Only two boxes", { exact: true }).waitFor();
      expect(await visibleCount(opened.getByText(edit, { exact: true }))).toBe(1);
    });
  });

  test("the application can say what a program does with a level, and the other levels keep their sentence", async () => {
    const edit = "Books boxes and reads the drafts.";
    for (const [options, sentences] of [
      [{}, ["Reads what is here.", "Reads and changes what is here.", "Also changes settings and access."]],
      [{ edit }, ["Reads what is here.", edit, "Also changes settings and access."]],
    ] as const)
      await withPage(new Server([]), options, async (tab) => {
        await tab.getByRole("button", { name: "New service account" }).click();
        const create = dialog(tab, "New service account");
        await create.getByText(sentences[0]).waitFor();
        const said = await create
          .getByRole("radio")
          .evaluateAll((radios) =>
            radios.map((radio) => [
              radio.getAttribute("aria-label"),
              document.getElementById(radio.getAttribute("aria-describedby")?.split(" ")[0] ?? "")?.textContent,
            ]),
          );
        expect(said).toEqual(["View", "Edit", "Manage"].map((level, index) => [level, sentences[index]]));
      });
  });

  test("many accounts load as the list is scrolled, each once", async () => {
    const server = new Server(Array.from({ length: 120 }, (_, index) => account(index + 1, `Sensor ${index + 1}`)));
    await withPage(server, {}, async (tab) => {
      await row(tab, "Sensor 1").first().waitFor();
      expect(server.requests.filter(({ path }) => path.endsWith("/harbour%201"))).toHaveLength(1);
      for (let turn = 0; turn < 60 && (await section(tab).getByText("Sensor 120", { exact: true }).count()) === 0; turn++) {
        await tab.mouse.move(900, 600);
        await tab.mouse.wheel(0, 900);
        await settled(tab);
      }
      expect(await section(tab).getByText("Sensor 120", { exact: true }).count()).toBe(1);
      expect(server.requests.filter(({ path }) => path.endsWith("/harbour%201"))).toHaveLength(3);
    });
  });

  test("one failure of the list has one message and one way to try again", async () => {
    const server = new Server(Array.from({ length: 120 }, (_, index) => account(index + 1, `Sensor ${index + 1}`)));
    await withPage(server, {}, async (tab) => {
      await row(tab, "Sensor 1").first().waitFor();
      const [stale, more] = [tab.getByText("The list may be out of date"), tab.getByText("Couldn't load more entries")];
      server.refuse = (method) => (method === "GET" ? { status: 502, html: true } : undefined);
      for (let turn = 0; turn < 60 && (await more.count()) === 0; turn++) {
        await tab.mouse.move(900, 600);
        await tab.mouse.wheel(0, 900);
        await settled(tab);
      }
      expect([await stale.count(), await more.count(), await retries(tab).count()]).toEqual([0, 1, 1]);

      await row(tab, "Sensor 50").click();
      await stale.waitFor();
      await tab.keyboard.press("Escape");
      await allClosed(tab);
      expect([await stale.count(), await more.count(), await retries(tab).count()]).toEqual([1, 0, 1]);

      server.refuse = undefined;
      await retries(tab).click();
      await stale.waitFor({ state: "detached" });
      await settled(tab);
      expect(await retries(tab).count()).toBe(0);
    });
  });

  test.each([desktop, phone])("$name: long names break nothing", async (view) => {
    const long = "Donaudampfschifffahrtsgesellschaftskapitaensmuetze".repeat(2).slice(0, 100);
    const longest = "Hafenmeistereiverwaltungsangestellte".repeat(4).slice(0, 120);
    const server = new Server([
      account(1, long, { status: "disabled" }),
      account(2, "Import der Bestellungen aus dem Lager am Hafen für die Buchhaltung und das Qualitätsmanagement", {
        key: key(2, "2027-03-12T10:00:00Z"),
      }),
      account(3, "山田 花子 👩🏽‍🔬", { level: null }),
    ]);
    await withPage(server, { view, locale: "de" }, async (tab) => {
      await row(tab, long).waitFor();
      await clean(tab);
      await picture(tab, `long-${view.name}`);
      await row(tab, long).click();
      const opened = dialog(tab, "Dienstkonto");
      await opened.waitFor();
      await clean(tab);
      await picture(tab, `long-opened-${view.name}`);
      // The two titles that name the account: the name wraps, and nothing covers it.
      await opened
        .getByRole("button", { name: view === phone ? "Löschen" : "Dienstkonto löschen" })
        .last()
        .click();
      await question(tab).waitFor();
      expect(await titleFits(question(tab))).toBe(true);
      await clean(tab);
      await picture(tab, `long-delete-${view.name}`);
      await question(tab).getByRole("button", { name: "Abbrechen" }).click();
      await question(tab).waitFor({ state: "detached" });
      await opened.getByRole("button", { name: "Abbrechen" }).click();
      await allClosed(tab);
      await section(tab).getByRole("button", { name: "Neues Dienstkonto" }).click();
      const create = dialog(tab, "Neues Dienstkonto");
      await create.getByRole("textbox", { name: "Name" }).fill(longest);
      await create.getByRole("button", { name: "Erstellen", exact: true }).click();
      const ready = dialog(tab, `${longest} ist bereit`);
      await ready.waitFor();
      expect(await titleFits(ready)).toBe(true);
      await clean(tab);
      await picture(tab, `long-ready-${view.name}`);
    });
  });

  test.each(["a#b", "a?b", "a/b", "a%b", "../x", "ä 1"])("an object with the ID %s gets its own accounts and nothing else", async (id) => {
    const server = new Server(usual(), id);
    await withPage(server, {}, async (tab) => {
      await row(tab, "Label printer").click();
      const opened = dialog(tab, "Service account");
      await opened.getByRole("radio", { name: /View/ }).check();
      await opened.getByRole("button", { name: "Save" }).click();
      await allClosed(tab);
      const at = `${server.path}/${encodeURIComponent(id)}`;
      expect(server.changes()).toEqual([{ method: "PATCH", path: `${at}/${uuid(5)}`, body: { level: "read" } }]);
      const asked = new Set(server.requests.filter(({ method }) => method === "GET").map(({ path }) => path));
      expect([...asked]).toEqual([server.offerPath, at]);
    });
  });

  test("an object with the ID .. asks no other route, because an address would drop the ID", async () => {
    const server = new Server(usual(), "..");
    await withPage(server, {}, async (tab) => {
      await tab.getByText("That did not work. Try again.").waitFor();
      expect(server.requests.map(({ path }) => path)).toEqual([server.offerPath]);
    });
  });
});

describe("a new account", () => {
  const start = async (tab: Page) => {
    await section(tab).getByRole("button", { name: "New service account" }).click();
    const create = dialog(tab, "New service account");
    await create.waitFor();
    return create;
  };

  test("is created with its level, its robot and a key for 90 days, and the list has it", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await start(tab);
      expect(await create.getByRole("textbox", { name: "Name" }).evaluate((input) => input === document.activeElement)).toBe(true);
      await tab.keyboard.type("Harbour scale");
      await create.getByRole("radio", { name: /Manage/ }).check();
      expect(await create.getByText("added “Guest requests”").count()).toBe(1);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.waitFor();
      // Somebody can share something else with it later, so the dialog does not say that it works only here.
      await ready.getByText("It belongs here.").waitFor();
      const [created] = server.changes();
      expect(created?.body).toMatchObject({
        name: "Harbour scale",
        level: "admin",
        key: { expiresAt: "2027-06-08T10:00:00.000Z" },
        picture: { built: { kind: "robot" } },
      });
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Copied" }).waitFor();
      expect(await copied(tab)).toEqual([tokenOf(1)]);
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      await row(tab, "Harbour scale").waitFor();
      expect(await tab.getByText("a1b2c3d4", { exact: false }).count()).toBe(0);
      // Opened again, the account says when its key ends and nothing of the key itself.
      await row(tab, "Harbour scale").click();
      await dialog(tab, "Service account").getByText("Key until Jun 8, 2027").waitFor();
      expect(await tab.getByText("a1b2c3d4", { exact: false }).count()).toBe(0);
    });
  });

  test("a key that nobody copied is never lost without a question", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      const create = await start(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.waitFor();
      const ways: [string, () => Promise<void>][] = [
        ["Done", () => ready.getByRole("button", { name: "Done" }).click()],
        ["the close button", () => ready.getByRole("button", { name: "Close" }).click()],
        ["Escape", () => tab.keyboard.press("Escape")],
      ];
      for (const [, leave] of ways) {
        await leave();
        await question(tab).getByText("You have not copied the key yet").waitFor();
        await question(tab).getByRole("button", { name: "Back to the key" }).click();
        await question(tab).waitFor({ state: "detached" });
        expect(await ready.getByText("a1b2c3d4", { exact: false }).count()).toBe(1);
      }
      // A press outside does nothing at all.
      await tab.mouse.click(20, 880);
      await settled(tab);
      expect(await question(tab).count()).toBe(0);
      expect(await ready.count()).toBe(1);
      expect(await tab.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false);

      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Copied" }).waitFor();
      expect(await tab.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
      await tab.keyboard.press("Escape");
      await allClosed(tab);
    });
  });

  test("a clipboard that refuses says so, and a key that the person copies counts", async () => {
    await withPage(new Server(usual()), { clipboard: "refuses" }, async (tab) => {
      const create = await start(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Scale 2");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Scale 2 is ready");
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByText("The key could not be copied. It is selected now: copy it yourself.").waitFor();
      expect(await selected(tab)).toBe(tokenOf(1));
      await ready.getByRole("button", { name: "Done" }).click();
      await question(tab).getByRole("button", { name: "Back to the key" }).click();
      await tab.evaluate(() => document.getSelection()?.removeAllRanges());
      await ready.getByText("a1b2c3d4", { exact: false }).click();
      expect(await selected(tab)).toBe(tokenOf(1));
      await tab.evaluate(() => document.dispatchEvent(new Event("copy")));
      await ready.getByRole("button", { name: "Copied" }).waitFor();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
    });
  });

  /** So many accounts that a new one stands on a page of the list that was not read. */
  const fullPage = () => Array.from({ length: 50 }, (_, index) => account(index + 100, `Sensor ${index + 1}`));
  const newScale = async (tab: Page, locale: "en" | "de", create: string) => {
    await section(tab)
      .getByRole("button", { name: locale === "de" ? "Neues Dienstkonto" : "New service account" })
      .click();
    const opened = tab.getByRole("dialog");
    await opened.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    await opened.getByRole("button", { name: create, exact: true }).click();
    await opened.getByText(tokenOf(1)).waitFor();
    await settled(tab);
    return opened;
  };
  const changeScale = (server: Server, now: Partial<Account>) => {
    server.accounts = server.accounts.map((entry) => (entry.name === "Harbour scale" ? { ...entry, ...now } : entry));
  };

  describe.each([
    ["in the list", usual, 1],
    ["on a page of the list that was not read", fullPage, 0],
  ] as const)("a key in sight of an account %s", (_, accounts, rows) => {
    test.each([
      { ...desktop, locale: "en", words: ["Create", "Can start right away", "This key no longer works", "Done"] },
      { ...phone, locale: "de", words: ["Erstellen", "Kann sofort loslegen", "Dieser Schlüssel gilt nicht mehr", "Fertig"] },
    ] as const)("$name-$locale: that somebody deletes stays there with a notice", async (look) => {
      const { locale, words, ...view } = look;
      const [create, starts, over, done] = words;
      const server = new Server(accounts());
      await withPage(server, { view, locale }, async (tab) => {
        const opened = await newScale(tab, locale, create);
        expect(await opened.getByText(starts).count()).toBe(1);
        if (rows) await row(tab, "Harbour scale").waitFor();
        expect(await row(tab, "Harbour scale").count()).toBe(rows);
        changeScale(server, { key: null });
        await comeBackTo(tab);
        await opened.getByText(over).waitFor();
        expect(await opened.getByText(starts).count()).toBe(0);
        expect(await opened.getByText(tokenOf(1)).count()).toBe(1);
        if (rows) {
          await clean(tab);
          await picture(tab, `key-over-${view.name}-${locale}`);
        }
        await opened.getByRole("button", { name: done }).click();
        await allClosed(tab);
      });
    });
  });

  test("a new key of an account on a page that was not read says when it is replaced, or its account disabled or deleted", async () => {
    const server = new Server(fullPage());
    await withPage(server, {}, async (tab) => {
      const opened = await newScale(tab, "en", "Create");
      changeScale(server, { key: key(77, null) });
      await comeBackTo(tab);
      await opened.getByText("This key no longer works").waitFor();
      changeScale(server, { status: "disabled" });
      await comeBackTo(tab);
      await opened.getByText("An administrator has disabled this service account.", { exact: false }).waitFor();
      server.accounts = server.accounts.filter(({ name }) => name !== "Harbour scale");
      await comeBackTo(tab);
      await opened.getByText(DELETED.en.title).waitFor();
      expect(await opened.getByText("Can start right away").count()).toBe(0);
      expect(await opened.getByText(tokenOf(1)).count()).toBe(1);
    });
  });

  test.each([
    ["on a page of the list that cannot be read", fullPage, "100"],
    ["in a list that cannot be read", usual, "50"],
  ] as const)("%s, the dialog says that it may be out of date and can be tried again", async (_, accounts, size) => {
    const server = new Server(accounts());
    await withPage(server, {}, async (tab) => {
      const opened = await newScale(tab, "en", "Create");
      server.refuse = (_, __, search) => (search.get("per_page") === size ? { status: 502, html: true } : undefined);
      changeScale(server, { key: null });
      await comeBackTo(tab);
      await opened.getByText("This service account may be out of date").waitFor();
      expect(await opened.getByText(tokenOf(1)).count()).toBe(1);
      expect(await opened.getByText("Can start right away").count()).toBe(0);
      server.refuse = undefined;
      await opened.getByRole("button", { name: "Try again" }).press("Enter");
      await opened.getByText("This key no longer works").waitFor();
      expect(await opened.getByText("This service account may be out of date").count()).toBe(0);
      expect(await holdsFocus(opened)).toBe(true);
    });
  });

  test("without a key it says that the program cannot sign in yet", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await start(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Later");
      await create.getByRole("checkbox", { name: "Create an API key" }).uncheck();
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Later is ready");
      await ready.getByText("Without an API key the program cannot sign in.").waitFor();
      expect(server.changes()[0]?.body).toMatchObject({ key: null });
      await section(tab).getByText("Can view · No API key").waitFor();
      await row(tab, "Later").waitFor();
      // Somebody else gives it a key meanwhile.
      server.accounts = server.accounts.map((entry) => (entry.name === "Later" ? { ...entry, key: key(77, null) } : entry));
      await comeBackTo(tab);
      await ready.getByText("Can start right away").waitFor();
      expect(await ready.getByText("Without an API key the program cannot sign in.", { exact: false }).count()).toBe(0);
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
    });
  });

  test("a missing or too long name stays in the dialog; a refusal keeps what was typed", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await start(tab);
      const name = create.getByRole("textbox", { name: "Name" });
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await create.getByText("Enter a name.").waitFor();
      await name.fill("x".repeat(121));
      await create.getByText("Use at most 120 characters.").waitFor();
      expect(server.changes()).toEqual([]);
      await name.fill("Scale 3");
      server.refuse = (method) => (method === "POST" ? { status: 429 } : undefined);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await create.getByText("Too many requests. Wait a moment and try again.").waitFor();
      expect(await name.inputValue()).toBe("Scale 3");
      await tab.keyboard.press("Escape");
      await question(tab).getByText("Discard your changes?").waitFor();
      await question(tab).getByRole("button", { name: "Discard" }).click();
      await allClosed(tab);
    });
  });

  test.each(["connection", "gateway"] as const)(
    "an answer that gets lost (%s) says that the account may exist, and the list shows it",
    async (lost) => {
      const server = new Server(usual());
      await withPage(server, {}, async (tab) => {
        const create = await start(tab);
        await create.getByRole("textbox", { name: "Name" }).fill("Lost answer");
        server.loseAnswer = lost;
        await create.getByRole("button", { name: "Create", exact: true }).click();
        await create
          .getByRole("status")
          .getByText(
            "No answer arrived. The service account may exist already, so look at the list before you try again. If it is there, replace its key: nobody has seen this one.",
          )
          .waitFor();
        await row(tab, "Lost answer").waitFor();
        await clean(tab);
        await picture(tab, `lost-create-${lost}`);
        // Nothing goes out a second time on its own.
        expect(server.changes()).toHaveLength(1);
        await create.getByRole("checkbox", { name: "Create an API key" }).uncheck();
        await create.getByRole("button", { name: "Create", exact: true }).click();
        await create
          .getByText("The service account may exist already, so look at the list before you try again.", { exact: false })
          .waitFor();
        await create.getByText("replace its key", { exact: false }).waitFor({ state: "detached" });
      });
    },
  );

  describe("Back to another view of the same page", () => {
    const back = async (tab: Page) => {
      await tab.goBack();
      // A refused step returns to the entry of the section, an allowed one stays at the view before.
      await settled(tab);
    };
    const stays = (tab: Page) => tab.waitForURL(/view=accounts/);

    test("asks before it takes a key that nobody copied", async () => {
      await withPage(new Server(usual()), { views: true }, async (tab) => {
        const create = await start(tab);
        await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
        await create.getByRole("button", { name: "Create", exact: true }).click();
        const ready = dialog(tab, "Harbour scale is ready");
        await ready.waitFor();
        await back(tab);
        await question(tab).getByText("You have not copied the key yet").waitFor();
        await question(tab).getByRole("button", { name: "Back to the key" }).click();
        await question(tab).waitFor({ state: "detached" });
        await stays(tab);
        expect(await ready.getByText("a1b2c3d4", { exact: false }).count()).toBe(1);

        await back(tab);
        await question(tab).getByRole("button", { name: "Close without the key" }).click();
        await tab.waitForURL(/view=boxes/);
        await allClosed(tab);
      });
    });

    test("goes nowhere while the answer with the key is on its way", async () => {
      const server = new Server(usual());
      await withPage(server, { views: true }, async (tab) => {
        const create = await start(tab);
        await create.getByRole("textbox", { name: "Name" }).fill("Slow");
        let release = () => {};
        server.hold = new Promise((done) => {
          release = done;
        });
        await create.getByRole("button", { name: "Create", exact: true }).click();
        await back(tab);
        await stays(tab);
        expect(await question(tab).count()).toBe(0);
        release();
        await dialog(tab, "Slow is ready").getByText("a1b2c3d4", { exact: false }).waitFor();
      });
    });

    test("asks before it takes what somebody typed, and the picture has its own way back", async () => {
      await withPage(new Server(usual()), { views: true }, async (tab) => {
        const create = await start(tab);
        const name = create.getByRole("textbox", { name: "Name" });
        await name.fill("Harbour scale");
        const robots = tab.getByRole("dialog", { name: "Change profile picture" });
        await create.getByRole("button", { name: "Change robot" }).click();
        await robots.getByRole("button", { name: "Random" }).click();
        await robots.getByRole("button", { name: "Save", exact: true }).click();
        await robots.waitFor({ state: "detached" });
        // Escape leads from the picture back to the form.
        await create.getByRole("button", { name: "Change robot" }).click();
        await robots.getByRole("button", { name: "Random" }).waitFor();
        await tab.keyboard.press("Escape");
        await robots.waitFor({ state: "detached" });
        await stays(tab);
        expect(await question(tab).count()).toBe(0);
        expect(await name.inputValue()).toBe("Harbour scale");

        await back(tab);
        await question(tab).getByText("Discard your changes?").waitFor();
        await question(tab).getByRole("button", { name: "Back" }).click();
        await stays(tab);
        expect(await name.inputValue()).toBe("Harbour scale");
      });
    });
  });

  test("a slow server takes one press, and nothing closes the dialog meanwhile", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await start(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Slow");
      let release = () => {};
      server.hold = new Promise((done) => {
        release = done;
      });
      await create.getByRole("button", { name: "Create", exact: true }).dblclick();
      await tab.keyboard.press("Escape");
      await settled(tab);
      expect(await create.count()).toBe(1);
      release();
      await dialog(tab, "Slow is ready").waitFor();
      expect(server.changes()).toHaveLength(1);
    });
  });
});

// An app can change the access of an account outside the section, such as in the access dialog beside it.
describe("the access changed somewhere else on the page", () => {
  const changed = (tab: Page) => tab.evaluate(() => Reflect.get(window, "accessChanged")());

  test("the section reads its accounts again", async () => {
    const server = new Server([account(1, "Website form")]);
    await withPage(server, {}, async (tab) => {
      await row(tab, "Website form").waitFor();
      server.accounts = [account(1, "Website form", { level: "admin" })];
      await changed(tab);
      await section(tab).getByText("Can manage", { exact: false }).waitFor();
    });
  });

  test("a new key stays on the screen", async () => {
    for (const view of [desktop, phone]) {
      const server = new Server([account(1, "Website form")]);
      await withPage(server, { view }, async (tab) => {
        await section(tab).getByRole("button", { name: "New service account" }).click();
        const create = dialog(tab, "New service account");
        await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
        await create.getByRole("button", { name: "Create", exact: true }).click();
        const ready = dialog(tab, "Harbour scale is ready");
        await ready.getByText("a1b2c3d4", { exact: false }).waitFor();
        // The section has read the new account already, so the next read is the one that the page asks for.
        await tab.locator("section [data-k2-part='Row']").filter({ hasText: "Harbour scale" }).first().waitFor();
        await settled(tab);
        const again = tab.waitForResponse((response) => new URL(response.url()).pathname.startsWith(server.path));
        await changed(tab);
        await (await again).finished();
        await settled(tab);
        expect(await ready.getByText("a1b2c3d4", { exact: false }).count()).toBe(1);
      });
    }
  });
});

// The page keeps the chosen object in its address, as an app with a list beside the open object does.
describe("the page shows another object", () => {
  const typed = async (tab: Page) => {
    const create = dialog(tab, "New service account");
    await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    return create;
  };
  const objects = async (view: View, run: (tab: Page, one: Server, two: Server) => Promise<void>) => {
    const [one, two] = [new Server([account(1, "Of one")], "one"), new Server([account(2, "Of two"), account(3, "Printer")], "two")];
    await withPage(one, { view, second: two }, async (tab) => {
      await row(tab, "Of one").waitFor();
      await openAddress(tab, "?object=two");
      await row(tab, "Of two").waitFor();
      await run(tab, one, two);
      expect(one.changes()).toEqual([]);
    });
  };
  /** The page shows object one, and nothing stands over it. */
  const onlyOne = async (tab: Page) => {
    await tab.waitForURL(/object=one/);
    await row(tab, "Of one").waitFor();
    await allClosed(tab);
  };
  const add = (tab: Page) => section(tab).getByRole("button", { name: "New service account" }).click();
  const openTwo = async (tab: Page) => {
    await row(tab, "Of two").click();
    const opened = dialog(tab, "Service account");
    await opened.waitFor();
    return opened;
  };

  for (const view of [desktop, phone]) {
    describe(view.name, () => {
      test("Back closes an empty dialog, and the next one works for the object of the page", async () => {
        const [one, two] = [new Server([account(1, "Of one")], "one"), new Server([account(2, "Of two")], "two")];
        await withPage(one, { view, second: two }, async (tab) => {
          await row(tab, "Of one").waitFor();
          await openAddress(tab, "?object=two");
          await row(tab, "Of two").waitFor();
          await add(tab);
          await dialog(tab, "New service account").waitFor();
          await tab.goBack();
          await onlyOne(tab);
          await add(tab);
          await (await typed(tab)).getByRole("button", { name: "Create", exact: true }).click();
          await dialog(tab, "Harbour scale is ready").waitFor();
          expect(one.changes().map(({ path }) => path)).toEqual([`${one.path}/one`]);
          expect(two.changes()).toEqual([]);
        });
      });

      test("Back asks before a key is lost, and then the dialog is gone", async () => {
        await objects(view, async (tab, _, two) => {
          await add(tab);
          await (await typed(tab)).getByRole("button", { name: "Create", exact: true }).click();
          const ready = dialog(tab, "Harbour scale is ready");
          await ready.waitFor();
          await tab.goBack();
          await question(tab).getByRole("button", { name: "Back to the key" }).click();
          await question(tab).waitFor({ state: "detached" });
          await tab.waitForURL(/object=two/);
          expect(await ready.getByText("a1b2c3d4", { exact: false }).count()).toBe(1);
          await tab.goBack();
          await question(tab).getByRole("button", { name: "Close without the key" }).click();
          await onlyOne(tab);
          expect(two.changes().map(({ path }) => path)).toEqual([`${two.path}/two`]);
        });
      });

      test("Back asks before typed input is lost", async () => {
        await objects(view, async (tab) => {
          await add(tab);
          await typed(tab);
          await tab.goBack();
          await question(tab).getByText("Discard your changes?").waitFor();
          await question(tab).getByRole("button", { name: "Discard" }).click();
          await onlyOne(tab);
        });
      });

      test("Back closes an opened account, the step to a new key, and the questions before deleting", async () => {
        await objects(view, async (tab, _, two) => {
          const steps: ((opened: Locator) => Promise<void>)[] = [
            async () => {},
            async (opened) => {
              await opened.getByRole("button", { name: "Replace" }).click();
              await dialog(tab, "Replace the API key?").waitFor();
            },
            async (opened) => {
              await opened.getByRole("button", { name: "Delete", exact: true }).first().click();
              await question(tab).waitFor();
            },
            async (opened) => {
              const name = view === phone ? "Delete" : "Delete service account";
              await opened.getByRole("button", { name, exact: true }).last().click();
              await question(tab).waitFor();
            },
          ];
          for (const step of steps) {
            await step(await openTwo(tab));
            await tab.goBack();
            await onlyOne(tab);
            await openAddress(tab, "?object=two");
            await row(tab, "Of two").waitFor();
          }
          expect(two.changes()).toEqual([]);
        });
      });

      test("Back closes the account from the choice of its picture too", async () => {
        await objects(view, async (tab) => {
          const opened = await openTwo(tab);
          await opened.getByRole("button", { name: "Change robot" }).click();
          const random = tab.getByRole("button", { name: "Random" });
          await random.waitFor();
          await tab.goBack();
          await onlyOne(tab);
        });
      });

      test("an answer on its way holds the page, and its key shows at its own object", async () => {
        await objects(view, async (tab, _, two) => {
          await add(tab);
          const create = await typed(tab);
          let release = () => {};
          two.hold = new Promise((done) => {
            release = done;
          });
          await create.getByRole("button", { name: "Create", exact: true }).click();
          await tab.goBack();
          await settled(tab);
          await tab.waitForURL(/object=two/);
          release();
          await dialog(tab, "Harbour scale is ready").getByText("a1b2c3d4", { exact: false }).waitFor();
          expect(two.changes().map(({ path }) => path)).toEqual([`${two.path}/two`]);
        });
      });
    });
  }

  test("the same object at another address: Back closes the dialog that the person gave up", async () => {
    await objects(desktop, async (tab) => {
      await openAddress(tab, "?object=two&part=accounts");
      await add(tab);
      await (await typed(tab)).getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.waitFor();
      await tab.goBack();
      await question(tab).getByRole("button", { name: "Close without the key" }).click();
      await allClosed(tab);
      await tab.waitForURL(/object=two$/);
      await row(tab, "Harbour scale").waitFor();
    });
  });

  test("a page without page swaps asks nothing before Back, so a key that nobody copied stays", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      await row(tab, "Website form").waitFor();
      await openAddress(tab, "?part=accounts");
      await add(tab);
      await (await typed(tab)).getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.waitFor();
      await tab.goBack();
      await settled(tab);
      expect(await ready.getByText("a1b2c3d4", { exact: false }).count()).toBe(1);
    });
  });

  // An app can change the object without a step in the history. Nothing can ask then, so only the safe part is left.
  test("without a step in the history the dialog goes too, and a late answer shows nothing at the other object", async () => {
    await objects(desktop, async (tab, _, two) => {
      await add(tab);
      const create = await typed(tab);
      let release = () => {};
      two.hold = new Promise((done) => {
        release = done;
      });
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await showObject(tab, "one");
      await allClosed(tab);
      await row(tab, "Of one").click();
      const other = dialog(tab, "Service account");
      await other.waitFor();
      await settled(tab);
      const focused = () => tab.evaluate(() => document.activeElement?.outerHTML);
      const before = await focused();
      const answered = tab.waitForResponse((response) => response.request().method() === "POST");
      release();
      await (await answered).finished();
      await settled(tab);
      expect(await focused()).toBe(before);
      expect(await other.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Of one");
      expect(await tab.getByText("a1b2c3d4", { exact: false }).count()).toBe(0);
      expect(two.changes().map(({ path }) => path)).toEqual([`${two.path}/two`]);
    });
  });

  test("without a step in the history a question and the choice of a picture go too", async () => {
    await objects(desktop, async (tab) => {
      const opened = await openTwo(tab);
      await opened.getByRole("button", { name: "Delete service account" }).click();
      await question(tab).waitFor();
      await showObject(tab, "one");
      await question(tab).waitFor({ state: "detached" });
      await allClosed(tab);
      await showObject(tab, "two");
      await openTwo(tab);
      await opened.getByRole("button", { name: "Change robot" }).click();
      await tab.getByRole("button", { name: "Random" }).waitFor();
      await showObject(tab, "one");
      await tab.getByRole("button", { name: "Random" }).waitFor({ state: "detached" });
    });
  });

  test("the choice of a picture does not open when the page shows another object while it loads", async () => {
    await objects(desktop, async (tab) => {
      const opened = await openTwo(tab);
      await opened.getByRole("button", { name: "Change robot" }).evaluate((button: HTMLElement) => {
        button.click();
        Reflect.get(window, "showObject")("one");
      });
      await row(tab, "Of one").waitFor();
      await settled(tab);
      expect(await tab.getByRole("button", { name: "Random" }).count()).toBe(0);
    });
  });
});

describe("a level that the type does not offer", () => {
  test.each([
    ["one level, No access", ["write"], null, "No access"],
    ["one level, Can manage", ["write"], "admin", "Can manage"],
    ["two levels, No access", ["read", "write"], null, "No access"],
    ["two levels, Can manage", ["read", "write"], "admin", "Can manage"],
  ] as const)("%s: the dialog says so and offers what the type has", async (_, levels, level, words) => {
    for (const view of [desktop, phone]) {
      const server = new Server([account(1, "Website form", { level })]);
      server.levels = [...levels];
      await withPage(server, { view }, async (tab) => {
        await row(tab, "Website form").click();
        const opened = dialog(tab, "Service account");
        const now = opened.locator(".k2-row").filter({ hasText: "Current access. Choose one that is offered here." });
        expect(await now.innerText()).toContain(words);
        expect(await opened.getByRole("radio").count()).toBe(levels.length);
        expect(await opened.getByRole("radio", { checked: true }).count()).toBe(0);
        const save = opened.getByRole("button", { name: "Save" });
        expect(await save.isDisabled()).toBe(true);
        await clean(tab);
        await picture(tab, `level-${levels.length}-${level ?? "none"}-${view.name}`);
        await opened.getByRole("radio", { name: /Edit/ }).check();
        await save.click();
        await allClosed(tab);
        expect(server.changes().map(({ body }) => body)).toEqual([{ level: "write" }]);
        await section(tab).getByText("Can edit", { exact: false }).waitFor();
      });
    }
  });

  test("an account with the only level of its type has nothing to choose", async () => {
    const server = new Server([account(1, "Website form")]);
    server.levels = ["write"];
    await withPage(server, {}, async (tab) => {
      await row(tab, "Website form").click();
      const opened = dialog(tab, "Service account");
      await opened.getByText("Can edit").waitFor();
      expect(await opened.getByRole("radio").count()).toBe(0);
      expect(await opened.getByText("Current access", { exact: false }).count()).toBe(0);
    });
  });
});

describe("an account", () => {
  const openAccount = async (tab: Page, name: string) => {
    await row(tab, name).first().click();
    const opened = dialog(tab, "Service account");
    await opened.waitFor();
    return opened;
  };

  test("the application can say what a level covers, in the list, for each choice and at an account of Code", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      expect(await line(tab, "Scale")).toContain("Can view · Key until");
      await tab.evaluate(
        ([scale, code]) =>
          Reflect.get(
            window,
            "setLimits",
          )({
            [scale]: { read: "Only two boxes", admin: "All boxes from now on" },
            [code]: { write: "All boxes" },
            new: { admin: "Every box" },
          }),
        [uuid(2), uuid(6)] as const,
      );
      await section(tab).getByText("Can view · Only two boxes · Key until", { exact: false }).waitFor();
      expect(await line(tab, "Weekly order")).toContain("Can edit · All boxes · Code");
      // Nothing is said about this one, so its line has no gap.
      expect(await line(tab, "Website form")).toContain("Can edit · Key until");

      const opened = await openAccount(tab, "Scale");
      await opened.getByText("Only two boxes").waitFor();
      await opened.getByRole("radio", { name: /Manage/ }).check();
      await opened.getByText("All boxes from now on").waitFor();
      expect(await visibleCount(opened.getByText("Only two boxes"))).toBe(0);
      await clean(tab);
      await opened.getByRole("radio", { name: /View/ }).check();
      await opened.getByText("Only two boxes").waitFor();
      await opened.getByRole("button", { name: "Close" }).first().click();
      await allClosed(tab);

      const code = await openAccount(tab, "Weekly order");
      await code.getByText("All boxes").waitFor();
      await code.getByRole("button", { name: "Close" }).first().click();
      await allClosed(tab);
      await section(tab).getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByRole("radio", { name: /Manage/ }).check();
      await create.getByText("Every box").waitFor();
    });
  });

  test("the page hears of every change of an account, also of one whose answer got lost, and of nothing else", async () => {
    const server = new Server(usual());
    const changes = (tab: Page) => tab.evaluate(() => Reflect.get(window, "changes")() as number);
    await withPage(server, {}, async (tab) => {
      await section(tab).getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      expect(await changes(tab)).toBe(0);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      expect(await changes(tab)).toBe(1);

      const saved = await openAccount(tab, "Website form");
      await saved.getByRole("radio", { name: /View/ }).check();
      await saved.getByRole("button", { name: "Save" }).click();
      await allClosed(tab);
      expect(await changes(tab)).toBe(2);

      // A key changes neither who has access nor what they may do.
      const keyed = await openAccount(tab, "Website form");
      await keyed.getByRole("button", { name: "Delete", exact: true }).click();
      await question(tab).getByRole("button", { name: "Delete key" }).click();
      await keyed.getByText("The program cannot sign in").waitFor();
      expect(await changes(tab)).toBe(2);
      await keyed.getByRole("button", { name: "Delete service account" }).click();
      await question(tab).getByRole("button", { name: "Delete service account" }).click();
      await allClosed(tab);
      expect(await changes(tab)).toBe(3);

      server.loseAnswer = "gateway";
      const lost = await openAccount(tab, "Label printer");
      await lost.getByRole("radio", { name: /View/ }).check();
      await lost.getByRole("button", { name: "Save" }).click();
      await lost.getByText("Your change may have been made already.", { exact: false }).waitFor();
      expect(await changes(tab)).toBe(4);
    });
  });

  test("a page that fails to follow changes nothing here: the new key shows, and so does the list", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      const errors = pageErrors(tab);
      const reads = () => tab.evaluate(() => Reflect.get(window, "reads")() as number);
      await row(tab, "Website form").first().waitFor();
      const before = await reads();
      expect(before).toBeGreaterThan(0);
      await tab.evaluate(() => Reflect.get(window, "setPageFailure")("The page could not follow"));
      await section(tab).getByRole("button", { name: "New service account" }).click();
      const create = dialog(tab, "New service account");
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      await row(tab, "Harbour scale").first().waitFor();
      expect(await reads()).toBeGreaterThan(before);
      // The failure stays an error of the page. Each browser puts words of its own in front of it.
      expect(errors.splice(0)).toEqual([expect.stringContaining("The page could not follow")]);
    });
  });

  test("changes its name and level only when somebody changed them", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      const save = opened.getByRole("button", { name: "Save" });
      expect(await save.isDisabled()).toBe(true);
      await opened.getByRole("radio", { name: /View/ }).check();
      await save.click();
      await allClosed(tab);
      expect(server.changes()).toEqual([{ method: "PATCH", path: `${server.path}/harbour%201/${uuid(1)}`, body: { level: "read" } }]);
    });
  });

  test("replaces its key after saying what stops, shows the new one once, and comes back", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      const ask = dialog(tab, "Replace the API key?");
      await ask.getByText("The old key stops working at once.").waitFor();
      expect(server.changes()).toEqual([]);
      expect(await ask.evaluate((frame) => frame.contains(document.activeElement))).toBe(true);
      await ask.getByRole("button", { name: "Replace key" }).click();
      const shown = dialog(tab, "New API key");
      await shown.getByText("The old key no longer works.").waitFor();
      // Without another choice the new key ends when the old one would have.
      expect(server.changes().map(({ body }) => body)).toEqual([{}]);
      expect(await shown.evaluate((frame) => frame.contains(document.activeElement))).toBe(true);
      await shown.getByRole("button", { name: "Copy" }).click();
      await shown.getByRole("button", { name: "Done" }).click();
      await opened.getByText("Never used").waitFor();
      expect(await tab.getByText("a1b2c3d4", { exact: false }).count()).toBe(0);
    });
  });

  test("says when the new key was used, right after it was shown and when somebody comes back to the page", async () => {
    const server = new Server(usual());
    /** The program signs in with the key that the account has now. */
    const used = (lastUsedAt: string) => {
      server.accounts = server.accounts.map((entry) =>
        entry.name === "Website form" && entry.key ? { ...entry, key: { ...entry.key, lastUsedAt } } : entry,
      );
    };
    await withPage(server, {}, async (tab) => {
      await row(tab, "Website form").click();
      const opened = dialog(tab, "Service account");
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace key" }).click();
      const fresh = dialog(tab, "New API key");
      await fresh.getByRole("button", { name: "Copy" }).click();
      used("2027-03-10T09:58:00Z");
      await fresh.getByRole("button", { name: "Done" }).click();
      await opened.getByText("Last used today at 10:58").waitFor();
      await settled(tab);
      const asked = server.requests.length;
      used("2027-03-10T09:59:00Z");
      await settled(tab);
      // No request while nobody does anything.
      expect(server.requests).toHaveLength(asked);
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await opened.getByText("Last used today at 10:59").waitFor();
    });
  });

  test.each([
    ["can", false],
    ["cannot", true],
  ])("shows a use of the new key as soon as a slow list has answered, when the list %s be read after that", async (_, fails) => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const arrives = Promise.withResolvers<void>();
      server.hold = arrives.promise;
      const asked = tab.waitForRequest((request) => new URL(request.url()).pathname === `${server.path}/harbour%201`);
      const opened = await openAccount(tab, "Website form");
      await asked;
      // Only the read that came with the dialog waits.
      server.hold = undefined;
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace key" }).click();
      const fresh = dialog(tab, "New API key");
      await fresh.getByRole("button", { name: "Copy" }).click();
      server.accounts = server.accounts.map((entry) =>
        entry.id === uuid(1) && entry.key ? { ...entry, key: { ...entry.key, lastUsedAt: "2027-03-10T09:59:00.000Z" } } : entry,
      );
      await fresh.getByRole("button", { name: "Done" }).click();
      await opened.getByText("Never used").waitFor();
      let reads = 0;
      server.refuse = (method, path) =>
        fails && method === "GET" && path === `${server.path}/harbour%201` && reads++ > 0 ? { status: 502, html: true } : undefined;
      arrives.resolve();
      if (fails) await tab.getByText("The list may be out of date").waitFor();
      await opened.getByText("Last used today at 10:59").waitFor();
      expect(await line(tab, "Website form")).toContain("last used today at 10:59");
    });
  });

  test("that is disabled while a new key fails keeps the message, says why, and takes no other press", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Label printer");
      await opened.getByRole("button", { name: "Create", exact: true }).click();
      const create = dialog(tab, "Create an API key");
      server.refuse = (method) => {
        if (method !== "POST") return undefined;
        server.accounts = server.accounts.map((entry) => (entry.id === uuid(5) ? { ...entry, status: "disabled" } : entry));
        return { status: 503, html: true };
      };
      await create.getByRole("button", { name: "Create an API key" }).press("Enter");
      await create.getByText(DISABLED).waitFor();
      await create.getByRole("status").getByText("No answer arrived.", { exact: false }).waitFor();
      expect(await create.getByRole("button", { name: "Create an API key" }).isEnabled()).toBe(false);
      expect(await holdsFocus(create)).toBe(true);
    });
  });

  test("an answer that gets lost says that the old key may have stopped, and one more replacement gives a key", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      const ask = dialog(tab, "Replace the API key?");
      server.loseAnswer = "connection";
      await ask.getByRole("button", { name: "Replace key" }).click();
      await ask
        .getByRole("status")
        .getByText(
          "No answer arrived. The old key may have stopped working already. Replace the key once more to get one that you can copy.",
        )
        .waitFor();
      await clean(tab);
      await picture(tab, "lost-replace");
      expect(server.changes()).toHaveLength(1);
      // The dialog has read the account again and replaces the key that nobody saw.
      const unseen = server.accounts[0]?.key?.id;
      server.loseAnswer = undefined;
      await section(tab).getByText("Can edit · Key until Jun 30, 2027 · never used").waitFor();
      await ask.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").waitFor();
      expect(server.changes().at(-1)?.path).toEndWith(`/key/${unseen}/replace`);
    });
  });

  test("an answer that gets lost with a first key or with a change says what may be there now", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Label printer");
      server.loseAnswer = "gateway";
      await opened.getByRole("radio", { name: /View/ }).check();
      await opened.getByRole("button", { name: "Save" }).click();
      await opened.getByText("No answer arrived. Your change may have been made already. Check it before you try again.").waitFor();
      await opened.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Create an API key").getByRole("button", { name: "Create an API key" }).click();
      await tab
        .getByText("No answer arrived. There may be a new key already that nobody has seen. Replace it to get one that you can copy.")
        .waitFor();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace key" }).waitFor();
    });
  });

  test("a key that has ended gets 90 days, never its old end", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Night backup");
      await opened.getByRole("button", { name: "Replace" }).click();
      const ask = dialog(tab, "Replace the API key?");
      expect(await ask.getByText(/As before/).count()).toBe(0);
      await ask.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").waitFor();
      expect(server.changes().map(({ body }) => body)).toEqual([{ expiresAt: "2027-06-08T10:00:00.000Z" }]);
    });
  });

  describe("a device with the wrong time", () => {
    const wrong = [
      ["behind", new Date("2027-01-15T10:00:00Z")],
      ["ahead", new Date("2027-09-01T10:00:00Z")],
    ] as const;
    for (const view of [desktop, phone])
      test.each(wrong)(`${view.name}: with a clock that is %s the server says whether a key works`, async (which, clock) => {
        const server = new Server(usual());
        await withPage(server, { view, clock }, async (tab) => {
          await row(tab, "Website form").waitFor();
          expect(await line(tab, "Night backup")).toContain("Key ended on Feb 1, 2027");
          // The mark too, not only the words before the date.
          expect(await line(tab, "Night backup")).toMatch(/Key ended(?! on)/);
          expect(await line(tab, "Website form")).toContain("Key until Jun 30, 2027");
          for (const name of ["Website form", "Scale"]) expect(await line(tab, name)).not.toContain("Key ended");

          const works = await openAccount(tab, "Website form");
          await works.getByText("Key until Jun 30, 2027").waitFor();
          await works.getByRole("button", { name: "Replace" }).click();
          const keeps = dialog(tab, "Replace the API key?");
          await keeps.getByRole("combobox", { name: "Valid for" }).getByText("As before, until Jun 30, 2027").waitFor();
          await keeps.getByRole("button", { name: "Replace key" }).click();
          const made = dialog(tab, "New API key");
          await made.getByRole("button", { name: "Copy" }).click();
          await made.getByRole("button", { name: "Done" }).click();
          await works.getByRole("button", { name: "Cancel" }).click();
          await allClosed(tab);
          expect(server.changes().map(({ body }) => body)).toEqual([{}]);

          const over = await openAccount(tab, "Night backup");
          await over.getByText("Key ended on Feb 1, 2027").waitFor();
          await over.getByRole("button", { name: "Replace" }).click();
          const fresh = dialog(tab, "Replace the API key?").getByRole("combobox", { name: "Valid for" });
          await fresh.getByText("90 days").waitFor();
          await clean(tab);
          await picture(tab, `clock-${which}-${view.name}`);
          await fresh.click();
          await tab.getByRole("option", { name: "90 days" }).waitFor();
          expect(await visibleCount(tab.getByRole("option", { name: /As before/ }))).toBe(0);
        });
      });

    test("an end that is over for the server is refused in words that name the date of the device", async () => {
      const server = new Server(usual());
      await withPage(server, { clock: new Date("2027-01-15T10:00:00Z") }, async (tab) => {
        const opened = await openAccount(tab, "Label printer");
        await opened.getByRole("button", { name: "Create", exact: true }).click();
        const step = dialog(tab, "Create an API key");
        await step.getByRole("combobox", { name: "Valid for" }).click();
        await tab.getByRole("option", { name: "30 days" }).click();
        await step.getByRole("button", { name: "Create an API key" }).click();
        await step
          .getByText("The key would have ended already. Choose another end. If that does not help, check the date and time of your device.")
          .waitFor();
        await clean(tab);
      });
    });
  });

  describe("somebody else changes the key while the step to a new one is open", () => {
    const [end, otherEnd] = ["2027-06-30T10:00:00Z", "2027-12-24T10:00:00Z"];
    const ended = "2027-02-01T10:00:00Z";
    const [days90, year1] = [{ expiresAt: "2027-06-08T10:00:00.000Z" }, { expiresAt: "2028-03-09T10:00:00.000Z" }];
    const field = (tab: Page) => tab.getByRole("dialog").last().getByRole("combobox", { name: "Valid for" });
    // The key when the step opens and what the person chooses, the key that is there then, what the field says, what is sent.
    const cases: [string, Account["key"], string | null, Account["key"], string, object][] = [
      ["a key with an end is deleted", key(8, end), null, null, "90 days", days90],
      ["a key with an end becomes one without", key(8, end), null, key(9, null), "90 days", days90],
      ["a key with an end becomes one with another", key(8, end), null, key(9, otherEnd), "As before, until Dec 24, 2027", {}],
      ["a key ends", key(8, end), null, key(8, ended), "90 days", days90],
      ["a key without an end is deleted", key(8, null), null, null, "90 days", days90],
      ["a key without an end becomes one with an end", key(8, null), null, key(9, end), "As before, until Jun 30, 2027", {}],
      ["a key without an end becomes another one", key(8, null), null, key(9, null), "No end", { expiresAt: null }],
      ["an account without a key gets one without an end", null, null, key(9, null), "90 days", days90],
      ["the person chose an end, and the key is deleted", key(8, end), "1 year", null, "1 year", year1],
      ["the person chose no end, and the key becomes another one", key(8, end), "No end", key(9, otherEnd), "No end", { expiresAt: null }],
    ];
    for (const view of [desktop, phone])
      test.each(cases)(`${view.name}: %s`, async (_, before, choice, now, shows, sent) => {
        const server = new Server([account(1, "Harbour gate", { key: before })]);
        await withPage(server, { view }, async (tab) => {
          const opened = await openAccount(tab, "Harbour gate");
          await opened.getByRole("button", { name: before ? "Replace" : "Create", exact: true }).click();
          if (choice) {
            await field(tab).click();
            await tab.getByRole("option", { name: choice }).click();
          }
          const step = dialog(tab, before ? "Replace the API key?" : "Create an API key");
          server.accounts = [account(1, "Harbour gate", { key: now })];
          await step.getByRole("button", { name: before ? "Replace key" : "Create an API key" }).click();
          await tab
            .getByRole("dialog")
            .last()
            .getByRole("status")
            .getByText(/Somebody changed this|would have ended already/)
            .waitFor();

          const again = dialog(tab, now ? "Replace the API key?" : "Create an API key");
          await again.waitFor();
          // The refusal shows before the account has loaded again, and the title can be the same before and after.
          await field(tab).filter({ hasText: shows }).waitFor();
          expect((await field(tab).innerText()).trim()).toBe(shows);
          await again.getByRole("button", { name: now ? "Replace key" : "Create an API key" }).click();
          await dialog(tab, "New API key").waitFor();
          const path = `${server.path}/harbour%201/${uuid(1)}/key${now ? `/${now.id}/replace` : ""}`;
          expect(server.changes().slice(1)).toEqual([{ method: "POST", path, body: sent }]);
        });
      });

    test.each([desktop, phone])("$name: an account that somebody deleted says so, and nothing can be changed any more", async (view) => {
      const server = new Server([account(1, "Harbour gate")]);
      await withPage(server, { view }, async (tab) => {
        const opened = await openAccount(tab, "Harbour gate");
        await opened.getByRole("button", { name: "Replace" }).click();
        server.accounts = [];
        const step = dialog(tab, "Replace the API key?");
        await step.getByRole("button", { name: "Replace key" }).click();
        await opened.getByText(DELETED.en.title).waitFor();
        await onlyCloses(opened, "Close");
        expect(await opened.getByText("This no longer exists, or you no longer have access.").count()).toBe(0);
        await clean(tab);
        await tab.keyboard.press("Escape");
        await allClosed(tab);
        await section(tab).getByRole("button", { name: "New service account" }).waitFor();
      });
    });
  });

  test.each([
    { ...desktop, locale: "en" },
    { ...phone, locale: "de" },
  ] as const)(
    "$name-$locale: that somebody deleted elsewhere, or whose object the person lost, says so when they come back to the page",
    async ({ locale, ...view }) => {
      const server = new Server(usual());
      const gone = DELETED[locale];
      await withPage(server, { view, locale }, async (tab) => {
        await row(tab, "Website form").click();
        const opened = tab.getByRole("dialog");
        await opened.getByRole("textbox", { name: gone.name }).fill("Order form");
        await settled(tab);
        server.accounts = server.accounts.filter(({ id }) => id !== uuid(1));
        await comeBackTo(tab);
        await opened.getByText(gone.title).waitFor();
        await onlyCloses(opened, gone.close);
        await clean(tab);
        await picture(tab, `deleted-elsewhere-${view.name}-${locale}`);
        await opened.getByRole("button", { name: gone.close }).last().click();
        await allClosed(tab);
        expect(server.changes()).toEqual([]);
      });
    },
  );

  test("that moved to a page of the list that was not read is still there", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await settled(tab);
      server.accounts = [...Array.from({ length: 60 }, (_, index) => account(index + 100, `Sensor ${index + 1}`)), ...server.accounts];
      await comeBackTo(tab);
      await row(tab, "Sensor 1").first().waitFor();
      await settled(tab);
      expect(await opened.getByText(DELETED.en.title).count()).toBe(0);
      expect(await opened.getByRole("button", { name: "Replace" }).isEnabled()).toBe(true);
      // The dialog goes on following it there, with everything that somebody else changes.
      const level = () => opened.getByRole("radio", { name: /View/ }).isChecked();
      expect(await level()).toBe(false);
      server.accounts = server.accounts.map((entry) => (entry.id === uuid(1) ? { ...entry, name: "Order form", level: "read" } : entry));
      await comeBackTo(tab);
      await nameIs(opened, "Order form");
      expect(await level()).toBe(true);
    });
  });

  describe("a name typed before the key was replaced", () => {
    /** The new key is copied, so only the name can be lost. */
    const typedAndReplaced = async (tab: Page) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("textbox", { name: "Name" }).fill("Order form of the harbour");
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace key" }).click();
      const shown = dialog(tab, "New API key");
      await shown.getByRole("button", { name: "Copy" }).click();
      await shown.getByRole("button", { name: "Copied" }).waitFor();
      return shown;
    };
    for (const view of [desktop, phone])
      test(`${view.name}: every way out asks the same before it is lost`, async () => {
        await withPage(new Server(usual()), { view, views: true }, async (tab) => {
          const shown = await typedAndReplaced(tab);
          const ways: (() => Promise<unknown>)[] = [
            () => tab.goBack(),
            () => tab.keyboard.press("Escape"),
            () => shown.getByRole("button", { name: "Close" }).click(),
          ];
          for (const leave of ways) {
            await leave();
            await question(tab).getByText("Discard your changes?").waitFor();
            await question(tab).getByRole("button", { name: "Back" }).click();
            await question(tab).waitFor({ state: "detached" });
            await tab.waitForURL(/view=accounts/);
            expect(await shown.count()).toBe(1);
          }
          // A reload and closing the tab: the browser asks.
          expect(await tab.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false);

          await shown.getByRole("button", { name: "Done" }).click();
          const opened = dialog(tab, "Service account");
          await opened.waitFor();
          expect(await opened.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Order form of the harbour");
          await tab.goBack();
          await question(tab).getByRole("button", { name: "Discard" }).click();
          await tab.waitForURL(/view=boxes/);
          await allClosed(tab);
        });
      });
  });

  test("keeps what its last change answered while the list cannot be read, also when somebody comes back to the page", async () => {
    const server = new Server(usual());
    const list = `${server.path}/harbour%201`;
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await settled(tab);
      server.refuse = (method, path) => (method === "GET" && path === list ? { status: 502, html: true } : undefined);
      const comeBack = async () => {
        await settled(tab);
        const answered = tab.waitForResponse((answer) => new URL(answer.url()).pathname === list);
        await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
        expect((await answered).status()).toBe(502);
        await settled(tab);
      };
      const says = async (...facts: string[]) => {
        for (const fact of facts) await opened.getByText(fact).waitFor();
        await comeBack();
        for (const fact of facts) expect(await opened.getByText(fact).count(), fact).toBe(1);
      };
      const deleteKey = async () => {
        await opened.getByRole("button", { name: "Delete", exact: true }).click();
        await question(tab).getByRole("button", { name: "Delete key" }).click();
        await question(tab).waitFor({ state: "detached" });
      };
      const done = async () => {
        const fresh = dialog(tab, "New API key");
        await fresh.getByRole("button", { name: "Copy" }).click();
        await fresh.getByRole("button", { name: "Done" }).click();
      };

      // The answer of the change also brings the name that somebody else gave the account.
      server.accounts = server.accounts.map((entry) => (entry.id === uuid(1) ? { ...entry, name: "Order form" } : entry));
      await deleteKey();
      await says("No API key");
      expect(await opened.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Order form");
      expect(await opened.getByRole("button", { name: "Replace" }).count()).toBe(0);

      await opened.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Create an API key").getByRole("button", { name: "Create an API key" }).click();
      await done();
      await says("Key until Jun 8, 2027", "Never used");

      await opened.getByRole("button", { name: "Replace" }).click();
      const replace = dialog(tab, "Replace the API key?");
      await replace.getByRole("combobox", { name: "Valid for" }).click();
      await tab.getByRole("option", { name: "1 year" }).click();
      await replace.getByRole("button", { name: "Replace key" }).click();
      await done();
      await says("Key until Mar 9, 2028", "Never used");

      await opened.getByRole("button", { name: "Change robot" }).click();
      const robots = tab.getByRole("dialog").last();
      await robots.getByRole("button", { name: "Random" }).click();
      await robots.getByRole("button", { name: "Save", exact: true }).click();
      const robot = opened.locator('img[src*="rev=new"]');
      await robot.waitFor();
      await comeBack();
      expect(await robot.count()).toBe(1);

      // And that an administrator disabled it.
      server.accounts = server.accounts.map((entry) => (entry.id === uuid(1) ? { ...entry, status: "disabled" } : entry));
      await deleteKey();
      await says("No API key", DISABLED);
      expect(await opened.getByRole("button", { name: "Create", exact: true }).count()).toBe(0);

      // The page behind it says that its rows are from before, until the list answers again.
      await tab.getByText("The list may be out of date").waitFor();
      server.refuse = undefined;
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await tab.getByText("The list may be out of date").waitFor({ state: "detached" });
      await opened.getByText("No API key").waitFor();
    });
  });

  test("deletes its key and itself only after a question", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Delete", exact: true }).click();
      await question(tab).getByText("“Website form” can then no longer sign in.", { exact: false }).waitFor();
      await question(tab).getByRole("button", { name: "Cancel" }).click();
      expect(server.changes()).toEqual([]);
      await opened.getByRole("button", { name: "Delete", exact: true }).click();
      await question(tab).getByRole("button", { name: "Delete key" }).click();
      await opened.getByText("The program cannot sign in").waitFor();
      await opened.getByRole("button", { name: "Create", exact: true }).waitFor();

      await opened.getByRole("button", { name: "Delete service account" }).click();
      await question(tab).getByText("The program loses all access at once.", { exact: false }).waitFor();
      await question(tab).getByRole("button", { name: "Delete service account" }).click();
      await allClosed(tab);
      await row(tab, "Website form").waitFor({ state: "detached" });
      expect(server.changes().map(({ method }) => method)).toEqual(["DELETE", "DELETE"]);
    });
  });

  test("can be deleted on the phone too", async () => {
    const server = new Server(usual());
    await withPage(server, { view: phone }, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("group", { name: "Delete service account" }).getByRole("button", { name: "Delete" }).click();
      await question(tab).getByRole("button", { name: "Delete service account" }).click();
      await allClosed(tab);
      expect(server.changes().map(({ method }) => method)).toEqual(["DELETE"]);
    });
  });

  test("somebody else's change is not overwritten: the dialog says so and shows what is true now", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      server.accounts = server.accounts.map((entry) => (entry.id === uuid(1) ? { ...entry, key: key(50, "2027-12-24T10:00:00Z") } : entry));
      server.refuse = (method) => (method === "POST" ? { status: 409 } : undefined);
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace key" }).click();
      await tab.getByText("Somebody changed this at the same time.", { exact: false }).waitFor();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Back" }).click();
      await opened.getByText("Key until Dec 24, 2027").waitFor();
    });
  });

  test("a refusal brings the level that somebody else set, and saving the name leaves it alone", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("textbox", { name: "Name" }).fill("Order form");
      server.accounts = server.accounts.map((entry) => (entry.id === uuid(1) ? { ...entry, level: "read" } : entry));
      server.refuse = (method) => (method === "PATCH" ? { status: 409 } : undefined);
      await opened.getByRole("button", { name: "Save" }).click();
      await opened.getByText("Somebody changed this at the same time.", { exact: false }).waitFor();
      await opened.getByRole("radio", { name: /View/, checked: true }).waitFor();
      expect(await opened.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Order form");
      server.refuse = undefined;
      await opened.getByRole("button", { name: "Save" }).click();
      await allClosed(tab);
      expect(server.changes().at(-1)?.body).toEqual({ name: "Order form" });
    });
  });

  test("a refusal brings the name that somebody else gave, and saving the level leaves it alone", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("radio", { name: /View/ }).check();
      server.accounts = server.accounts.map((entry) =>
        entry.id === uuid(1) ? { ...entry, name: "Order form", status: "disabled", key: null } : entry,
      );
      server.refuse = (method) => (method === "PATCH" ? { status: 409 } : undefined);
      await opened.getByRole("button", { name: "Save" }).click();
      await opened.getByText("Somebody changed this at the same time.", { exact: false }).waitFor();
      // Disabled and without its key meanwhile: the form says both, and keeps the level that the person chose.
      await opened.getByText(DISABLED).waitFor();
      await opened.getByText("No API key").waitFor();
      expect(await opened.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Order form");
      expect(await opened.getByRole("radio", { name: /View/ }).isChecked()).toBe(true);
      server.refuse = undefined;
      await opened.getByRole("button", { name: "Save" }).click();
      await allClosed(tab);
      expect(server.changes().at(-1)?.body).toEqual({ level: "read" });
    });
  });

  test("of Code or of the app opens to read, and a disabled one offers no new key", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      const code = await openAccount(tab, "Weekly order");
      await code.getByText("Runs as code · last used yesterday at 16:02").waitFor();
      expect(await code.getByRole("button").allInnerTexts()).toEqual(["", "Close"]);
      await clean(tab);
      await picture(tab, "code-1440");
      await code.getByRole("button", { name: "Close" }).last().click();
      const kept = await openAccount(tab, "Restock reminder");
      await kept.getByText("The app takes care of this service account, so you cannot change it here.").waitFor();
      await kept.getByRole("button", { name: "Close" }).last().click();
    });
    for (const view of [desktop, phone])
      await withPage(new Server(usual()), { view }, async (tab) => {
        const disabled = await openAccount(tab, "Old import");
        await disabled.getByText(DISABLED).waitFor();
        expect(await disabled.getByRole("button", { name: "Replace" }).count()).toBe(0);
        await clean(tab);
        await picture(tab, `disabled-${view.name}`);
      });
  });

  test.each([
    ["Website form", "Replace", "Replace key", 400],
    ["Label printer", "Create", "Create an API key", 409],
  ] as const)(
    "%s, disabled while somebody makes a key: the dialog says so and not that they should try again",
    async (name, ask, make, status) => {
      const server = new Server(usual());
      await withPage(server, {}, async (tab) => {
        const opened = await openAccount(tab, name);
        await opened.getByRole("button", { name: ask }).click();
        server.accounts = server.accounts.map((entry) => (entry.name === name ? { ...entry, status: "disabled" } : entry));
        server.refuse = (method) => (method === "POST" ? { status } : undefined);
        await tab.getByRole("dialog").last().getByRole("button", { name: make, exact: true }).click();
        const shown = dialog(tab, "Service account");
        await shown.getByText(DISABLED).waitFor();
        expect(await tab.getByText("Try again", { exact: false }).count()).toBe(0);
        expect(await shown.getByRole("button", { name: ask }).count()).toBe(0);
        expect(await shown.evaluate((frame) => frame.contains(document.activeElement))).toBe(true);
      });
    },
  );

  test("changes its robot in the same window, and the list shows it", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const mostWindows = await watchWindows(tab);
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Change robot" }).click();
      const robots = tab.getByRole("dialog", { name: "Change profile picture" });
      await robots.getByRole("button", { name: "Random" }).click();
      // a choice that is not saved goes only after a question, which the same window asks
      await tab.keyboard.press("Escape");
      await question(tab).getByRole("button", { name: "Keep editing" }).click();
      await picture(tab, "robot-1440");
      await robots.getByRole("button", { name: "Save", exact: true }).click();
      await opened.locator('img[src*="rev=new"]').waitFor();
      expect(server.changes()).toEqual([
        {
          method: "PUT",
          path: `${server.path}/harbour%201/${uuid(1)}/avatar`,
          body: { built: expect.objectContaining({ kind: "robot" }) },
        },
      ]);
      expect(await opened.getByRole("button", { name: "Change robot" }).evaluate((button) => button === document.activeElement)).toBe(true);
      expect(await mostWindows()).toBe(1);
      await row(tab, "Website form")
        .first()
        .locator("xpath=ancestor-or-self::*[@data-k2-part='Row']")
        .locator('img[src*="rev=new"]')
        .waitFor();
    });
  });

  test("the keyboard reaches everything, and the focus returns to the row", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      await row(tab, "Website form").focus();
      await tab.keyboard.press("Enter");
      const opened = dialog(tab, "Service account");
      await opened.waitFor();
      await tab.keyboard.press("Escape");
      await allClosed(tab);
      await settled(tab);
      expect(await tab.evaluate(() => document.activeElement?.closest("[data-k2-part='Row']")?.textContent ?? "")).toContain(
        "Website form",
      );
    });
  });
});

describe("how long a key works", () => {
  const openStep = async (tab: Page, name: string) => {
    await row(tab, name).first().click();
    const opened = dialog(tab, "Service account");
    await opened.getByRole("button", { name: /^(Replace|Create)$/ }).click();
  };
  const startNew = async (tab: Page) => {
    await section(tab).getByRole("button", { name: "New service account" }).click();
    const create = dialog(tab, "New service account");
    await create.waitFor();
    await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    return create;
  };
  const choose = async (tab: Page, frame: Locator, option: string) => {
    await frame.getByRole("combobox", { name: "Valid for" }).click();
    await tab.getByRole("option", { name: option, exact: true }).click();
  };
  const sent = (server: Server) => server.changes().map(({ body }) => body as { key?: { expiresAt: string }; expiresAt?: string });

  test.each([desktop, phone])("$name: the choices of a new key, in their order, with 90 days chosen", async (view) => {
    await withPage(new Server(usual()), { view }, async (tab) => {
      const create = await startNew(tab);
      const field = create.getByRole("combobox", { name: "Valid for" });
      await field.getByText("90 days").waitFor();
      await field.click();
      await tab.getByRole("option", { name: "No end" }).waitFor();
      expect((await tab.getByRole("option").allInnerTexts()).map((text) => text.trim())).toEqual([
        "15 minutes",
        "1 hour",
        "30 days",
        "90 days",
        "1 year",
        "Until a day",
        "No end",
      ]);
      await picture(tab, `validity-choices-object-${view.name}`);
    });
  });

  test.each([desktop, phone])("$name: a key for a quarter of an hour says its time wherever its end is named", async (view) => {
    const server = new Server(usual());
    await withPage(server, { view }, async (tab) => {
      const create = await startNew(tab);
      await choose(tab, create, "15 minutes");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.getByText("Key until Mar 10, 2027, 11:15").waitFor();
      expect(sent(server)[0]?.key).toEqual({ expiresAt: "2027-03-10T10:15:00.000Z" });
      await clean(tab);
      await picture(tab, `validity-short-key-object-${view.name}`);
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      await row(tab, "Harbour scale").first().waitFor();
      expect(await line(tab, "Harbour scale")).toContain("Key until Mar 10, 2027, 11:15");
      expect(await line(tab, "Harbour scale")).toContain("Ends today");
      await picture(tab, `validity-short-key-list-object-${view.name}`);

      await openStep(tab, "Harbour scale");
      const replace = dialog(tab, "Replace the API key?");
      await replace.getByRole("combobox", { name: "Valid for" }).getByText("As before, until Mar 10, 2027, 11:15").waitFor();
      await replace.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").getByText("Key until Mar 10, 2027, 11:15").waitFor();
      expect(sent(server)[1]).toEqual({});
    });
  });

  test("a key for a long time shows no line of its end with the key", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      const create = await startNew(tab);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.waitFor();
      expect(await ready.getByText(/Key until/).count()).toBe(0);
    });
  });

  test.each([desktop, phone])("$name: a missing or past day is refused at the field, and the rest stays", async (view) => {
    const server = new Server(usual());
    await withPage(server, { view, timeZone: "America/New_York" }, async (tab) => {
      const create = await startNew(tab);
      await create.getByRole("radio", { name: /Manage/ }).check();
      await choose(tab, create, "Until a day");
      const day = create.getByRole("textbox", { name: "Expires on" });
      await create.getByText("The key works until the end of the selected day (America/New_York).").waitFor();
      const press = create.getByRole("button", { name: "Create", exact: true });
      for (const typed of ["", "2027-03-09"]) {
        await day.fill(typed);
        await day.press("Tab");
        await press.click();
        await create.getByRole("alert").getByText("Choose today or a later day.").waitFor();
        expect(await day.getAttribute("aria-invalid")).toBe("true");
        const described = await day.getAttribute("aria-describedby");
        expect(await tab.locator(`[id="${described}"]`).innerText()).toContain("Choose today or a later day.");
        expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
      }
      expect(server.changes()).toEqual([]);
      expect(await create.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Harbour scale");
      expect(await create.getByRole("radio", { name: /Manage/ }).isChecked()).toBe(true);
      await create.getByRole("combobox", { name: "Valid for" }).getByText("Until a day").waitFor();
      await clean(tab);
      await picture(tab, `validity-day-error-object-${view.name}`);

      // Without a key no day is asked for, and with it again the day field is back.
      const withKey = create.getByRole("checkbox", { name: "Create an API key" });
      await withKey.uncheck();
      await day.waitFor({ state: "hidden" });
      await withKey.check();
      await day.waitFor();

      await day.fill("2027-03-12");
      await day.press("Tab");
      await press.click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.waitFor();
      expect(sent(server)[0]?.key).toEqual({ expiresAt: "2027-03-13T04:59:59.999Z" });
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      await row(tab, "Harbour scale").first().waitFor();
      expect(await line(tab, "Harbour scale")).toContain("Key until Mar 12, 2027");
    });
  });

  test("a new key in place of another one asks for its day too", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      await openStep(tab, "Website form");
      const replace = dialog(tab, "Replace the API key?");
      await choose(tab, replace, "Until a day");
      await replace.getByRole("button", { name: "Replace key" }).click();
      await replace.getByRole("alert").getByText("Choose today or a later day.").waitFor();
      expect(server.changes()).toEqual([]);
      const day = replace.getByRole("textbox", { name: "Expires on" });
      // Today works until its last moment in the zone of the person.
      await day.fill("2027-03-10");
      await day.press("Tab");
      await replace.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").getByText("Key until Mar 10, 2027, 23:59").waitFor();
      expect(sent(server)).toEqual([{ expiresAt: "2027-03-10T22:59:59.999Z" }]);
    });
  });

  test("an old end that passes while the dialog is open is offered no more", async () => {
    const server = new Server([account(1, "Harbour gate", { key: key(8, "2027-03-10T10:00:02Z") })]);
    await withPage(server, {}, async (tab) => {
      await openStep(tab, "Harbour gate");
      const replace = dialog(tab, "Replace the API key?");
      const field = replace.getByRole("combobox", { name: "Valid for" });
      await field.getByText(/As before/).waitFor();
      server.now = new Date("2027-03-10T10:00:03Z");
      await field.getByText("90 days").waitFor();
      await replace.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").waitFor();
      expect(sent(server)).toEqual([{ expiresAt: "2027-06-08T10:00:00.000Z" }]);
    });
  });

  /** Both clocks go on to `at`: the page's own, which stands still otherwise, and the server's. */
  const goTo = async (tab: Page, server: Server, at: string) => {
    server.now = new Date(at);
    await tab.evaluate(pinPageClock, Date.parse(at));
  };

  test.each([
    ["in ten minutes", "2027-03-10T10:10:00Z", "2027-03-10T10:10:00.000Z", "2027-06-08T10:10:00.000Z"],
    ["after more than a day", "2027-03-11T10:01:00Z", "2027-03-11T11:00:00.000Z", "2027-06-09T11:00:00.000Z"],
  ])("a press on As before when the old end has just passed, %s, leaves the end to the server", async (_, end, at, sent90) => {
    const server = new Server([account(1, "Harbour gate", { key: key(8, end) })]);
    await withPage(server, {}, async (tab) => {
      await openStep(tab, "Harbour gate");
      const replace = dialog(tab, "Replace the API key?");
      const field = replace.getByRole("combobox", { name: "Valid for" });
      await field.getByText(/As before/).waitFor();
      // No timer has fired: the field still offers what the person sees, and the request says just that.
      await goTo(tab, server, at);
      await replace.getByRole("button", { name: "Replace key" }).click();
      await field.getByText("90 days").waitFor({ timeout: 3000 });
      await replace.getByText(/would have ended already/).waitFor();
      await replace.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").waitFor();
      expect(sent(server)).toEqual([{}, { expiresAt: sent90 }]);
    });
  });

  test("an old end more than a day ahead that passes in an open dialog leaves the choice", async () => {
    const server = new Server([account(1, "Harbour gate", { key: key(8, "2027-03-11T10:01:00Z") })]);
    await withPage(server, {}, async (tab) => {
      // The long timers of the page, so the test can let a day pass.
      await tab.evaluate(() => {
        const later: (() => void)[] = [];
        const real = window.setTimeout.bind(window);
        Object.assign(window, { later });
        window.setTimeout = ((run: () => void, wait?: number) => {
          if ((wait ?? 0) < 3_600_000) return real(run, wait);
          later.push(run);
          return 0;
        }) as typeof window.setTimeout;
      });
      await openStep(tab, "Harbour gate");
      const field = dialog(tab, "Replace the API key?").getByRole("combobox", { name: "Valid for" });
      await field.getByText(/As before/).waitFor();
      await goTo(tab, server, "2027-03-11T11:00:00Z");
      await tab.evaluate(() => {
        for (const run of Reflect.get(window, "later") as (() => void)[]) run();
      });
      await field.getByText("90 days").waitFor();
      expect(server.changes()).toEqual([]);
    });
  });

  test("a day that passes while the form is open is refused at the field", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await startNew(tab);
      await choose(tab, create, "Until a day");
      const day = create.getByRole("textbox", { name: "Expires on" });
      const press = create.getByRole("button", { name: "Create", exact: true });
      await press.click();
      await create.getByRole("alert").waitFor();
      await day.fill("2027-03-10");
      await day.press("Tab");
      await create.getByRole("alert").waitFor({ state: "detached" });
      // Past midnight in Berlin.
      await goTo(tab, server, "2027-03-10T23:30:00Z");
      await press.click();
      await create.getByRole("alert").getByText("Choose today or a later day.").waitFor({ timeout: 3000 });
      expect(await day.getAttribute("aria-invalid")).toBe("true");
      expect(server.changes()).toEqual([]);
    });
  });

  test("a day in the past is refused before a key is requested", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await startNew(tab);
      await choose(tab, create, "Until a day");
      const day = create.getByRole("textbox", { name: "Expires on" });
      for (const typed of ["12/31/0001", "0027-03-12"]) {
        await day.fill(typed);
        await day.press("Tab");
        await create.getByRole("button", { name: "Create", exact: true }).click();
        await create.getByRole("alert").getByText("Choose today or a later day.").waitFor({ timeout: 3000 });
      }
      expect(server.changes()).toEqual([]);
    });
  });

  test("a chosen day that the server finds over is refused at the field", async () => {
    const server = new Server([account(1, "Harbour gate", { key: key(8, null) })]);
    await withPage(server, {}, async (tab) => {
      await openStep(tab, "Harbour gate");
      const replace = dialog(tab, "Replace the API key?");
      await choose(tab, replace, "Until a day");
      const day = replace.getByRole("textbox", { name: "Expires on" });
      await day.fill("2027-03-10");
      await day.press("Tab");
      // Past midnight at the server, and not yet on the device.
      server.now = new Date("2027-03-10T23:30:00Z");
      await replace.getByRole("button", { name: "Replace key" }).click();
      await replace.getByRole("alert").getByText("Choose today or a later day.").waitFor({ timeout: 3000 });
      expect(await day.getAttribute("aria-invalid")).toBe("true");
      expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await replace.getByText(/would have ended already/).count()).toBe(0);
      await replace.getByRole("button", { name: "Replace key" }).click();
      expect(sent(server)).toHaveLength(1);
    });
  });

  test.each(["can", "cannot"])(
    "an old end that the server finds over leaves the choice, also if the account %s be read again",
    async (read) => {
      const server = new Server([account(1, "Harbour gate", { key: key(8, "2027-03-10T10:10:00Z") })]);
      await withPage(server, {}, async (tab) => {
        await openStep(tab, "Harbour gate");
        const replace = dialog(tab, "Replace the API key?");
        const field = replace.getByRole("combobox", { name: "Valid for" });
        await field.getByText(/As before/).waitFor();
        // The clock of the device is behind the one of the server.
        server.now = new Date("2027-03-10T10:11:00Z");
        if (read === "cannot") server.refuse = (method) => (method === "GET" ? { status: 500 } : undefined);
        await replace.getByRole("button", { name: "Replace key" }).click();
        await field.getByText("90 days").waitFor({ timeout: 3000 });
        // The notice stands once the failed reading has come back, so no later reading can stand in for it.
        if (read === "cannot") await replace.getByText("This service account may be out of date").waitFor();
        server.refuse = undefined;
        await replace.getByRole("button", { name: "Replace key" }).click();
        await dialog(tab, "New API key").waitFor();
        expect(sent(server)).toEqual([{}, { expiresAt: "2027-06-08T10:00:00.000Z" }]);
      });
    },
  );

  test("a day too far ahead for an end is refused at the field", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await startNew(tab);
      await choose(tab, create, "Until a day");
      const day = create.getByRole("textbox", { name: "Expires on" });
      await day.fill("9999-12-31");
      await day.press("Tab");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await create.getByRole("alert").getByText("Choose an earlier day.").waitFor({ timeout: 3000 });
      expect(server.changes()).toEqual([]);
    });
  });

  test("the day stays as it is while the request is on its way", async () => {
    const server = new Server(usual());
    await withPage(server, {}, async (tab) => {
      const create = await startNew(tab);
      await choose(tab, create, "Until a day");
      const day = create.getByRole("textbox", { name: "Expires on" });
      await day.fill("2027-03-12");
      await day.press("Tab");
      const calendar = create.getByRole("button", { name: /calendar/i });
      expect(await day.isEnabled()).toBe(true);
      const answer = Promise.withResolvers<void>();
      server.hold = answer.promise;
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await create.locator("[data-k2-part='DateInput'][data-disabled]").waitFor({ timeout: 3000 });
      expect([await day.isEnabled(), await calendar.isEnabled()]).toEqual([false, false]);
      answer.resolve();
      await dialog(tab, "Harbour scale is ready").waitFor();
      expect(sent(server)[0]?.key).toEqual({ expiresAt: "2027-03-12T22:59:59.999Z" });
    });
  });

  test.each([desktop, phone])("$name: the whole error of the day is in sight, in German", async (view) => {
    await withPage(new Server(usual()), { view, locale: "de" }, async (tab) => {
      await section(tab).getByRole("button", { name: "Neues Dienstkonto" }).click();
      const create = dialog(tab, "Neues Dienstkonto");
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("combobox", { name: "Gültig" }).click();
      await tab.getByRole("option", { name: "Bis zu einem bestimmten Tag" }).click();
      const day = create.getByRole("textbox", { name: "Läuft ab am" });
      await day.fill("09.03.2027");
      await day.press("Tab");
      await create.getByRole("button", { name: "Erstellen", exact: true }).click();
      const error = create.getByRole("alert");
      await error.waitFor();
      await settled(tab);
      await picture(tab, `validity-day-error-de-object-${view.name}`);
      // How far the error reaches under the end of what scrolls in the dialog.
      const cut = await error.evaluate((element) => {
        let scroller = element.parentElement;
        while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        return scroller ? element.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom : Number.NaN;
      });
      expect(cut).toBeLessThanOrEqual(0.5);
    });
  });
});
