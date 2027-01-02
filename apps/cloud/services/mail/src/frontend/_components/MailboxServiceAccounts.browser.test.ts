import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { robotAvatarFromSeed } from "@k2b/cloud/contracts/avatar";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import { visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Page, Route } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { context as mailboxContext, mailboxId, now } from "./mailbox-settings.test-fixture";

// "Service accounts" and "Access" in the settings of a mailbox show the same entries, so they run together in a real
// browser against a small mailbox of this file. Invented names only.
setDefaultTimeout(60_000);
const root = resolve(import.meta.dir, "../../../../../../..");
const ui = resolve(root, "packages/ui");
const origin = "https://cloud.example.test";
const NOW = Date.parse("2026-08-11T10:00:00Z");
/** With a folder here the settings are also saved as pictures. */
const shots = process.env.CLOUD_MAIL_SETTINGS_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "MailFolderSettings.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-mailbox-service-accounts-test",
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
const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(root, "packages/cloud")))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let harness: string;
let css: string;
beforeAll(async () => {
  const [script, cloudCss, mailCss, started] = await Promise.all([
    buildHarness(),
    buildCss(resolve(root, "packages/cloud/src/styles/global.css")),
    buildCss(resolve(import.meta.dir, "../../styles/app.css")),
    launchBrowser(),
  ]);
  harness = script;
  css = readFileSync(new URL(import.meta.resolve("@k2b/ui/v2.css")), "utf8") + cloudCss + mailCss;
  browser = started;
  if (shots) mkdirSync(shots, { recursive: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Level = "read" | "write" | "admin";
const uuid = (id: number) => `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const serviceAccount = (id: number, name: string, more: object = {}) => ({
  id: uuid(id),
  name,
  avatarHash: null,
  status: "active",
  key: {
    id: uuid(900 + id),
    state: "active",
    createdAt: "2026-06-01T08:00:00Z",
    expiresAt: "2027-06-30T10:00:00Z",
    lastUsedAt: "2026-08-11T07:40:00Z",
  } as object | null,
  managedBy: null as object | null,
  createdAt: "2026-06-01T08:00:00Z",
  ...more,
});
const entry = (principal: AccessEntry["principal"], displayName: string, permission: Level, more: object = {}) => ({
  id: `entry-${displayName.replaceAll(" ", "-")}`,
  principal,
  displayName,
  permission,
  createdAt: now,
  ...more,
});
const FORM = "Order form";
const REPORT = "Weekly report";
const CODE = "Mailbox Code";

/** The answers of Mail and of the routes that Cloud adds to it, as far as the settings can tell. */
class Mailbox {
  accounts = [
    serviceAccount(1, FORM),
    serviceAccount(2, REPORT),
    serviceAccount(3, CODE, {
      key: null,
      managedBy: { appId: "core", for: { type: "core.code", id: "code-1" }, lastRunAt: "2026-08-10T14:02:00Z" },
    }),
  ];
  entries: ReturnType<typeof entry>[] = [
    entry({ type: "user", userId: uuid(51) }, "Mia Hoffmann", "admin"),
    this.of(1, FORM, "write"),
    this.of(2, REPORT, "read", { scope: "assigned" }),
    this.of(3, CODE, "write", { serviceAccountOwner: "code" }),
    // An account of a person who may no longer manage the access here.
    entry({ type: "service_account", serviceAccountId: uuid(61) }, "Night import", "write", {
      serviceAccountOwner: "organization",
      atRest: true,
    }),
  ];
  /** Answers the next readings of the access with a failure. */
  accessFails = false;
  /** Stores the next change of the access and fails every reading after it. */
  accessFailsAfterChange = false;
  /** Holds the answers of the overview back. Each one says what was stored when it was asked for. */
  overviewHeld: Promise<void> | undefined;
  requests: string[] = [];
  constructor(readonly permission: Level = "admin") {}

  private of(id: number, name: string, level: Level, more: object = {}) {
    return entry({ type: "service_account", serviceAccountId: uuid(id) }, name, level, { serviceAccountOwner: "object", ...more });
  }
  private entryOf(id: string) {
    return this.entries.find(({ principal }) => principal.type === "service_account" && principal.serviceAccountId === id);
  }
  private shown(account: (typeof this.accounts)[number]) {
    return { ...account, level: this.entryOf(account.id)?.permission ?? null };
  }

  async answer(route: Route) {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : undefined;
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    this.requests.push(`${method} ${pathname}`);
    const face = /^\/api\/accounts\/users\/([^/]+)\/avatar/u.exec(pathname)?.[1];
    if (face) return route.fulfill({ contentType: "image/svg+xml", body: renderAvatarSvg(robotAvatarFromSeed(face)) });
    if (pathname.endsWith("/service-accounts") && pathname.startsWith("/api/resources/types/"))
      return json({ path: "/api/mail/_cloud/service-accounts/mailbox", levels: ["read", "write", "admin"] });
    const own = `/api/mail/_cloud/service-accounts/mailbox/${mailboxId}`;
    if (pathname === own && method === "GET") {
      const items = this.accounts.map((account) => this.shown(account));
      return json({ items, pagination: { page: 1, per_page: 100, total: items.length, total_pages: 1, has_next: false } });
    }
    if (pathname === own) {
      const made = serviceAccount(10 + this.accounts.length, body.name);
      this.accounts.push(made);
      this.entries.push(this.of(10 + this.accounts.length - 1, body.name, body.level));
      return json(
        { account: this.shown(made), key: { id: uuid(990), expiresAt: "2026-11-09T10:00:00Z", token: `cld_${"a1b2c3d4".repeat(11)}` } },
        201,
      );
    }
    if (pathname.startsWith(`${own}/`)) {
      const id = pathname.slice(own.length + 1);
      const account = this.accounts.find((known) => known.id === id);
      const access = this.entryOf(id);
      if (!account || !access) return json({ message: "Not found" }, 404);
      if (method === "PATCH") {
        if (body.name) account.name = access.displayName = body.name;
        // As in Mail: "Manage" takes the entry to the whole mailbox, and any other level leaves its limit alone.
        if (body.level === "admin") Reflect.deleteProperty(access, "scope");
        if (body.level) access.permission = body.level;
        return json(this.shown(account));
      }
      this.accounts = this.accounts.filter((known) => known !== account);
      this.entries = this.entries.filter((known) => known !== access);
      return json({ deleted: true });
    }
    if (pathname.endsWith("/settings-context")) {
      const context = mailboxContext(this.permission);
      if (context.admin)
        Object.assign(context.admin, {
          accessEntries: this.entries,
          messageCount: 4812,
          code: { exists: true, automations: 2, access: [] },
        });
      return json(context);
    }
    if (pathname.endsWith("/details")) {
      const details = structuredClone({
        access: this.permission === "admin" ? this.entries : this.entries.slice(0, 1),
        hiddenAccessCount: 0,
        account: { email: "info@example.test", server: "imap.example.test" },
        lastSyncAt: now,
        permission: this.permission,
      });
      await this.overviewHeld;
      return json(details);
    }
    if (pathname.endsWith("/access")) return this.accessFails ? json({ message: "Unavailable" }, 503) : json(this.entries);
    const changed = this.entries.find((known) => pathname.endsWith(`/access/${encodeURIComponent(known.id)}`));
    if (changed && method === "PATCH") {
      changed.permission = body.permission;
      if (body.scope === "assigned") Object.assign(changed, { scope: "assigned" });
      else Reflect.deleteProperty(changed, "scope");
      this.accessFails ||= this.accessFailsAfterChange;
      return json(changed);
    }
    if (pathname.endsWith("/folders") || pathname.endsWith("/sender-identities")) return json([]);
    return json({ items: [], pagination: { total: 0, has_next: false } });
  }
}

const views = { 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844 } } as const;
const words = {
  en: { settings: "Mailbox settings", access: "Access", accounts: "Service accounts", remove: "Delete", close: "Close" },
  de: { settings: "Postfacheinstellungen", access: "Zugriff", accounts: "Dienstkonten", remove: "Löschen", close: "Schließen" },
};
type Look = { width?: keyof typeof views; locale?: "en" | "de" };

const withSettings = async (mailbox: Mailbox, { width = 1440, locale = "en" }: Look, run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({
    viewport: views[width],
    isMobile: width === 390,
    hasTouch: width === 390,
    reducedMotion: "reduce",
    timezoneId: "Europe/Berlin",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.addInitScript((at) => {
      const RealDate = Date;
      class PinnedDate extends RealDate {
        constructor(...args: [] | [string | number]) {
          super(args[0] ?? at);
        }
        static override now() {
          return at;
        }
      }
      globalThis.Date = PinnedDate as DateConstructor;
    }, NOW);
    const errors = pageErrors(page);
    await page.route(`${origin}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith("/api/")) return mailbox.answer(route);
      if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
      if (pathname === "/styles.css") return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
      if (pathname.endsWith(".css") || pathname.endsWith(".woff2")) return route.fulfill({ path: resolve(ui, "dist", pathname.slice(1)) });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${locale}" class="light" style="--app-accent:#0f766e"><head><meta charset="utf-8"><title>Mail</title>` +
          '<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/styles.css"></head>' +
          '<body class="k2b-ui k2-ui" style="margin:0"><main id="root"></main><script src="/harness.js"></script></body></html>',
      });
    });
    await page.goto(`${origin}/`);
    await page.evaluate((id) => window.openMailboxSettings(id), mailboxId);
    await page.getByRole("dialog", { name: words[locale].settings }).waitFor();
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const settings = (page: Page) => page.getByRole("dialog", { name: /^(Mailbox settings|Postfacheinstellungen)/ });
const openTab = async (page: Page, label: string) => {
  if ((page.viewportSize()?.width ?? 0) < 1024) await settings(page).getByRole("combobox").first().selectOption({ label });
  else await settings(page).getByRole("tab", { name: label, exact: true }).click();
};
const tabs = async (page: Page) =>
  (page.viewportSize()?.width ?? 0) < 1024
    ? settings(page).getByRole("combobox").first().locator("option").allTextContents()
    : settings(page).getByRole("tab").allTextContents();
/** Waits until the row of this account says `text`, and reads all of it. */
const line = async (page: Page, name: string, text: string) => {
  const row = settings(page).locator(".k2-row:visible").filter({ hasText: name }).filter({ hasText: text });
  await row.first().waitFor();
  return (await row.first().innerText()).replace(/\s+/g, " ");
};
const picture = async (page: Page, name: string) => {
  await settled(page);
  if (shots) await page.screenshot({ path: resolve(shots, `mailbox-accounts-${name}.png`) });
};
/** Nothing wider than the screen, and no violation of WCAG 2.2 AA. */
const clean = async (page: Page) => {
  await settled(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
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
const choose = async (page: Page, name: string, level: string) => {
  await settings(page).getByRole("button", { name }).first().click();
  const account = page.getByRole("dialog", { name: "Service account", exact: true });
  await account.getByRole("radio", { name: level }).check();
  return account;
};

/** The button with the level of one entry under "Access". */
const levelButton = (page: Page, name: string, level: RegExp) =>
  settings(page).locator(".k2-row:visible").filter({ hasText: name }).getByRole("button", { name: level });
const setLevel = async (page: Page, name: string, level: RegExp) => {
  await levelButton(page, name, /^(View|Edit|Manage)/).click();
  await page.getByRole("menuitemradio", { name: level }).click();
};

const looks: Required<Look>[] = [
  { width: 1440, locale: "en" },
  { width: 1440, locale: "de" },
  { width: 390, locale: "en" },
  { width: 390, locale: "de" },
];

describe("the service accounts of a mailbox", () => {
  test.each(looks)("$locale at $width: a manager sees the accounts with the Code and how far each one reaches", async (look) => {
    const german = look.locale === "de";
    const t = words[look.locale];
    await withSettings(new Mailbox(), look, async (page) => {
      await openTab(page, t.accounts);
      expect(await line(page, FORM, german ? "zuletzt" : "last used")).toContain(
        german ? "Darf bearbeiten · Ganzes Postfach · Schlüssel bis" : "Can edit · Whole mailbox · Key until",
      );
      expect(await line(page, REPORT, german ? "zuletzt" : "last used")).toContain(
        german ? "Darf ansehen · Nur zugewiesene Unterhaltungen · Schlüssel" : "Can view · Assigned conversations only · Key",
      );
      expect(await line(page, CODE, "Code ·")).toContain(
        german ? "Ganzes Postfach · Code · zuletzt gestern" : "Whole mailbox · Code · last used yesterday",
      );
      await clean(page);
      // The first part of a panel starts at its top edge.
      const gap = await settings(page)
        .locator(".k2-settings-panel:not([hidden])")
        .evaluate((panel) => {
          const first = [...panel.children].find((part) => part.getBoundingClientRect().height > 0);
          return first ? Number.parseFloat(getComputedStyle(first).marginTop) : null;
        });
      expect(gap).toBe(0);
      await picture(page, `list-${look.locale}-${look.width}`);

      await settings(page).getByRole("button", { name: REPORT }).first().click();
      const account = page.getByRole("dialog", { name: german ? "Dienstkonto" : "Service account", exact: true });
      await account.getByText(german ? "Nur zugewiesene Unterhaltungen" : "Assigned conversations only").waitFor();
      // On a wide screen it stands in the middle of the window from the start, and does not move under the press.
      await settled(page);
      const place = await account.evaluate((dialog) => {
        const { top, bottom } = dialog.getBoundingClientRect();
        return { top, above: top - (window.innerHeight - bottom) };
      });
      if (look.width === 1440) expect(Math.abs(place.above)).toBeLessThanOrEqual(1);
      await account.getByRole("radio", { name: german ? "Verwalten" : "Manage" }).check();
      await settled(page);
      if (look.width === 1440) expect(await account.evaluate((dialog) => dialog.getBoundingClientRect().top)).toBe(place.top);
      await account.getByText(german ? "Ganzes Postfach" : "Whole mailbox", { exact: true }).waitFor();
      await clean(page);
      await picture(page, `manage-${look.locale}-${look.width}`);
    });
  });

  test.each(looks)("$locale at $width: a paused entry says so in the access and in the overview", async (look) => {
    const paused = look.locale === "de" ? "Ruht: Dieser Eintrag gibt gerade keinen Zugriff." : "Paused: this entry gives no access now.";
    await withSettings(new Mailbox(), look, async (page) => {
      await openTab(page, look.locale === "de" ? "Postfach" : "Mailbox");
      await line(page, "Night import", paused);
      await picture(page, `overview-${look.locale}-${look.width}`);
      await openTab(page, words[look.locale].access);
      await line(page, "Night import", paused);
      await picture(page, `access-${look.locale}-${look.width}`);
    });
  });

  test.each(looks)("$locale at $width: the question before deleting names the service accounts", async (look) => {
    const german = look.locale === "de";
    await withSettings(new Mailbox(), look, async (page) => {
      await openTab(page, words[look.locale].remove);
      await settings(page)
        .getByRole("button", { name: german ? "Postfach löschen" : "Delete mailbox" })
        .click();
      await page
        .getByText(german ? "Beim Wiederherstellen kommen sie nicht zurück." : "Restoring the mailbox does not bring them back.")
        .waitFor();
      // One person; the four service accounts are not counted as people.
      await page.getByText(german ? "1 Person oder Gruppe verliert den Zugang" : "1 person or group loses access").waitFor();
      await picture(page, `delete-${look.locale}-${look.width}`);
    });
  });

  test.each([
    ["write", 1440],
    ["read", 390],
  ] as const)("somebody with %s sees no section and asks for no accounts", async (permission, width) => {
    const mailbox = new Mailbox(permission);
    await withSettings(mailbox, { width }, async (page) => {
      await settled(page);
      expect(await tabs(page)).not.toContain(words.en.accounts);
      expect(await tabs(page)).not.toContain(words.en.access);
      expect(mailbox.requests.filter((request) => request.includes("service-accounts"))).toEqual([]);
      await picture(page, `without-${permission}-${width}`);
    });
  });

  test("Manage takes a limited account to the whole mailbox, and going back to Edit does not bring the limit back", async () => {
    const mailbox = new Mailbox();
    await withSettings(mailbox, {}, async (page) => {
      // The access is open already, so it has to follow what happens in the other tab.
      await openTab(page, words.en.access);
      await settings(page)
        .getByRole("button", { name: /^View assigned only/ })
        .waitFor();

      await openTab(page, words.en.accounts);
      const manage = await choose(page, REPORT, "Manage");
      await manage.getByText("Whole mailbox", { exact: true }).waitFor();
      await manage.getByRole("button", { name: "Save", exact: true }).click();
      expect(await line(page, REPORT, "Can manage")).toContain("Can manage · Whole mailbox");

      const edit = await choose(page, REPORT, "Edit");
      await edit.getByText("Whole mailbox").waitFor();
      expect(await visibleCount(edit.getByText(/assigned conversations only/i))).toBe(0);
      await edit.getByRole("button", { name: "Save", exact: true }).click();
      expect(await line(page, REPORT, "Can edit")).toContain("Can edit · Whole mailbox");
      await picture(page, "after-manage-1440");

      await openTab(page, words.en.access);
      await settings(page)
        .getByRole("button", { name: /assigned only/ })
        .waitFor({ state: "detached" });
      expect(mailbox.entries.find(({ displayName }) => displayName === REPORT)).toMatchObject({ permission: "write" });
      expect(mailbox.entries.find(({ displayName }) => displayName === REPORT)).not.toHaveProperty("scope");
    });
  });

  test("a level that leaves the limit alone keeps saying that it means assigned conversations only", async () => {
    await withSettings(new Mailbox(), {}, async (page) => {
      await openTab(page, words.en.accounts);
      const edit = await choose(page, REPORT, "Edit");
      await edit.getByText("Assigned conversations only").waitFor();
      await edit.getByRole("button", { name: "Save", exact: true }).click();
      expect(await line(page, REPORT, "Can edit")).toContain("Can edit · Assigned conversations only");
    });
  });

  test("a change in the access shows at the service accounts, and a deleted account leaves the access", async () => {
    await withSettings(new Mailbox(), {}, async (page) => {
      await openTab(page, words.en.accounts);
      await line(page, REPORT, "Assigned conversations only");
      await openTab(page, words.en.access);
      await settings(page)
        .getByRole("button", { name: /^View assigned only/ })
        .click();
      await page.getByRole("menuitemradio", { name: /^Edit(?! assigned)/ }).click();
      await settings(page).getByRole("button", { name: "Save", exact: true }).click();
      await settings(page).getByRole("button", { name: "Save", exact: true }).waitFor({ state: "detached" });
      await openTab(page, words.en.accounts);
      expect(await line(page, REPORT, "Whole mailbox")).toContain("Can edit · Whole mailbox");

      await settings(page).getByRole("button", { name: REPORT }).first().click();
      const account = page.getByRole("dialog", { name: "Service account", exact: true });
      await account.getByRole("button", { name: "Delete service account" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: /Delete/ })
        .click();
      await settings(page).getByRole("button", { name: REPORT }).waitFor({ state: "detached" });
      await openTab(page, words.en.access);
      await line(page, "Mia Hoffmann", "Mia Hoffmann");
      await settings(page).locator(".k2-row").filter({ hasText: REPORT }).waitFor({ state: "detached" });
    });
  });

  test.each([
    ["en", "last used", "The access could not be loaded.", "Your change may be saved", "Retry"],
    ["de", "zuletzt", "Der Zugriff konnte nicht geladen werden.", "Deine Änderung ist vielleicht gespeichert", "Erneut versuchen"],
  ] as const)(
    "%s: an access that cannot be read without a change says nothing about a change",
    async (locale, used, text, change, retry) => {
      const mailbox = new Mailbox();
      mailbox.accessFails = true;
      await withSettings(mailbox, { locale }, async (page) => {
        await openTab(page, words[locale].accounts);
        const whole = locale === "de" ? "Ganzes Postfach" : "Whole mailbox";
        expect(await line(page, FORM, used)).not.toContain(whole);
        await settings(page).getByText(text, { exact: false }).waitFor();
        expect(await visibleCount(settings(page).getByText(change, { exact: false }))).toBe(0);
        const again = settings(page).getByRole("button", { name: retry });
        mailbox.accessFails = false;
        await again.click();
        await line(page, FORM, whole);
        await again.waitFor({ state: "detached" });
      });
    },
  );

  test("when the access cannot be read after a change, the section says so and never shows the old limit", async () => {
    const mailbox = new Mailbox();
    await withSettings(mailbox, {}, async (page) => {
      await openTab(page, words.en.accounts);
      await line(page, REPORT, "Assigned conversations only");
      mailbox.accessFails = true;
      const manage = await choose(page, REPORT, "Manage");
      await manage.getByRole("button", { name: "Save", exact: true }).click();
      expect(await line(page, REPORT, "Can manage")).toContain("Can manage · Whole mailbox");
      // What the other accounts reach is not known now, so nothing is said about it.
      expect(await line(page, FORM, "Can edit")).not.toContain("Whole mailbox");
      const again = settings(page).getByRole("button", { name: "Retry" });
      await again.waitFor();
      await settings(page).getByText("Your change may be saved, but the access could not be loaded again.", { exact: false }).waitFor();
      await picture(page, "access-not-read-1440");
      // The access shows the same entries, so it says the same.
      await openTab(page, words.en.access);
      await again.waitFor();
      await openTab(page, words.en.accounts);
      mailbox.accessFails = false;
      await again.click();
      expect(await line(page, FORM, "Whole mailbox")).toContain("Can edit · Whole mailbox");
      await again.waitFor({ state: "detached" });
    });
  });

  test("a new limit is never shown as the whole mailbox, also when the access cannot be read after it", async () => {
    const mailbox = new Mailbox();
    mailbox.accessFailsAfterChange = true;
    await withSettings(mailbox, {}, async (page) => {
      await openTab(page, words.en.accounts);
      await line(page, FORM, "Whole mailbox");
      await openTab(page, words.en.access);
      await setLevel(page, FORM, /^Edit assigned/);
      await settings(page).getByRole("button", { name: "Save", exact: true }).click();
      await settings(page).getByRole("button", { name: "Retry" }).waitFor();
      expect(mailbox.entries.find(({ displayName }) => displayName === FORM)).toMatchObject({ scope: "assigned" });

      await openTab(page, words.en.accounts);
      expect(await line(page, FORM, "Can edit")).not.toContain("Whole mailbox");
      const manage = await choose(page, FORM, "Manage");
      await manage.getByText("Whole mailbox", { exact: true }).waitFor();
    });
  });

  test("the overview follows a change in the access and a deleted account", async () => {
    await withSettings(new Mailbox(), {}, async (page) => {
      await openTab(page, "Mailbox");
      await line(page, FORM, "Edit");
      await line(page, REPORT, "View");

      await openTab(page, words.en.access);
      await setLevel(page, FORM, /^View(?! assigned)/);
      await settings(page).getByRole("button", { name: "Save", exact: true }).click();
      await settings(page).getByRole("button", { name: "Save", exact: true }).waitFor({ state: "detached" });
      await openTab(page, "Mailbox");
      await line(page, FORM, "View");

      await openTab(page, words.en.accounts);
      await settings(page).getByRole("button", { name: REPORT }).first().click();
      await page
        .getByRole("dialog", { name: "Service account", exact: true })
        .getByRole("button", { name: "Delete service account" })
        .click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: /Delete/ })
        .click();
      await settings(page).getByRole("button", { name: REPORT }).waitFor({ state: "detached" });
      await openTab(page, "Mailbox");
      await line(page, FORM, "View");
      await settings(page).locator(".k2-row:visible").filter({ hasText: REPORT }).waitFor({ state: "detached" });
    });
  });

  test("discarding in the access shows what was stored meanwhile, here and by somebody else", async () => {
    const mailbox = new Mailbox();
    const importer = "Night import";
    await withSettings(mailbox, {}, async (page) => {
      const discard = settings(page).getByRole("button", { name: "Discard", exact: true });
      await openTab(page, words.en.access);
      await setLevel(page, importer, /^View(?! assigned)/);

      await openTab(page, words.en.accounts);
      const view = await choose(page, FORM, "View");
      await view.getByRole("button", { name: "Save", exact: true }).click();
      await line(page, FORM, "Can view · Whole mailbox");

      await openTab(page, words.en.access);
      await discard.click();
      await discard.waitFor({ state: "detached" });
      await levelButton(page, FORM, /^View/).waitFor();
      await levelButton(page, importer, /^Edit/).waitFor();

      // Somebody else changes the access while a change is open here: saving stops, and discarding shows the new state.
      await setLevel(page, importer, /^View(?! assigned)/);
      for (const entry of mailbox.entries) if (entry.displayName === FORM) entry.permission = "admin";
      await settings(page).getByRole("button", { name: "Save", exact: true }).click();
      await settings(page).getByRole("alert").waitFor();
      await discard.click();
      await levelButton(page, FORM, /^Manage/).waitFor();
      await levelButton(page, importer, /^Edit/).waitFor();
      expect(mailbox.requests.filter((request) => request.startsWith("PATCH") && request.includes("/access/"))).toEqual([]);
    });
  });

  test("a limit that somebody else sets or ends shows with the account, also for the Code", async () => {
    const mailbox = new Mailbox();
    await withSettings(mailbox, {}, async (page) => {
      await openTab(page, words.en.accounts);
      await line(page, REPORT, "Assigned conversations only");
      await line(page, CODE, "Whole mailbox");
      for (const entry of mailbox.entries) {
        if (entry.displayName === REPORT) Reflect.deleteProperty(entry, "scope");
        if (entry.displayName === CODE) Object.assign(entry, { scope: "assigned" });
      }
      const account = page.getByRole("dialog", { name: "Service account", exact: true });
      await settings(page).getByRole("button", { name: REPORT }).first().click();
      await account.getByText("Whole mailbox", { exact: true }).waitFor();
      expect(await visibleCount(account.getByText("Assigned conversations only"))).toBe(0);
      await page.keyboard.press("Escape");
      await account.waitFor({ state: "detached" });
      await line(page, REPORT, "Whole mailbox");
      await settings(page).getByRole("button", { name: CODE }).first().click();
      await account.getByText("Assigned conversations only").waitFor();
    });
  });

  test("after a save that stopped, the accounts and the overview show the change of somebody else too", async () => {
    const mailbox = new Mailbox();
    await withSettings(mailbox, {}, async (page) => {
      await openTab(page, words.en.accounts);
      await line(page, FORM, "Can edit");
      await openTab(page, "Mailbox");
      await line(page, FORM, "Edit");

      await openTab(page, words.en.access);
      await setLevel(page, "Night import", /^View(?! assigned)/);
      for (const entry of mailbox.entries) if (entry.displayName === FORM) entry.permission = "admin";
      await settings(page).getByRole("button", { name: "Save", exact: true }).click();
      await settings(page).getByRole("alert").waitFor();
      await settings(page).getByRole("button", { name: "Discard", exact: true }).click();
      await levelButton(page, FORM, /^Manage/).waitFor();

      await openTab(page, words.en.accounts);
      await line(page, FORM, "Can manage");
      await openTab(page, "Mailbox");
      await line(page, FORM, "Manage");
    });
  });

  test("the overview ends with the second of two quick changes", async () => {
    const mailbox = new Mailbox();
    await withSettings(mailbox, {}, async (page) => {
      await openTab(page, "Mailbox");
      await line(page, FORM, "Edit");
      await openTab(page, words.en.accounts);
      await line(page, FORM, "Can edit");
      const asked = () => mailbox.requests.filter((request) => request.endsWith("/details")).length;
      await settled(page);
      const before = asked();
      const held = Promise.withResolvers<void>();
      mailbox.overviewHeld = held.promise;
      for (const [level, text] of [
        ["View", "Can view"],
        ["Manage", "Can manage"],
      ] as const) {
        const account = await choose(page, FORM, level);
        await account.getByRole("button", { name: "Save", exact: true }).click();
        await line(page, FORM, text);
      }
      // The overview still waits for the answer that it asked for before the second change.
      expect(asked()).toBe(before + 1);
      mailbox.overviewHeld = undefined;
      held.resolve();
      await openTab(page, "Mailbox");
      await line(page, FORM, "Manage");
    });
  });
});
