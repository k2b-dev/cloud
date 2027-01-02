import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { User } from "@k2b/cloud/contracts";
import { robotAvatarFromSeed } from "@k2b/cloud/contracts/avatar";
import type { PersonServiceAccount } from "@k2b/cloud/contracts/person-service-accounts";
import * as server from "@k2b/cloud/server";
import { personServiceAccounts } from "@k2b/cloud/services/person-service-accounts";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import { LocaleProvider } from "@k2b/ui";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Locator, Page, Request, Route } from "playwright";
import { createComponent, type JSX } from "solid-js";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { plexPreloads } from "../../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { watchWindows } from "../../../../../../../packages/ui/test/windows";
import { fillTab, pinPageClock } from "./account-pages.test-fixture";

// The page "Service accounts" of a person's own account: what the server sends first, and everything a person does there
// afterwards, against a small server of this file. Invented names only.
const root = mkdtempSync(join(tmpdir(), "core-service-accounts-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
setDefaultTimeout(30_000);

const cloudSsr = await import("@k2b/cloud/ssr");
const page = (await import("./service-accounts.page")).default;
const { buildFontAssets } = await import("../../../scripts/font-assets");
const { buildTablerIconAssets } = await import("../../../scripts/tabler-assets");
const publicDir = join(root, "public");
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const PATH = "/api/me/service-accounts";
const PAGE = "/me/service-accounts";
/** What the server says the time is. */
const NOW = "2027-03-10T10:00:00.000Z";
/** With a folder here every state is also saved as a picture. */
const shots = process.env.CLOUD_ACCOUNT_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

const person = { id: "00000000-0000-4000-8000-000000000042", name: "Anna Berger" };
const annas = {
  id: person.id,
  uid: "aberger",
  roles: ["local", "user"],
  provider: "local",
  profile: "user",
  givenname: "Anna",
  sn: "Berger",
  displayName: person.name,
  mail: "anna.berger@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const uuid = (id: number) => `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
type Key = NonNullable<PersonServiceAccount["key"]>;
const key = (id: number, expiresAt: string | null, lastUsedAt: string | null = null, state: Key["state"] = "active"): Key => ({
  id: uuid(900 + id),
  state,
  createdAt: "2027-01-01T08:00:00.000Z",
  expiresAt,
  lastUsedAt,
});
const account = (id: number, name: string, more: Partial<PersonServiceAccount> = {}): PersonServiceAccount => ({
  id: uuid(id),
  name,
  avatarHash: null,
  access: "own",
  status: "active",
  key: key(id, "2027-06-30T10:00:00.000Z"),
  createdAt: "2027-01-01T08:00:00.000Z",
  ...more,
});
/** In the order of the server: first `own`, then `owner`. */
const usual = (): PersonServiceAccount[] => [
  account(1, "Website form", { key: key(1, "2027-06-30T10:00:00.000Z", "2027-03-10T08:40:00.000Z") }),
  account(2, "Backup", { key: key(2, "2027-03-29T12:00:00.000Z", "2027-03-09T15:02:00.000Z") }),
  account(3, "Label printer", { key: null }),
  account(4, "Old import", { status: "disabled", key: key(4, null, null, "account_disabled") }),
  account(5, "Home automation", { access: "owner", key: key(5, null, "2027-02-02T10:00:00.000Z") }),
  account(6, "Test script", { access: "owner", key: key(6, "2027-02-01T10:00:00.000Z", null, "expired") }),
];
const tokenOf = (id: number) => `cld_${"a1b2c3d4".repeat(3)}_${"0O1lI8B5".repeat(7)}${String(id).padStart(8, "0")}`;

type Refusal = { status: number; code?: string; message?: string; html?: true };
/** The routes of Core for a person's own accounts, as far as the page can tell. */
class Server {
  requests: { method: string; path: string; body: unknown }[] = [];
  refuse: ((method: string, path: string, search: URLSearchParams) => Refusal | undefined) | undefined;
  hold: Promise<void> | undefined;
  /** Which requests `hold` holds back, if not all. */
  holds: ((search: URLSearchParams) => boolean) | undefined;
  /** Reads what is true now, and lets the answer wait on its way. */
  holdAnswer: Promise<void> | undefined;
  /** Does what is asked, and then the answer gets lost on its way. */
  losesAnswer = false;
  private keys = 0;
  /** What the clock of the server says when it renders the page and makes a key. */
  now = NOW;
  constructor(public accounts: PersonServiceAccount[]) {}

  async answer(route: Route, request: Request) {
    const url = new URL(request.url());
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : undefined;
    this.requests.push({ method, path: url.pathname, body });
    if (this.holds?.(url.searchParams) ?? true) await this.hold;
    const refusal = this.refuse?.(method, url.pathname, url.searchParams);
    if (refusal?.html) return route.fulfill({ status: refusal.status, contentType: "text/html", body: "<h1>Bad gateway</h1>" });
    if (refusal) return route.fulfill({ status: refusal.status, json: { code: refusal.code, message: refusal.message ?? "Refused" } });
    const [status, json] = this.handle(method, url, body);
    await this.holdAnswer;
    if (this.losesAnswer && method !== "GET") return route.abort("connectionreset");
    return route.fulfill({ status, json });
  }
  page(number: number, size: number) {
    const total = this.accounts.length;
    return {
      items: this.accounts.slice((number - 1) * size, number * size),
      pagination: { page: number, per_page: size, total, total_pages: Math.ceil(total / size), has_next: number * size < total },
    };
  }
  /** Puts a key at the account and answers it with its secret, as only this one answer does. */
  private made(id: string, expiresAt: string | null) {
    const { state, ...fresh } = key(100 + ++this.keys, expiresAt);
    const createdAt = this.now;
    fresh.createdAt = createdAt;
    return {
      account: this.change(id, { key: { state, ...fresh } }),
      key: { id: fresh.id, expiresAt, token: tokenOf(this.keys) },
    };
  }
  change(id: string, now: Partial<PersonServiceAccount>): PersonServiceAccount {
    const known = this.accounts.find((entry) => entry.id === id);
    if (!known) throw new Error("No such account");
    const changed = { ...known, ...now };
    this.accounts = this.accounts.map((entry) => (entry.id === id ? changed : entry));
    return changed;
  }
  private handle(method: string, url: URL, body: Record<string, unknown> = {}): [number, unknown] {
    const [id, part, keyId, deed] = url.pathname.slice(PATH.length + 1).split("/");
    if (!id && method === "GET") return [200, this.page(Number(url.searchParams.get("page")), Number(url.searchParams.get("per_page")))];
    if (!id) {
      const wanted = body as Pick<PersonServiceAccount, "name" | "access"> & { key: { expiresAt: string | null } | null };
      const created = account(200 + this.accounts.length, wanted.name, { access: wanted.access, key: null });
      this.accounts = [...this.accounts, created].sort((a, b) => Number(a.access === "owner") - Number(b.access === "owner"));
      return [201, wanted.key ? this.made(created.id, wanted.key.expiresAt) : { account: created, key: null }];
    }
    const known = this.accounts.find((entry) => entry.id === id);
    if (!known) return [404, { code: "NOT_FOUND", message: "Not found" }];
    if (part === "avatar") {
      const { avatarHash } = method === "GET" ? known : this.change(id, { avatarHash: "new" });
      return [200, { kind: "built", built: body.built ?? robotAvatarFromSeed(id), hasPhoto: false, photo: null, avatarHash }];
    }
    if (part === "keys" && method === "POST") {
      if (known.status !== "active") return [400, { code: "SERVICE_ACCOUNT_NOT_ACTIVE", message: "Disabled" }];
      if ((known.key?.id ?? undefined) !== keyId) return [409, { code: "CONFLICT", message: "The key changed" }];
      const keeps = deed === "replace" && !("expiresAt" in body);
      if (keeps && known.key?.expiresAt && Date.parse(known.key.expiresAt) <= Date.parse(this.now))
        return [400, { code: "API_KEY_END_IN_PAST", message: "Expiry must be in the future" }];
      return [201, this.made(id, keeps ? (known.key?.expiresAt ?? null) : (body.expiresAt as string | null))];
    }
    if (part === "keys") return known.key?.id === keyId ? [200, this.change(id, { key: null })] : [404, { code: "NOT_FOUND" }];
    if (method === "PATCH") return [200, this.change(id, body)];
    this.accounts = this.accounts.filter((entry) => entry.id !== id);
    return [200, { deleted: true }];
  }
  changes() {
    return this.requests.filter(({ method }) => method !== "GET");
  }
}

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
        name: "solid-service-accounts-page-test",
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
beforeAll(async () => {
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const [script, started, ...built] = await Promise.all([
    buildHarness(),
    launchBrowser(),
    ...styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })),
    buildFontAssets(publicDir),
    buildTablerIconAssets(publicDir),
  ]);
  harness = script;
  browser = started;
  const sheets: string[] = [];
  for (const build of built.slice(0, 2)) {
    if (!build || !("success" in build) || !build.success) throw new Error("Could not compile the stylesheets.");
    sheets.push(await build.outputs[0]!.text());
  }
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", ...sheets, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
beforeEach(() => {
  spyOn(cloudSsr, "Layout").mockImplementation(((props: { c: Parameters<typeof server.getLocale>[0]; children: JSX.Element }) =>
    createComponent(LocaleProvider, {
      locale: server.getLocale(props.c),
      get children() {
        return props.children;
      },
    })) as never);
});

type Options = {
  width?: 1440 | 390;
  locale?: "en" | "de";
  timeZone?: string;
  /** How far the clock of the person's device is off, in days. */
  daysOff?: number;
  mayCreate?: boolean;
  /** The page as the server sends it, without any script of the page. */
  html?: string;
};
const documentOf = (locale: string, fonts: string, body: string, scripts = "") =>
  `<!doctype html><html lang="${locale}" class="light"><head><meta charset="utf-8"><title>Service accounts</title>` +
  `<meta name="viewport" content="width=device-width, initial-scale=1">${fonts}<link rel="stylesheet" href="/public/fonts.css">` +
  `<link rel="stylesheet" href="/public/tabler-icons.css"><style>${css}</style>` +
  `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui"><main id="root" class="k2-ui" data-k2-host-navigation>${body}</main>${scripts}</body></html>`;

const withPage = async (
  api: Server,
  { width = 1440, locale = "en", timeZone = "Europe/Berlin", daysOff = 0, mayCreate = true, html }: Options,
  run: (tab: Page, left: string[]) => Promise<void>,
) => {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390,
    hasTouch: width === 390,
    reducedMotion: "reduce",
    // The zone of the device is another one than the person's, which the server knows.
    timezoneId: "America/New_York",
    locale: locale === "de" ? "de-DE" : "en-GB",
  });
  const left: string[] = [];
  try {
    const tab = await context.newPage();
    tab.setDefaultTimeout(10_000);
    await tab.addInitScript(pinPageClock, Date.parse(NOW) + daysOff * 86_400_000);
    await tab.addInitScript(() => {
      const copied: string[] = [];
      Object.assign(window, { copied });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: (text: string) => Promise.resolve(void copied.push(text)) },
      });
    });
    const errors = pageErrors(tab);
    const plex = plexPreloads(`${origin}/public/fonts/`);
    await tab.route(`${origin}/**`, async (route, request) => {
      const url = new URL(request.url());
      if (request.isNavigationRequest() && url.pathname !== PAGE) {
        left.push(url.pathname + url.search);
        return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Sign in</title>" });
      }
      if (url.pathname === PAGE) {
        const props = { person, timeZone, mayCreate, now: api.now, initial: api.page(1, 50) };
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body:
            html === undefined
              ? documentOf(
                  locale,
                  plex.links,
                  "",
                  `<script type="application/json" id="props">${JSON.stringify(props)}</script><script src="/harness.js"></script>`,
                )
              : documentOf(locale, plex.links, html),
        });
      }
      if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
      if (url.pathname.startsWith("/public/")) return plex.fulfill(route, join(root, url.pathname));
      if (url.pathname.startsWith("/api/accounts/"))
        return route.fulfill({
          contentType: "image/svg+xml",
          body: renderAvatarSvg(robotAvatarFromSeed(url.pathname.split("/")[4] ?? "")),
        });
      return api.answer(route, request);
    });
    await tab.goto(`${origin}${PAGE}`);
    await tab.evaluate(() => document.fonts.ready);
    await settled(tab);
    await run(tab, left);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const dialog = (tab: Page, name: string | RegExp) => tab.getByRole("dialog", { name });
const question = (tab: Page) => tab.getByRole("alertdialog");
const row = (tab: Page, name: string) => tab.locator("#root .k2-virtual-item > .k2-row").filter({ hasText: name });
const openAccount = async (tab: Page, name: string) => {
  await row(tab, name).getByRole("button", { name }).click();
  const opened = dialog(tab, "Service account");
  await opened.waitFor();
  return opened;
};
const startNew = async (tab: Page) => {
  await tab.getByRole("button", { name: "New service account" }).click();
  const create = dialog(tab, "New service account");
  await create.waitFor();
  return create;
};
const allClosed = async (tab: Page) => {
  for (const role of ["dialog", "alertdialog"] as const) await tab.getByRole(role).first().waitFor({ state: "detached" });
};
/** What the dialog says about an account that was deleted elsewhere. */
const DELETED = {
  en: { title: "This service account no longer exists", close: "Close", name: "Name" },
  de: { title: "Dieses Dienstkonto gibt es nicht mehr", close: "Schließen", name: "Name" },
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
const words = async (tab: Page) => (await tab.locator("#root").innerText()).replace(/\s+/g, " ").trim();
/** No fault of the design system, nothing wider than the page, and no violation of WCAG 2.2 AA. */
const clean = async (tab: Page, name: string) => {
  await settled(tab);
  if (shots) await tab.screenshot({ path: join(shots, `service-accounts-${name}.png`) });
  const outline = await describeV2Page(tab);
  expect(outline.includes("Problems (") ? `${name}\n${outline}` : "").toBe("");
  // The layout of the page. A dialog above it is measured with `describeV2Page`.
  if ((await tab.getByRole("dialog").count()) === 0)
    expect({ name, problems: (await measureV2Layout(tab, { root: "[data-k2-workspace]" })).problems }).toEqual({ name, problems: [] });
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
  expect({ name, violations }).toEqual({ name, violations: [] });
};

const UI = {
  en: {
    add: "New service account",
    create: "Create",
    copy: "Copy",
    done: "Done",
    one: "Service account",
    replace: "Replace",
    replaceTitle: "Replace the API key?",
    cancel: "Cancel",
    ready: "is ready",
    all: "Everything I may do",
    opens: "This key opens everything you may do. Give it only to a program you trust.",
    addNow: "Now add it",
    first: "Key until Jun 30, 2027 · last used today at 09:40",
    disabled: "Only an administrator can enable it.",
    // The groups in their order, each with its accounts.
    groups: ["Only where you add them", "May do everything you may do"],
  },
  de: {
    add: "Neues Dienstkonto",
    create: "Erstellen",
    copy: "Kopieren",
    done: "Fertig",
    one: "Dienstkonto",
    replace: "Ersetzen",
    replaceTitle: "Schlüssel ersetzen?",
    cancel: "Abbrechen",
    ready: "ist bereit",
    all: "Alles, was ich darf",
    opens: "Dieser Schlüssel öffnet alles, was du darfst. Gib ihn nur einem Programm, dem du vertraust.",
    addNow: "Jetzt noch hinzufügen",
    first: "Schlüssel bis 30. Juni 2027 · zuletzt heute um 09:40",
    disabled: "Nur sie kann es wieder aktivieren.",
    groups: ["Nur, wo du sie hinzufügst", "Dürfen alles, was du darfst"],
  },
};

for (const locale of ["en", "de"] as const)
  for (const width of [1440, 390] as const) {
    const w = UI[locale];
    const at = `${width}-${locale}`;

    test(`${at}: the list, both kinds of a new account, and opened ones are clean`, async () => {
      const api = new Server(usual());
      await withPage(api, { width, locale }, async (tab) => {
        const text = await words(tab);
        const [own, owner] = w.groups.map((group) => text.indexOf(group));
        for (const { name, access } of usual()) {
          const place = text.indexOf(name);
          expect([name, place > own! && (access === "owner" ? place > owner! : place < owner!)]).toEqual([name, true]);
        }
        expect(text).toContain(w.first);
        // Every line shows all of its words, on the phone in as many lines as it takes.
        const cut = await tab
          .locator("#root .k2-row *")
          .evaluateAll((parts) =>
            parts.filter((part) => part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0).map((part) => part.textContent),
          );
        expect(cut).toEqual([]);
        await clean(tab, `list-${at}`);

        for (const access of ["own", "owner"] as const) {
          await tab.getByRole("button", { name: w.add }).click();
          const create = dialog(tab, w.add);
          await create.getByRole("textbox", { name: "Name" }).fill(`Harbour ${access}`);
          expect(await create.getByText(w.opens).count()).toBe(0);
          if (access === "owner") {
            await create.getByRole("radio", { name: w.all }).check();
            await create.getByText(w.opens).waitFor();
          }
          await clean(tab, `new-${access}-${at}`);
          await create.getByRole("button", { name: w.create, exact: true }).click();
          const ready = dialog(tab, `Harbour ${access} ${w.ready}`);
          await ready.waitFor();
          expect(await ready.getByText(w.addNow).count()).toBe(access === "own" ? 1 : 0);
          await clean(tab, `ready-${access}-${at}`);
          await ready.getByRole("button", { name: w.copy }).click();
          await ready.getByRole("button", { name: w.done }).click();
          await allClosed(tab);
        }

        await row(tab, "Home automation").getByRole("button").first().click();
        await dialog(tab, w.one).waitFor();
        await clean(tab, `opened-owner-${at}`);
        await dialog(tab, w.one).getByRole("button", { name: w.replace }).click();
        const replace = dialog(tab, w.replaceTitle);
        await replace.getByText(w.opens).waitFor();
        await clean(tab, `replace-owner-${at}`);
        await tab.keyboard.press("Escape");
        await allClosed(tab);

        await row(tab, "Old import").getByRole("button").first().click();
        await dialog(tab, w.one).getByText(w.disabled, { exact: false }).waitFor();
        await clean(tab, `opened-disabled-${at}`);
      });
    });

    test(`${at}: the first visit explains what an account is for and offers one button`, async () => {
      await withPage(new Server([]), { width, locale }, async (tab) => {
        expect(await tab.getByRole("button", { name: w.add }).count()).toBe(1);
        await clean(tab, `empty-${at}`);
        await tab.getByRole("button", { name: w.add }).click();
        await dialog(tab, w.add).waitFor();
      });
    });
  }

describe("the first picture", () => {
  /** What the server sends, through the real page. */
  const sent = async (api: Server, locale: "en" | "de") => {
    const list = spyOn(personServiceAccounts, "list").mockImplementation(async ({ page: { perPage } }) => ({
      items: api.page(1, perPage).items,
      total: api.accounts.length,
    }));
    const time = spyOn(server, "getDateConfig").mockReturnValue({ timeZone: "Europe/Berlin", locale, firstDayOfWeek: 1 });
    const { setSystemTime } = await import("bun:test");
    setSystemTime(new Date(NOW));
    try {
      const response = await new Hono()
        .use("*", async (c, next) => {
          c.set("user" as never, annas as never);
          await next();
        })
        .get(PAGE, ...page)
        .request(`${origin}${PAGE}`, { headers: { Cookie: `cloud.locale=${locale}` } });
      expect(response.status).toBe(200);
      return /<body[^>]*>([\s\S]*)<\/body>/.exec(await response.text())![1]!;
    } finally {
      setSystemTime();
      list.mockRestore();
      time.mockRestore();
    }
  };

  for (const locale of ["en", "de"] as const)
    for (const [state, accounts] of [
      ["accounts", usual()],
      ["none", []],
    ] as const)
      test(`${locale}, ${state}: the browser shows what the server sent, whatever its clock and its time zone say`, async () => {
        const api = new Server([...accounts]);
        let first = "";
        await withPage(api, { locale, html: await sent(api, locale) }, async (tab) => {
          first = await words(tab);
        });
        expect(first).toContain(accounts.length ? UI[locale].first : UI[locale].add);
        for (const daysOff of [-400, 0, 400])
          await withPage(api, { locale, daysOff }, async (tab) => {
            expect([daysOff, await words(tab)]).toEqual([daysOff, first]);
          });
        // The list came with the page, so the browser asks for nothing.
        expect(api.requests).toEqual([]);
      });
});

describe("a new account", () => {
  test("starts with access only where it is added and a key for 90 days, and its key is seen once", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const create = await startNew(tab);
      await tab.keyboard.type("Harbour scale");
      expect(await create.getByRole("radio", { name: "Only where I add it" }).isChecked()).toBe(true);
      expect((await create.innerText()).replace(/\s+/g, " ")).toContain("Anna Berger");
      expect(await create.getByText("Harbour scale", { exact: false }).count()).toBeGreaterThan(0);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.getByText("Until then the program sees nothing.", { exact: false }).waitFor();
      expect(api.changes()).toEqual([
        {
          method: "POST",
          path: PATH,
          body: {
            name: "Harbour scale",
            access: "own",
            key: { expiresAt: expect.stringMatching(/^2027-06-08T10:0/) },
            picture: { built: expect.objectContaining({ kind: "robot" }) },
          },
        },
      ]);
      await ready.getByRole("button", { name: "Copy" }).click();
      expect(await tab.evaluate(() => Reflect.get(window, "copied"))).toEqual([tokenOf(1)]);
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      await openAccount(tab, "Harbour scale");
      await dialog(tab, "Service account").getByText("Never used").waitFor();
      expect(await tab.getByText("a1b2c3d4", { exact: false }).count()).toBe(0);
    });
  });

  test("says before the key what it opens, and says nothing where nothing is opened", async () => {
    const api = new Server([]);
    await withPage(api, {}, async (tab) => {
      const create = await startNew(tab);
      const opens = create.getByText(UI.en.opens);
      await create.getByRole("radio", { name: "Everything I may do" }).check();
      await opens.waitFor();
      await create.getByRole("checkbox", { name: "Create an API key" }).uncheck();
      await opens.waitFor({ state: "detached" });
      await create.getByRole("textbox", { name: "Name" }).fill("Home automation");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Home automation is ready").getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      expect(api.changes()[0]?.body).toMatchObject({ access: "owner", key: null });

      // The first key of this account comes later, and says it too.
      const opened = await openAccount(tab, "Home automation");
      await opened.getByRole("button", { name: "Create", exact: true }).click();
      const first = tab.getByRole("dialog");
      await first.getByText(UI.en.opens).waitFor();
      expect(api.changes()).toHaveLength(1);
    });
  });

  test("a slow server takes one press, and nothing closes the dialog meanwhile", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const create = await startNew(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      let release = () => {};
      api.hold = new Promise((done) => {
        release = done;
      });
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await tab.keyboard.press("Escape");
      await tab.keyboard.press("Enter");
      await settled(tab);
      expect(await create.count()).toBe(1);
      expect(await question(tab).count()).toBe(0);
      release();
      await dialog(tab, "Harbour scale is ready").waitFor();
      expect(api.changes()).toHaveLength(1);
    });
  });

  test("a failure keeps what was entered and can be tried again; an answer that got lost says what may exist", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const create = await startNew(tab);
      const name = create.getByRole("textbox", { name: "Name" });
      await name.fill("Harbour scale");
      await create.getByRole("radio", { name: "Everything I may do" }).check();
      const press = () => create.getByRole("button", { name: "Create", exact: true }).click();
      const status = create.getByRole("status");
      api.refuse = (method) => (method === "POST" ? { status: 400, code: "BAD_INPUT" } : undefined);
      await press();
      await status.getByText("That did not work. Try again.").waitFor();
      expect(await name.inputValue()).toBe("Harbour scale");
      expect(await create.getByRole("radio", { name: "Everything I may do" }).isChecked()).toBe(true);
      api.refuse = undefined;
      api.losesAnswer = true;
      await press();
      await status.getByText(/may exist already/).waitFor();
      await row(tab, "Harbour scale").waitFor();
      api.losesAnswer = false;
      await press();
      await dialog(tab, "Harbour scale is ready").waitFor();
    });
  });

  test("the emergency account is offered nothing that the server refuses", async () => {
    for (const accounts of [usual(), []])
      await withPage(new Server(accounts), { mayCreate: false }, async (tab) => {
        expect(await tab.getByRole("button", { name: "New service account" }).count()).toBe(0);
        if (!accounts.length)
          return void (await tab.getByText("The emergency account cannot create service accounts.", { exact: false }).waitFor());
        const opened = await openAccount(tab, "Website form");
        expect(await opened.getByRole("button", { name: "Replace" }).count()).toBe(0);
        expect(await opened.getByRole("button", { name: "Delete", exact: true }).count()).toBe(1);
      });
  });
});

describe("an opened account", () => {
  test("changes its name, says its access without a choice, and keeps both groups", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByText("Only where you add it").waitFor();
      await opened.getByText("Access. It cannot be changed.").waitFor();
      expect(await opened.getByRole("radio").count()).toBe(0);
      await opened.getByRole("textbox", { name: "Name" }).fill("Order form");
      await opened.getByRole("button", { name: "Save" }).click();
      await allClosed(tab);
      await row(tab, "Order form").waitFor();
      expect(api.changes()).toEqual([{ method: "PATCH", path: `${PATH}/${uuid(1)}`, body: { name: "Order form" } }]);
    });
  });

  test("changes its robot in the same window", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const mostWindows = await watchWindows(tab);
      const opened = await openAccount(tab, "Website form");
      await opened
        .getByRole("button", { name: /robot|picture/i })
        .first()
        .click();
      const picture = tab.getByRole("dialog").last();
      await picture
        .getByRole("button", { name: /random|shuffle/i })
        .first()
        .click();
      await picture.getByRole("button", { name: "Save" }).click();
      await opened.waitFor();
      expect(api.changes().map(({ method, path }) => [method, path])).toEqual([["PUT", `${PATH}/${uuid(1)}/avatar`]]);
      expect(await mostWindows()).toBe(1);
    });
  });

  test("replaces its key after saying what stops, and then says when the new one was used, without asking again and again", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      const replace = dialog(tab, "Replace the API key?");
      await replace.getByText("is not sent and goes back to the drafts", { exact: false }).waitFor();
      await replace.getByRole("button", { name: "Replace" }).click();
      const fresh = dialog(tab, /New API key/);
      await fresh.getByRole("button", { name: "Copy" }).click();
      expect(api.changes()).toEqual([{ method: "POST", path: `${PATH}/${uuid(1)}/keys/${uuid(901)}/replace`, body: {} }]);
      // The program starts with the new key while the key is still in sight.
      const used = (at: string) => {
        const now = api.accounts.find(({ id }) => id === uuid(1));
        if (now?.key) api.change(now.id, { key: { ...now.key, lastUsedAt: at } });
      };
      used("2027-03-10T09:59:00.000Z");
      await fresh.getByRole("button", { name: "Done" }).click();
      await opened.getByText("Last used today at 10:59").waitFor();
      // Nothing is asked while nobody does anything.
      await settled(tab);
      const asked = api.requests.length;
      used("2027-03-10T10:00:00.000Z");
      await settled(tab);
      expect(api.requests).toHaveLength(asked);
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await opened.getByText("Last used today at 11:00").waitFor();
      expect(api.requests).toHaveLength(asked + 1);
    });
  });

  test.each([
    ["can", false],
    ["cannot", true],
  ])("shows a use of the new key as soon as a slow list has answered, when the list %s be read after that", async (_, fails) => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const arrives = Promise.withResolvers<void>();
      api.hold = arrives.promise;
      const asked = tab.waitForRequest((request) => new URL(request.url()).pathname === PATH);
      const opened = await openAccount(tab, "Website form");
      await asked;
      // Only the read that came with the dialog waits.
      api.hold = undefined;
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace key" }).click();
      const fresh = dialog(tab, "New API key");
      await fresh.getByRole("button", { name: "Copy" }).click();
      const now = api.accounts.find(({ id }) => id === uuid(1));
      api.change(uuid(1), { key: { ...now!.key!, lastUsedAt: "2027-03-10T09:59:00.000Z" } });
      await fresh.getByRole("button", { name: "Done" }).click();
      await opened.getByText("Never used").waitFor();
      let reads = 0;
      api.refuse = (method, path) => (fails && method === "GET" && path === PATH && reads++ > 0 ? { status: 502, html: true } : undefined);
      arrives.resolve();
      if (fails) await tab.getByText("The list may be out of date").waitFor();
      await opened.getByText("Last used today at 10:59").waitFor();
      expect(await row(tab, "Website form").innerText()).toContain("last used today at 10:59");
    });
  });

  test("keeps a new robot when the list answers what it knew before, and shows the use of the key that it brings", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const arrives = Promise.withResolvers<void>();
      api.holdAnswer = arrives.promise;
      const now = api.accounts.find(({ id }) => id === uuid(1));
      api.change(uuid(1), { key: { ...now!.key!, lastUsedAt: "2027-03-10T09:59:00.000Z" } });
      const asked = tab.waitForRequest((request) => new URL(request.url()).pathname === PATH);
      const opened = await openAccount(tab, "Website form");
      await asked;
      api.holdAnswer = undefined;
      // Nothing after the change tells the dialog about its robot.
      api.refuse = (method, path) => (method === "GET" && path === PATH ? { status: 502, html: true } : undefined);
      await opened.getByRole("button", { name: "Change robot" }).click();
      const robots = tab.getByRole("dialog").last();
      await robots.getByRole("button", { name: "Random" }).click();
      await robots.getByRole("button", { name: "Save", exact: true }).click();
      const robot = opened.locator('img[src*="rev=new"]');
      await robot.waitFor();
      arrives.resolve();
      await tab.getByText("The list may be out of date").waitFor();
      expect(await robot.count()).toBe(1);
      expect(await row(tab, "Website form").innerText()).toContain("last used today at 10:59");
      await opened.getByText("Last used today at 10:59").waitFor();
    });
  });

  test("keeps what its last change answered while the list cannot be read, also when somebody comes back to the page", async () => {
    const api = new Server(usual());
    const list = PATH;
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await settled(tab);
      api.refuse = (method, path) => (method === "GET" && path === list ? { status: 502, html: true } : undefined);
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
      api.change(uuid(1), { name: "Order form" });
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
      api.change(uuid(1), { status: "disabled" });
      await deleteKey();
      await says(
        "No API key",
        "An administrator has disabled this service account. Only an administrator can enable it. You can delete it.",
      );
      expect(await opened.getByRole("button", { name: "Create", exact: true }).count()).toBe(0);

      // The page behind it says that its rows are from before, until the list answers again.
      await tab.getByText("The list may be out of date").waitFor();
      api.refuse = undefined;
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await tab.getByText("The list may be out of date").waitFor({ state: "detached" });
      await opened.getByText("No API key").waitFor();
    });
  });

  test("deletes its key and itself only after a question that says what stops", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Home automation");
      const asks = async (press: string, confirm: string) => {
        await opened.getByRole("button", { name: press, exact: true }).click();
        await question(tab).getByText("is not sent and goes back to the drafts", { exact: false }).waitFor();
        await question(tab).getByRole("button", { name: "Cancel" }).click();
        await question(tab).waitFor({ state: "detached" });
        const before = api.changes().length;
        await opened.getByRole("button", { name: press, exact: true }).click();
        await question(tab).getByRole("button", { name: confirm, exact: true }).click();
        await question(tab).waitFor({ state: "detached" });
        expect(before).toBe(api.changes().length - 1);
      };
      await asks("Delete", "Delete key");
      await opened.getByText("No API key").waitFor();
      await asks("Delete service account", "Delete service account");
      await allClosed(tab);
      await row(tab, "Home automation").waitFor({ state: "detached" });
      expect(api.changes().map(({ method, path }) => `${method} ${path}`)).toEqual([
        `DELETE ${PATH}/${uuid(5)}/keys/${uuid(905)}`,
        `DELETE ${PATH}/${uuid(5)}`,
      ]);
    });
  });

  test("is deleted on the phone too, after the question", async () => {
    const api = new Server(usual());
    await withPage(api, { width: 390 }, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      const press = () => opened.getByRole("group", { name: "Delete service account" }).getByRole("button", { name: "Delete" }).click();
      await press();
      await question(tab).getByText("The program loses all access at once", { exact: false }).waitFor();
      await question(tab).getByRole("button", { name: "Cancel" }).click();
      await question(tab).waitFor({ state: "detached" });
      expect(api.changes()).toEqual([]);
      await press();
      await question(tab).getByRole("button", { name: "Delete service account" }).click();
      await allClosed(tab);
      await row(tab, "Website form").waitFor({ state: "detached" });
      expect(api.changes().map(({ method, path }) => `${method} ${path}`)).toEqual([`DELETE ${PATH}/${uuid(1)}`]);
    });
  });

  test("that an administrator disabled can be deleted and offers no new key, also when it happens meanwhile", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      expect((await row(tab, "Old import").innerText()).replace(/\s+/g, " ")).toContain("Disabled");
      const opened = await openAccount(tab, "Old import");
      await opened.getByText("Only an administrator can enable it. You can delete it.", { exact: false }).waitFor();
      expect(await opened.getByRole("button", { name: "Replace" }).count()).toBe(0);
      expect(await opened.getByRole("button", { name: /enable/i }).count()).toBe(0);
      expect(await opened.getByRole("button", { name: "Delete service account" }).isEnabled()).toBe(true);
      await tab.keyboard.press("Escape");
      await allClosed(tab);

      await openAccount(tab, "Backup");
      await opened.getByRole("button", { name: "Replace" }).click();
      const replace = dialog(tab, "Replace the API key?");
      const known = api.accounts.find(({ name }) => name === "Backup")!;
      api.change(known.id, { status: "disabled", key: { ...known.key!, state: "account_disabled" } });
      await replace.getByRole("button", { name: "Replace" }).click();
      await opened.getByText("Only an administrator can enable it. You can delete it.", { exact: false }).waitFor();
      expect(await opened.getByRole("button", { name: "Replace" }).count()).toBe(0);
    });
  });

  test("an answer from before a replacement that says the account is gone does not take the new key away", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await settled(tab);
      const known = api.accounts;
      api.accounts = known.slice(1);
      const [reached, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      api.refuse = (_, path) => {
        if (path.endsWith("/avatar")) {
          api.holdAnswer = arrives.promise;
          reached.resolve();
        }
        return undefined;
      };
      await comeBackTo(tab);
      await reached.promise;
      // Only this answer waits. The account is there again when the person replaces its key.
      api.refuse = undefined;
      api.holdAnswer = undefined;
      api.accounts = known;
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace" }).click();
      const fresh = dialog(tab, "New API key");
      await fresh.getByText(tokenOf(1)).waitFor();
      const late = tab.waitForResponse((answer) => answer.url().endsWith("/avatar"));
      arrives.resolve();
      expect((await late).status()).toBe(404);
      await settled(tab);
      expect(await fresh.getByText(DELETED.en.title).count()).toBe(0);
      await fresh.getByRole("button", { name: "Done" }).click();
      await question(tab).getByText("You have not copied the key yet", { exact: false }).waitFor();
      expect(await fresh.getByText(tokenOf(1)).count()).toBe(1);
    });
  });

  test("that an administrator disables right after it was created says so without another look", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const create = await startNew(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("radio", { name: "Everything I may do" }).check();
      api.refuse = (method) => {
        const made = api.accounts.find(({ name }) => name === "Harbour scale");
        if (method === "GET" && made?.key) api.change(made.id, { status: "disabled", key: { ...made.key, state: "account_disabled" } });
        return undefined;
      };
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const made = dialog(tab, "Service account");
      await made.getByText("An administrator has disabled", { exact: false }).waitFor();
      expect(await made.getByText("Can start right away").count()).toBe(0);
      expect(await made.getByText(tokenOf(1)).count()).toBe(1);
    });
  });

  test("that is disabled while a replacement fails keeps the message, says why, and takes no other press", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      const replace = dialog(tab, "Replace the API key?");
      api.refuse = (method) => {
        if (method !== "POST") return undefined;
        const known = api.accounts.find(({ id }) => id === uuid(1));
        api.change(uuid(1), { status: "disabled", key: { ...known!.key!, state: "account_disabled" } });
        return { status: 503, html: true };
      };
      await replace.getByRole("button", { name: "Replace key" }).press("Enter");
      await replace.getByText("An administrator has disabled", { exact: false }).waitFor();
      await replace.getByRole("status").getByText("No answer arrived.", { exact: false }).waitFor();
      expect(await replace.getByRole("button", { name: "Replace key" }).isEnabled()).toBe(false);
      expect(await holdsFocus(replace)).toBe(true);
      await clean(tab, "disabled-while-replacing-1440-en");
    });
  });

  test("follows what somebody else changed, and never replaces a key that nobody saw", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Backup");
      await opened.getByRole("button", { name: "Replace" }).click();
      const replace = dialog(tab, "Replace the API key?");
      // Another tab replaces the key and renames the account.
      api.change(uuid(2), { name: "Night backup", key: key(77, "2027-05-01T10:00:00.000Z") });
      await replace.getByRole("button", { name: "Replace" }).click();
      await replace.getByRole("status").getByText(/./).first().waitFor();
      expect(api.accounts.find(({ id }) => id === uuid(2))?.key?.id).toBe(uuid(977));
      await replace.getByRole("button", { name: "Back" }).click();
      await nameIs(opened, "Night backup");
      // And deletes it.
      api.accounts = api.accounts.filter(({ id }) => id !== uuid(2));
      await opened.getByRole("textbox", { name: "Name" }).fill("Mine");
      await opened.getByRole("button", { name: "Save" }).click();
      await opened.getByText(DELETED.en.title).waitFor();
      await onlyCloses(opened, "Close");
      expect(await opened.getByText("This service account or its key no longer exists.").count()).toBe(0);
      await row(tab, "Night backup").waitFor({ state: "detached" });
    });
  });

  for (const [locale, width] of [
    ["en", 1440],
    ["de", 390],
  ] as const)
    test(`${width}-${locale}: says that somebody deleted it elsewhere, and offers no change any more`, async () => {
      const api = new Server(usual());
      const [ui, gone] = [UI[locale], DELETED[locale]];
      await withPage(api, { locale, width }, async (tab) => {
        await row(tab, "Website form").getByRole("button", { name: "Website form" }).click();
        const opened = dialog(tab, ui.one);
        await opened.getByRole("textbox", { name: gone.name }).fill("Order form");
        await settled(tab);
        // Whether it is there cannot be read: the dialog stays as it is.
        const known = api.accounts;
        api.accounts = known.slice(1);
        api.refuse = (_, path) => (path.endsWith("/avatar") ? { status: 502, html: true } : undefined);
        await comeBackTo(tab);
        await row(tab, "Website form").waitFor({ state: "detached" });
        await settled(tab);
        expect(await opened.getByRole("button", { name: ui.replace }).isEnabled()).toBe(true);

        api.refuse = undefined;
        await comeBackTo(tab);
        await opened.getByText(gone.title).waitFor();
        await onlyCloses(opened, gone.close);
        expect(await opened.getByRole("textbox", { name: gone.name }).inputValue()).toBe("Order form");
        await clean(tab, `deleted-elsewhere-${width}-${locale}`);
        await opened.getByRole("button", { name: gone.close }).last().click();
        await allClosed(tab);
        expect(api.changes()).toEqual([]);
      });
    });

  test("that moved to a page of the list that was not read is still there", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await settled(tab);
      api.accounts = [...Array.from({ length: 60 }, (_, index) => account(index + 100, `Sensor ${index + 1}`)), ...api.accounts];
      await comeBackTo(tab);
      await row(tab, "Sensor 1").first().waitFor();
      await settled(tab);
      expect(await opened.getByText(DELETED.en.title).count()).toBe(0);
      // The dialog goes on following it there.
      api.change(uuid(1), { name: "Order form" });
      const searches: string[] = [];
      tab.on("request", (request) => void (request.url().includes("per_page=100") && searches.push(request.url())));
      // A browser says both when somebody comes back to a tab. That is one look at the account.
      await tab.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      });
      await nameIs(opened, "Order form");
      expect(searches).toHaveLength(1);
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "New API key").getByText(tokenOf(1)).waitFor();
    });
  });

  test("keeps a new key in sight when somebody deletes the account, and says so there and after it", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace" }).click();
      const fresh = dialog(tab, "New API key");
      await fresh.getByRole("button", { name: "Copy" }).click();
      await settled(tab);
      api.accounts = api.accounts.slice(1);
      await comeBackTo(tab);
      await row(tab, "Website form").waitFor({ state: "detached" });
      await settled(tab);
      expect(await fresh.getByText(tokenOf(1)).count()).toBe(1);
      await fresh.getByText(DELETED.en.title).waitFor();
      await fresh.getByRole("button", { name: "Done" }).click();
      await opened.getByText(DELETED.en.title).waitFor();
      await onlyCloses(opened, "Close");
      await tab.keyboard.press("Escape");
      await allClosed(tab);

      // The dialog of a new account ends with its key, so this is the only place that can say it.
      const create = await startNew(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.getByRole("button", { name: "Copy" }).click();
      await settled(tab);
      expect(await ready.getByText(UI.en.addNow).count()).toBe(1);
      api.accounts = api.accounts.filter(({ name }) => name !== "Harbour scale");
      await comeBackTo(tab);
      await opened.getByText(DELETED.en.title).waitFor();
      expect(await opened.getByText(UI.en.addNow).count()).toBe(0);
      expect(await opened.getByText(tokenOf(2)).count()).toBe(1);
      await clean(tab, "deleted-key-in-sight-1440-en");
      await opened.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
    });
  });

  /** So many accounts that a new one stands on a page of the list that was not read. */
  const fullPage = () => Array.from({ length: 50 }, (_, index) => account(index + 100, `Sensor ${index + 1}`, { access: "owner" }));
  const createKey = async (tab: Page) => {
    const create = await startNew(tab);
    await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    await create.getByRole("radio", { name: "Everything I may do" }).check();
    await create.getByRole("button", { name: "Create", exact: true }).click();
    await dialog(tab, "Harbour scale is ready").getByText("Can start right away").waitFor();
    await settled(tab);
  };
  const harbourScale = (api: Server) => api.accounts.find(({ name }) => name === "Harbour scale")!;

  describe.each([
    ["in the list", usual, 1],
    ["on a page of the list that was not read", fullPage, 0],
  ] as const)("a new key of an account %s", (_, accounts, rows) => {
    test.each<[string, Partial<PersonServiceAccount>, string]>([
      ["is deleted", { key: null }, "This key no longer works"],
      ["is replaced", { key: key(77, null) }, "This key no longer works"],
      ["ends", { key: key(101, "2027-03-10T09:59:00.000Z", null, "expired") }, "This key no longer works"],
      ["stops with its account", { status: "disabled", key: key(101, null, null, "account_disabled") }, "An administrator has disabled"],
    ])("that %s elsewhere stays in sight, and the dialog no longer says that it works", async (_, change, says) => {
      const api = new Server(accounts());
      await withPage(api, {}, async (tab) => {
        await createKey(tab);
        if (rows) await row(tab, "Harbour scale").waitFor();
        await comeBackTo(tab);
        await settled(tab);
        expect(await row(tab, "Harbour scale").count()).toBe(rows);
        expect(await dialog(tab, "Harbour scale is ready").getByText("Can start right away").count()).toBe(1);

        api.change(harbourScale(api).id, change);
        await comeBackTo(tab);
        const over = dialog(tab, "Service account");
        await over.getByText(says, { exact: false }).waitFor();
        expect(await over.getByText("Can start right away").count()).toBe(0);
        expect(await over.getByText(tokenOf(1)).count()).toBe(1);
        if (change.key === null) {
          if (rows) await clean(tab, "key-over-1440-en");
          // Nobody has copied it, and there is nothing left to lose.
          await over.getByRole("button", { name: "Done" }).click();
          await allClosed(tab);
        }
      });
    });
  });

  test("a new key of an account that somebody deletes on a page of the list that was not read stays, and the dialog says so", async () => {
    const api = new Server(fullPage());
    await withPage(api, {}, async (tab) => {
      await createKey(tab);
      api.accounts = api.accounts.filter(({ name }) => name !== "Harbour scale");
      await comeBackTo(tab);
      const opened = dialog(tab, "Service account");
      await opened.getByText(DELETED.en.title).waitFor();
      expect(await opened.getByText("Can start right away").count()).toBe(0);
      expect(await opened.getByText(tokenOf(1)).count()).toBe(1);
    });
  });

  test.each([
    ["on a page of the list that cannot be read", fullPage, "100"],
    ["in a list that cannot be read", usual, "50"],
  ] as const)("%s says that it may be out of date, and can be tried again", async (_, accounts, size) => {
    const api = new Server(accounts());
    await withPage(api, {}, async (tab) => {
      await createKey(tab);
      api.refuse = (method, _, search) => (method === "GET" && search.get("per_page") === size ? { status: 502, html: true } : undefined);
      api.change(harbourScale(api).id, { key: null });
      await comeBackTo(tab);
      const opened = tab.getByRole("dialog");
      await opened.getByText("This service account may be out of date").waitFor();
      await clean(tab, `account-stale-${size}-1440-en`);
      expect(await opened.getByText(tokenOf(1)).count()).toBe(1);
      expect(await opened.getByText("Can start right away").count()).toBe(0);
      api.refuse = undefined;
      await opened.getByRole("button", { name: "Try again" }).press("Enter");
      await opened.getByText("This key no longer works").waitFor();
      expect(await opened.getByText("This service account may be out of date").count()).toBe(0);
      expect(await holdsFocus(opened)).toBe(true);
    });
  });

  test("a key that took the place of another one and was deleted elsewhere says so before the person goes back", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab) => {
      const opened = await openAccount(tab, "Website form");
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace" }).click();
      const fresh = dialog(tab, "New API key");
      await fresh.getByText(tokenOf(1)).waitFor();
      await settled(tab);
      api.change(uuid(1), { key: null });
      await comeBackTo(tab);
      await fresh.getByText("This key no longer works").waitFor();
      await fresh.getByRole("button", { name: "Done" }).click();
      await opened.getByText("No API key").waitFor();
    });
  });

  for (const [locale, width, tomorrow, today] of [
    ["en", 1440, "Key until Mar 11, 2027|Ends tomorrow", "Key until Mar 10, 2027|Ends today"],
    ["de", 390, "Schlüssel bis 11. März 2027|Läuft morgen ab", "Schlüssel bis 10. März 2027|Läuft heute ab"],
  ] as const)
    test(`${width}-${locale}: the mark of a key counts the days that its date shows`, async () => {
      const api = new Server([
        account(1, "Night import", { key: key(1, "2027-03-10T23:15:00.000Z") }),
        account(2, "Evening import", { key: key(2, "2027-03-10T22:45:00.000Z") }),
      ]);
      await withPage(api, { locale, width }, async (tab) => {
        for (const [name, says] of [
          ["Night import", tomorrow],
          ["Evening import", today],
        ] as const)
          for (const part of says.split("|")) expect((await row(tab, name).innerText()).replace(/\s+/g, " ")).toContain(part);
        await clean(tab, `ends-soon-${width}-${locale}`);
      });
    });

  test("works with the keyboard alone, and the focus comes back to its row", async () => {
    await withPage(new Server(usual()), {}, async (tab) => {
      const first = row(tab, "Website form").getByRole("button").first();
      await first.focus();
      await tab.keyboard.press("Enter");
      await dialog(tab, "Service account").waitFor();
      await tab.keyboard.press("Escape");
      await allClosed(tab);
      await settled(tab);
      expect(await tab.evaluate(() => document.activeElement?.closest(".k2-row")?.textContent)).toContain("Website form");
    });
  });
});

test("120 accounts: the list goes on from one group to the next, each account once", async () => {
  const api = new Server(
    Array.from({ length: 120 }, (_, index) => account(index + 1, `Sensor ${index + 1}`, { access: index < 70 ? "own" : "owner" })),
  );
  await withPage(api, {}, async (tab) => {
    expect(await tab.getByText(UI.en.groups[1]!, { exact: true }).count()).toBe(0);
    const last = row(tab, "Sensor 120");
    for (let turn = 0; turn < 60 && (await last.count()) === 0; turn++) {
      await tab.mouse.move(900, 600);
      await tab.mouse.wheel(0, 900);
      await settled(tab);
    }
    expect(await last.count()).toBe(1);
    expect(await tab.getByText(UI.en.groups[1]!, { exact: true }).count()).toBe(1);
    expect(api.requests).toHaveLength(2);
  });
});

test("one failure of the list has one message and one way to try again", async () => {
  const api = new Server(Array.from({ length: 120 }, (_, index) => account(index + 1, `Sensor ${index + 1}`)));
  await withPage(api, {}, async (tab) => {
    const [stale, more] = [tab.getByText("The list may be out of date"), tab.getByText("Couldn't load more entries")];
    const fail = (method: string) => (method === "GET" ? ({ status: 502, html: true } as const) : undefined);
    api.refuse = fail;
    for (let turn = 0; turn < 60 && (await more.count()) === 0; turn++) {
      await tab.mouse.move(900, 600);
      await tab.mouse.wheel(0, 900);
      await settled(tab);
    }
    expect([await stale.count(), await more.count(), await retries(tab).count()]).toEqual([0, 1, 1]);

    // The list itself is read again, because somebody looks at an account, and that fails too.
    await row(tab, "Sensor 50").getByRole("button", { name: "Sensor 50" }).click();
    await stale.waitFor();
    await tab.keyboard.press("Escape");
    await allClosed(tab);
    expect([await stale.count(), await more.count(), await retries(tab).count()]).toEqual([1, 0, 1]);

    api.refuse = undefined;
    await retries(tab).click();
    await stale.waitFor({ state: "detached" });
    await settled(tab);
    expect(await retries(tab).count()).toBe(0);
  });
});

test("a list that cannot be read again says so and can be tried again", async () => {
  const api = new Server(usual());
  await withPage(api, {}, async (tab) => {
    const opened = await openAccount(tab, "Website form");
    await settled(tab);
    api.refuse = (method) => (method === "GET" ? { status: 502, html: true } : undefined);
    await opened.getByRole("textbox", { name: "Name" }).fill("Order form");
    await opened.getByRole("button", { name: "Save" }).click();
    await tab.getByText("The list may be out of date").waitFor();
    api.refuse = undefined;
    await tab.getByRole("button", { name: "Try again" }).press("Enter");
    await row(tab, "Order form").waitFor();
    await tab.getByText("The list may be out of date").waitFor({ state: "detached" });
    expect(await holdsFocus(row(tab, "Order form"))).toBe(true);
  });
});

test("a list that was empty and cannot be read again keeps the focus when it fills", async () => {
  const api = new Server([]);
  await withPage(api, {}, async (tab) => {
    const create = await startNew(tab);
    await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    api.refuse = (method) => (method === "GET" ? { status: 502, html: true } : undefined);
    await create.getByRole("button", { name: "Create", exact: true }).click();
    const ready = tab.getByRole("dialog");
    await ready.getByRole("button", { name: "Copy" }).click();
    await ready.getByRole("button", { name: "Done" }).click();
    await allClosed(tab);
    await tab.getByText("The list may be out of date").waitFor();
    api.refuse = undefined;
    await retries(tab).press("Enter");
    await row(tab, "Harbour scale").waitFor();
    expect(await retries(tab).count()).toBe(0);
    expect(await holdsFocus(row(tab, "Harbour scale"))).toBe(true);
  });
});

describe("how long a key works", () => {
  const choose = async (tab: Page, frame: Locator, option: string) => {
    await frame.getByRole("combobox", { name: "Valid for" }).click();
    await tab.getByRole("option", { name: option, exact: true }).click();
  };
  const start = async (tab: Page, option: string) => {
    const create = await startNew(tab);
    await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    await choose(tab, create, option);
    return create;
  };
  const sent = (api: Server) => api.changes().map(({ body }) => (body as { key: { expiresAt: string } }).key);

  test.each([1440, 390] as const)("%i: the choices of a new key, and a key for a quarter of an hour with its time", async (width) => {
    const api = new Server(usual());
    await withPage(api, { width }, async (tab) => {
      const create = await startNew(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("combobox", { name: "Valid for" }).click();
      await tab.getByRole("option", { name: "Until a day" }).waitFor();
      expect((await tab.getByRole("option").allInnerTexts()).map((text) => text.trim())).toEqual([
        "15 minutes",
        "1 hour",
        "30 days",
        "90 days",
        "1 year",
        "Until a day",
        "No end",
      ]);
      await settled(tab);
      if (shots) await tab.screenshot({ path: join(shots, `validity-choices-page-${width}.png`) });
      await tab.getByRole("option", { name: "15 minutes" }).click();
      await create.getByRole("button", { name: "Create", exact: true }).click();
      // The person lives in Berlin, the device in New York, and the time is the one of the person.
      const ready = dialog(tab, "Harbour scale is ready");
      await ready.getByText("Key until Mar 10, 2027, 11:15").waitFor();
      expect(sent(api)[0]?.expiresAt).toMatch(/^2027-03-10T10:1/);
      await ready.getByRole("button", { name: "Copy" }).click();
      await ready.getByRole("button", { name: "Done" }).click();
      await allClosed(tab);
      expect((await row(tab, "Harbour scale").innerText()).replace(/\s+/g, " ")).toContain("Key until Mar 10, 2027, 11:15");
    });
  });

  test.each([1440, 390] as const)("%i: a day is the day of the person, and a missing or past one is refused", async (width) => {
    const api = new Server(usual());
    await withPage(api, { width }, async (tab) => {
      const create = await start(tab, "Until a day");
      await create.getByRole("radio", { name: "Everything I may do" }).check();
      const day = create.getByRole("textbox", { name: "Expires on" });
      await create.getByText("The key works until the end of the selected day (Europe/Berlin).").waitFor();
      for (const typed of ["", "2027-03-09", "12/31/0001", "0027-03-12"]) {
        await day.fill(typed);
        await day.press("Tab");
        await create.getByRole("button", { name: "Create", exact: true }).click();
        await create.getByRole("alert").getByText("Choose today or a later day.").waitFor();
        expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
      }
      expect(api.changes()).toEqual([]);
      expect(await create.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Harbour scale");
      expect(await create.getByRole("radio", { name: "Everything I may do" }).isChecked()).toBe(true);
      await clean(tab, `validity-day-error-page-${width}`);
      await day.fill("2027-03-12");
      await day.press("Tab");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Harbour scale is ready").waitFor();
      expect(sent(api)).toEqual([{ expiresAt: "2027-03-12T22:59:59.999Z" }]);
    });
  });

  test("390: the whole error of the day is in sight, in German", async () => {
    await withPage(new Server(usual()), { width: 390, locale: "de" }, async (tab) => {
      await tab.getByRole("button", { name: "Neues Dienstkonto" }).click();
      const create = dialog(tab, "Neues Dienstkonto");
      await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
      await create.getByRole("radio", { name: /Alles, was ich darf/ }).check();
      await create.getByRole("combobox", { name: "Gültig" }).click();
      await tab.getByRole("option", { name: "Bis zu einem bestimmten Tag" }).click();
      const day = create.getByRole("textbox", { name: "Läuft ab am" });
      await day.fill("09.03.2027");
      await day.press("Tab");
      await create.getByRole("button", { name: "Erstellen", exact: true }).click();
      const error = create.getByRole("alert");
      await error.waitFor();
      await settled(tab);
      if (shots) await tab.screenshot({ path: join(shots, "validity-day-error-de-page-390.png") });
      // How far the error reaches under the end of what scrolls in the dialog.
      const cut = await error.evaluate((element) => {
        let scroller = element.parentElement;
        while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        return scroller ? element.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom : Number.NaN;
      });
      expect(cut).toBeLessThanOrEqual(0.5);
    });
  });

  /** Creates, is asked to sign in again 20 minutes of the server later, and comes back to the dialog. */
  const throughSignIn = async (api: Server, tab: Page, left: string[], create: Locator) => {
    api.refuse = (method) => (method === "POST" ? { status: 403, code: "REAUTHENTICATE" } : undefined);
    await create.getByRole("button", { name: "Create", exact: true }).click();
    await question(tab).getByRole("button", { name: "Sign in again" }).click();
    await tab.waitForURL("**/auth/login?**");
    api.refuse = undefined;
    api.now = "2027-03-10T10:20:00.000Z";
    api.requests.length = 0;
    await tab.goto(origin + new URL(left[0]!, origin).searchParams.get("redirectTo")!);
    const again = dialog(tab, "New service account");
    await again.waitFor();
    return again;
  };

  test("an hour counts from the creation, also after the person signed in again", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab, left) => {
      const again = await throughSignIn(api, tab, left, await start(tab, "1 hour"));
      await again.getByRole("combobox", { name: "Valid for" }).getByText("1 hour").waitFor();
      await again.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Harbour scale is ready").getByText("Key until Mar 10, 2027, 12:20").waitFor();
      expect(sent(api)[0]?.expiresAt).toMatch(/^2027-03-10T11:2/);
    });
  });

  test.each(["a new account with a key", "a new account without a key", "a replacement"] as const)(
    "a day that is not used does not cost %s the rest after a sign-in",
    async (flow) => {
      const api = new Server(usual());
      await withPage(api, {}, async (tab, left) => {
        const replaces = flow === "a replacement";
        if (replaces) await (await openAccount(tab, "Website form")).getByRole("button", { name: "Replace" }).click();
        const frame = replaces ? dialog(tab, "Replace the API key?") : await startNew(tab);
        if (!replaces) await frame.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
        await choose(tab, frame, "Until a day");
        const day = frame.getByRole("textbox", { name: "Expires on" });
        await day.fill("9999-12-31 +1");
        await day.press("Tab");
        if (flow === "a new account without a key") await frame.getByRole("checkbox", { name: "Create an API key" }).uncheck();
        else await choose(tab, frame, "1 hour");
        api.refuse = (method) => (method === "POST" ? { status: 403, code: "REAUTHENTICATE" } : undefined);
        await frame.getByRole("button", { name: replaces ? "Replace key" : "Create", exact: true }).click();
        await question(tab).getByRole("button", { name: "Sign in again" }).click();
        await tab.waitForURL("**/auth/login?**");
        api.refuse = undefined;
        await tab.goto(origin + new URL(left[0]!, origin).searchParams.get("redirectTo")!);
        const again = dialog(tab, replaces ? "Replace the API key?" : "New service account");
        await again.waitFor();
        if (!replaces) expect(await again.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Harbour scale");
        if (flow === "a new account without a key")
          expect(await again.getByRole("checkbox", { name: "Create an API key" }).isChecked()).toBe(false);
        else await again.getByRole("combobox", { name: "Valid for" }).getByText("1 hour").waitFor();
      });
    },
  );

  test("a press on As before after the old end passed in the open dialog is refused, and the field offers 90 days", async () => {
    const api = new Server([account(1, "Website form", { key: key(1, "2027-03-10T10:10:00.000Z") })]);
    await withPage(api, {}, async (tab) => {
      await (await openAccount(tab, "Website form")).getByRole("button", { name: "Replace" }).click();
      const replace = dialog(tab, "Replace the API key?");
      await replace
        .getByRole("combobox", { name: "Valid for" })
        .getByText(/As before/)
        .waitFor();
      api.now = "2027-03-10T10:10:02.000Z";
      await tab.evaluate(pinPageClock, Date.parse(api.now));
      await replace.getByRole("button", { name: "Replace key" }).click();
      await replace.getByText(/would have ended already/).waitFor();
      await replace.getByRole("combobox", { name: "Valid for" }).getByText("90 days").waitFor();
      const clock = () => tab.evaluate(() => Date.now()); // real clock: flows from the instant pinned above
      const before = await clock();
      await replace.getByRole("button", { name: "Replace key" }).click();
      await dialog(tab, "New API key").waitFor();
      const after = await clock();
      const [refused, stored, ...more] = api.changes().map(({ body }) => body as { expiresAt?: string });
      expect([refused, more]).toEqual([{}, []]);
      // 90 days from the second press, however long the machine took to get there.
      expect(Date.parse(stored?.expiresAt ?? "") - 90 * 86_400_000).toBeWithin(before, after + 1);
    });
  });

  test("a chosen day is still there after the person signed in again", async () => {
    const api = new Server(usual());
    await withPage(api, {}, async (tab, left) => {
      const create = await start(tab, "Until a day");
      await create.getByRole("textbox", { name: "Expires on" }).fill("2027-03-12");
      await create.getByRole("textbox", { name: "Expires on" }).press("Tab");
      const again = await throughSignIn(api, tab, left, create);
      await again.getByRole("combobox", { name: "Valid for" }).getByText("Until a day").waitFor();
      expect(await again.getByRole("textbox", { name: "Expires on" }).inputValue()).toBe("03/12/2027");
      await again.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Harbour scale is ready").waitFor();
      expect(sent(api)).toEqual([{ expiresAt: "2027-03-12T22:59:59.999Z" }]);
    });
  });
});

describe("a sign-in that is too old", () => {
  /** What a reload of this tab finds. */
  const keptInTab = async (tab: Page) => ({
    search: new URL(tab.url()).search,
    draft: await tab.evaluate(() => Object.keys(sessionStorage).some((name) => name.startsWith("k2b:confirm-identity:"))),
  });
  const old = (method: string) => (method === "POST" ? { status: 403, code: "REAUTHENTICATE" } : undefined);
  const fill = async (tab: Page) => {
    const create = await startNew(tab);
    await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
    await create.getByRole("radio", { name: "Everything I may do" }).check();
    await create.locator('[data-k2-part="Select"]').click();
    await tab.getByRole("option", { name: /365|year/i }).click();
    return create;
  };
  const kept = async (tab: Page) => {
    const create = dialog(tab, "New service account");
    await create.waitFor();
    expect(await create.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Harbour scale");
    expect(await create.getByRole("radio", { name: "Everything I may do" }).isChecked()).toBe(true);
    expect(await create.locator('[data-k2-part="Select"]').innerText()).toMatch(/365|year/i);
    return create;
  };

  test("whoever says no is back in the dialog with everything still there", async () => {
    const api = new Server(usual());
    api.refuse = old;
    await withPage(api, {}, async (tab, left) => {
      const create = await fill(tab);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await question(tab).getByText("Confirm that it is you").waitFor();
      await clean(tab, "sign-in-1440-en");
      await question(tab).getByRole("button", { name: "Cancel" }).click();
      await question(tab).waitFor({ state: "detached" });
      await kept(tab);
      expect(left).toEqual([]);
      api.refuse = undefined;
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Harbour scale is ready").waitFor();
    });
  });

  test("after signing in the dialog is there again with what was entered, once", async () => {
    const api = new Server(usual());
    api.refuse = old;
    await withPage(api, {}, async (tab, left) => {
      const create = await fill(tab);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await question(tab).getByRole("button", { name: "Sign in again" }).click();
      await tab.waitForURL("**/auth/login?**");
      const back = new URL(left[0]!, origin).searchParams.get("redirectTo")!;
      expect(back).toBe(`${PAGE}?continue=service-account&reauthenticate=1`);
      api.refuse = undefined;
      await tab.goto(origin + back);
      const again = await kept(tab);
      expect(new URL(tab.url()).search).toBe("");
      await again.getByRole("button", { name: "Create", exact: true }).click();
      await dialog(tab, "Harbour scale is ready").getByRole("button", { name: "Copy" }).click();
      await tab.goto(origin + PAGE);
      await settled(tab);
      expect(await tab.getByRole("dialog").count()).toBe(0);
    });
  });

  test("whoever goes back in the browser instead finds the same dialog", async () => {
    const api = new Server(usual());
    api.refuse = old;
    await withPage(api, {}, async (tab) => {
      const create = await fill(tab);
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await question(tab).getByRole("button", { name: "Sign in again" }).click();
      await tab.waitForURL("**/auth/login?**");
      await tab.goBack();
      await kept(tab);
      expect(new URL(tab.url()).search).toBe("");
    });
  });

  test("a sign-in in another tab, where nothing was kept, says so once", async () => {
    const lost = "What you entered before you signed in is not in this tab: start again here.";
    await withPage(new Server(usual()), {}, async (tab) => {
      await tab.goto(`${origin}${PAGE}?continue=service-account&reauthenticate=1`);
      const said = tab.getByRole("region", { name: "Notifications" }).getByText(lost);
      await said.waitFor();
      expect(await tab.getByRole("dialog").count()).toBe(0);
      // The Back button leads to an address without the sign-in: whoever comes that way has lost nothing.
      await tab.goto(`${origin}${PAGE}?continue=service-account`);
      await settled(tab);
      expect(await said.count()).toBe(0);
      expect(new URL(tab.url()).search).toBe("");
    });
  });

  for (const [locale, width] of [
    ["en", 1440],
    ["de", 390],
  ] as const)
    test(`${width}-${locale}: a tab without room for the draft keeps the form and says what helps`, async () => {
      const api = new Server(usual());
      api.refuse = old;
      const say = {
        en: { name: "Name", again: "Sign in again", noRoom: "This browser tab has no room to keep what you entered." },
        de: { name: "Name", again: "Erneut anmelden", noRoom: "Dieser Browser-Tab hat keinen Platz, um deine Eingaben aufzuheben." },
      }[locale];
      const ui = UI[locale];
      await withPage(api, { locale, width }, async (tab, left) => {
        await fillTab(tab);
        await tab.getByRole("button", { name: ui.add }).click();
        const create = dialog(tab, ui.add);
        await create.getByRole("textbox", { name: say.name }).fill("Print room");
        await create.getByRole("button", { name: ui.create, exact: true }).click();
        await question(tab).getByRole("button", { name: say.again }).click();
        await create.getByText(say.noRoom, { exact: false }).waitFor();
        await clean(tab, `sign-in-no-room-${width}-${locale}`);
        expect(left).toEqual([]);
        expect(new URL(tab.url()).search).toBe("");
        expect(await create.getByRole("textbox", { name: say.name }).inputValue()).toBe("Print room");
        // Signed in again in another tab.
        api.refuse = undefined;
        await create.getByRole("button", { name: ui.create, exact: true }).click();
        await tab.getByRole("dialog", { name: ui.ready }).waitFor();
      });
    });

  test("a tab with room for everything but the robot keeps both on the page; a known account needs no room for its robot", async () => {
    const api = new Server(usual());
    api.refuse = old;
    await withPage(api, {}, async (tab, left) => {
      await tab.evaluate(() => {
        const store = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (value.includes('"picture"')) throw new DOMException("Full", "QuotaExceededError");
          store.call(this, name, value);
        };
      });
      const create = await startNew(tab);
      await create.getByRole("textbox", { name: "Name" }).fill("Print room");
      const robot = await create.locator(".k2-canvas img, img").first().getAttribute("src");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await question(tab).getByRole("button", { name: "Sign in again" }).click();
      await create.getByText("This browser tab has no room to keep what you entered.", { exact: false }).waitFor();
      expect(await create.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Print room");
      expect(await create.locator(".k2-canvas img, img").first().getAttribute("src")).toBe(robot);
      expect(left).toEqual([]);
      await tab.keyboard.press("Escape");
      await question(tab).getByRole("button", { name: "Discard" }).click();
      await allClosed(tab);

      await (await openAccount(tab, "Website form")).getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace" }).click();
      await question(tab).getByRole("button", { name: "Sign in again" }).click();
      await tab.waitForURL("**/auth/login?**");
    });
  });

  test.each([
    ["typed before the sign-in stays", "Renamed before sign-in"],
    ["left alone follows", null],
  ])("a name %s when an administrator disabled the account meanwhile", async (_, typed) => {
    const api = new Server(usual());
    api.refuse = old;
    await withPage(api, {}, async (tab, left) => {
      const opened = await openAccount(tab, "Home automation");
      if (typed) await opened.getByRole("textbox", { name: "Name" }).fill(typed);
      await opened.getByRole("button", { name: "Replace" }).click();
      await dialog(tab, "Replace the API key?").getByRole("button", { name: "Replace" }).click();
      await question(tab).getByRole("button", { name: "Sign in again" }).click();
      await tab.waitForURL("**/auth/login?**");
      api.refuse = undefined;
      api.change(uuid(5), { name: "House", status: "disabled", key: key(5, null, null, "account_disabled") });
      await tab.goto(origin + new URL(left[0]!, origin).searchParams.get("redirectTo")!);
      await opened.getByText(UI.en.disabled, { exact: false }).waitFor();
      await settled(tab);
      expect(await opened.getByRole("textbox", { name: "Name" }).inputValue()).toBe(typed ?? "House");
      expect(await opened.getByRole("button", { name: "Replace" }).count()).toBe(0);
      if (!typed) return;
      await opened.getByRole("button", { name: "Save" }).click();
      await allClosed(tab);
      await row(tab, typed).waitFor();
      expect(api.changes().at(-1)).toEqual({ method: "PATCH", path: `${PATH}/${uuid(5)}`, body: { name: typed } });
    });
  });

  test("a new key for a known account goes on where it was, and nothing opens for another person", async () => {
    const api = new Server(usual());
    api.refuse = old;
    await withPage(api, {}, async (tab, left) => {
      const opened = await openAccount(tab, "Home automation");
      const replace = dialog(tab, "Replace the API key?");
      const leave = async () => {
        await replace.getByRole("button", { name: "Replace" }).click();
        await question(tab).getByRole("button", { name: "Sign in again" }).click();
        await tab.waitForURL("**/auth/login?**");
        return origin + new URL(left.at(-1)!, origin).searchParams.get("redirectTo")!;
      };
      await opened.getByRole("button", { name: "Replace" }).click();
      await tab.goto(await leave());
      await replace.getByText(UI.en.opens).waitFor();

      const back = await leave();
      await tab.evaluate(() => {
        for (const [name, value] of Object.entries(sessionStorage))
          sessionStorage.setItem(name, value.replace(/"personId":"[^"]*"/, '"personId":"somebody-else"'));
      });
      await tab.goto(back);
      await settled(tab);
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(await keptInTab(tab)).toEqual({ search: "", draft: false });
    });
  });

  describe("for an account on a later page of the list", () => {
    const isSecond = (search: URLSearchParams) => search.get("page") === "2";
    /** Back from the sign-in for a new key of one of 120 accounts, with the second page of the search on its way. */
    const comeBack = async (api: Server, tab: Page, id = 110) => {
      const arrives = Promise.withResolvers<void>();
      api.hold = arrives.promise;
      const reached = Promise.withResolvers<void>();
      api.holds = (search) => {
        if (isSecond(search)) reached.resolve();
        return isSecond(search);
      };
      const draft = {
        personId: person.id,
        accountId: uuid(id),
        name: "Hall sensor",
        access: "owner",
        withKey: true,
        wanted: { validity: "keep", endless: false },
      };
      await tab.evaluate((kept) => sessionStorage.setItem("k2b:confirm-identity:continue=service-account", kept), JSON.stringify(draft));
      await tab.goto(`${origin}${PAGE}?continue=service-account&reauthenticate=1`);
      await reached.promise;
      // Only this one request waits.
      api.hold = undefined;
      api.holds = undefined;
      return arrives.resolve;
    };
    const many = () =>
      new Server(
        Array.from({ length: 120 }, (_, index) => account(index + 1, `Sensor ${index + 1}`, { access: index < 70 ? "own" : "owner" })),
      );
    const replace = (tab: Page) => dialog(tab, "Replace the API key?");
    const dropped = (tab: Page) =>
      tab
        .getByRole("region", { name: "Notifications" })
        .getByText("The service account you signed in for got no new key: open it to start again.")
        .waitFor();

    test("it goes on once the page is there", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        const arrive = await comeBack(api, tab);
        await settled(tab);
        expect(await tab.getByRole("dialog").count()).toBe(0);
        arrive();
        await replace(tab).getByText(UI.en.opens).waitFor();
        // Looking for the account brings no rows to the list: the second group starts on a later page.
        const group = (name = "") => tab.locator("#root").getByText(name, { exact: true });
        expect(await group(UI.en.groups[0]).count()).toBe(1);
        expect(await group(UI.en.groups[1]).count()).toBe(0);
        await replace(tab).getByRole("button", { name: "Replace" }).click();
        await dialog(tab, /New API key/).waitFor();
        expect(api.changes().map(({ path }) => path)).toEqual([`${PATH}/${uuid(110)}/keys/${uuid(1010)}/replace`]);
      });
    });

    test("a reload while it waits finds it again, and a reload after it opened opens nothing", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        await comeBack(api, tab);
        await settled(tab);
        expect(await tab.getByRole("dialog").count()).toBe(0);
        await tab.reload();
        await replace(tab).getByRole("button", { name: "Back" }).click();
        expect(await dialog(tab, "Service account").getByRole("textbox", { name: "Name" }).inputValue()).toBe("Hall sensor");
        expect(await keptInTab(tab)).toEqual({ search: "", draft: false });
        await tab.reload();
        await settled(tab);
        expect(await tab.getByRole("dialog").count()).toBe(0);
      });
    });

    test("an account opened meanwhile stays open and usable", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        const arrive = await comeBack(api, tab);
        const opened = await openAccount(tab, "Sensor 3");
        await dropped(tab);
        expect(await keptInTab(tab)).toEqual({ search: "", draft: false });
        // Escape leads from the picture back to the account, which stays open.
        await opened.getByRole("button", { name: "Change robot" }).click();
        await tab.getByRole("dialog").last().getByRole("button", { name: "Random" }).waitFor();
        await tab.keyboard.press("Escape");
        await tab.getByRole("button", { name: "Random" }).waitFor({ state: "detached" });
        await opened.getByRole("textbox", { name: "Name" }).fill("Harbour gate");
        arrive();
        await settled(tab);
        expect(await replace(tab).count()).toBe(0);
        await opened.getByRole("button", { name: "Save" }).click();
        await allClosed(tab);
        await row(tab, "Harbour gate").waitFor();
        await settled(tab);
        expect(await tab.getByRole("dialog").count()).toBe(0);
      });
    });

    test("an account created meanwhile shows its key", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        const arrive = await comeBack(api, tab);
        const create = await startNew(tab);
        await create.getByRole("textbox", { name: "Name" }).fill("Harbour scale");
        await create.getByRole("button", { name: "Create", exact: true }).click();
        const ready = dialog(tab, "Harbour scale is ready");
        await ready.getByText(tokenOf(1)).waitFor();
        arrive();
        await settled(tab);
        await ready.getByRole("button", { name: "Copy" }).click();
        expect(await tab.evaluate(() => Reflect.get(window, "copied"))).toEqual([tokenOf(1)]);
        await ready.getByRole("button", { name: "Done" }).click();
        await allClosed(tab);
      });
    });

    test("what somebody types meanwhile stays when the page arrives", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        const arrive = await comeBack(api, tab);
        const create = await startNew(tab);
        await create.getByRole("textbox", { name: "Name" }).fill("Something typed");
        const answered = tab.waitForResponse((response) => response.url().includes(`${PATH}?page=2`));
        arrive();
        await answered;
        await dropped(tab);
        await settled(tab);
        expect(await replace(tab).count()).toBe(0);
        expect(await create.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Something typed");
      });
    });

    test("a page that cannot be read makes the draft wait, and it goes on when the list loads", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        api.refuse = (_, __, search) => (isSecond(search) ? { status: 502, html: true } : undefined);
        (await comeBack(api, tab))();
        const waits = tab.getByText("What you entered before you signed in is still here. “Try again” opens it.");
        await waits.waitFor();
        await settled(tab);
        // It fails once more, and asks nothing by itself. One message says so, with one way to go on.
        expect(api.requests).toHaveLength(2);
        expect(await retries(tab).count()).toBe(1);
        expect(await tab.getByText("Couldn't load more entries").count()).toBe(0);
        const refused = tab.waitForResponse((answer) => answer.status() === 502);
        await retries(tab).click();
        await refused;
        await waits.waitFor();
        await settled(tab);
        expect(api.requests).toHaveLength(4);
        expect(await tab.getByRole("dialog").count()).toBe(0);

        api.refuse = undefined;
        expect(await retries(tab).count()).toBe(1);
        await retries(tab).click();
        await replace(tab).getByRole("button", { name: "Back" }).click();
        expect(await dialog(tab, "Service account").getByRole("textbox", { name: "Name" }).inputValue()).toBe("Hall sensor");
      });
    });

    test("an account that is gone ends it with a message", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        api.accounts = api.accounts.filter(({ id }) => id !== uuid(110));
        (await comeBack(api, tab))();
        await tab.getByRole("region", { name: "Notifications" }).getByText("no longer exists").waitFor();
        expect(await keptInTab(tab)).toEqual({ search: "", draft: false });
        // Both pages, and then the account itself.
        expect(api.requests).toHaveLength(3);
        await openAccount(tab, "Sensor 3");
      });
    });

    test("an account that moved to a page that was read before still gets its key", async () => {
      const api = many();
      await withPage(api, {}, async (tab) => {
        const arrive = await comeBack(api, tab, 101);
        // The first page has accounts 1 to 100. Without the first one, account 101 stands there and on no later page.
        api.accounts = api.accounts.slice(1);
        arrive();
        await replace(tab).getByRole("button", { name: "Replace" }).click();
        await dialog(tab, /New API key/).waitFor();
        expect(api.changes().map(({ path }) => path)).toEqual([`${PATH}/${uuid(101)}/keys/${uuid(1001)}/replace`]);
      });
    });
  });
});
