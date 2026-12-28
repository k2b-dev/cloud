import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { statePlaces } from "../../test/state-place";
import type { ActivityPage } from "../activity-contracts";
import {
  historyActivity,
  historyBase,
  historyBulk,
  historyChain,
  historyFile,
  historyInspectorSource,
  historyMove,
  historyNow,
  historyPage,
  historySearch,
  historyVersions,
  networkCounts,
  networkShare,
  olderActivityPage,
  type VersionAccess,
  versionContext,
} from "./History.browser-fixtures";

// A complete item timeline with older rows, using the real FileInspector / ItemHistory path.
const inspectorHistory = historyPage(
  Array.from({ length: 6 }, (_, index) => ({
    ...historyMove,
    id: `20000000-0000-4000-8000-00000000000${index + 1}`,
    action: "file.upload" as const,
    time: `2026-10-${20 - index}T09:00:00.000Z`,
    startedAt: `2026-10-${20 - index}T09:00:00.000Z`,
    finishedAt: `2026-10-${20 - index}T09:00:00.000Z`,
    before: { visibility: "hidden" as const },
    after: {
      visibility: "full" as const,
      source: "snapshot" as const,
      name: historyFile.name,
      path: `groups/vertrieb/${historyFile.path}`,
      root: "cloud" as const,
      baseId: "10000000-0000-4000-8000-000000000001",
      publicBaseId: historyBase.id,
      relativePath: historyFile.path,
      itemId: "20000000-0000-4000-8000-000000000010",
      directory: false,
      size: historyFile.size,
      revision: index === 0 ? (historyFile.revision ?? null) : null,
    },
  })),
);

const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;
const appCss =
  readFileSync(new URL("../styles/app.css", import.meta.url), "utf8").replace(/^@(import|source|custom-variant)[^\n]*\n/gm, "") +
  ["history.css", "folder.port.css", "details.port.css"]
    .map((sheet) => readFileSync(new URL(`../styles/${sheet}`, import.meta.url), "utf8"))
    .join("");
const buildHarness = async (server = false): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const entry = new URL(server ? "./history-ssr-fixture.ts" : "./history-dom-fixture.ts", import.meta.url).pathname;
  const build = await Bun.build({
    entrypoints: [entry],
    files: {
      [entry]: server
        ? `import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import Fixture from "./History.browser-harness";
export const render = (source, locale) => renderToString(() => createComponent(Fixture, { source, locale }));
`
        : `import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import Fixture from "./History.browser-harness";
const target = document.getElementById("root");
// Cloud islands currently replace their server HTML on mount (the @k2b/ssr mount contract).
target.replaceChildren();
render(() => createComponent(Fixture, { source: location.pathname + location.search, locale: document.documentElement.lang }), target);
document.body.dataset.ready = "true";`,
    },
    target: server ? "node" : "browser",
    format: server ? "esm" : "iife",
    conditions: [server ? "node" : "browser"],
    plugins: [
      {
        name: "solid-files-history-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: server ? "ssr" : "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Files history harness build failed");
  return build.outputs[0]!.text();
};

const temporary = mkdtempSync(join(tmpdir(), "files-history-browser-"));
process.once("exit", () => rmSync(temporary, { recursive: true, force: true }));
const serverModule = join(temporary, "server.mjs");
writeFileSync(serverModule, await buildHarness(true));
const { render: renderHistory }: { render: (source: string, locale: string) => string } = await import(serverModule);
const harness = await buildHarness();
const assets: Record<string, [string, string | Buffer]> = {
  "/harness.js": ["text/javascript", harness],
  "/app.css": ["text/css", appCss],
  "/v2.css": ["text/css", readFileSync(`${ui}dist/v2.css`, "utf8")],
  "/styles.css": ["text/css", readFileSync(`${ui}dist/styles.css`, "utf8")],
  "/tabler.css": ["text/css", readFileSync(`${ui}dist/tabler.css`, "utf8")],
};
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  rmSync(temporary, { recursive: true, force: true });
});
async function open(
  width: number,
  theme: "light" | "dark",
  search = "",
  lang = "de",
  mountInitially = true,
  inspector: boolean | "history" | "paged-history" | "networks" = false,
  touch = false,
  historySize = 6,
  activity: ActivityPage = historyActivity,
  access: VersionAccess = "both",
) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce", hasTouch: touch });
  const tab = await context.newPage();
  await tab.addInitScript((at) => {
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
  }, new Date(historyNow).getTime());
  const errors = pageErrors(tab);
  let fail = false;
  const networkCursors: (string | null)[] = [];
  const { file, directory } = versionContext(access);
  let inspectedFile = file;
  let versions = inspector === true ? historyVersions : [];
  let recoveryFails = false;
  const recoveryRequests: { method: string; path: string; failed: boolean }[] = [];
  let holdContacts = !mountInitially;
  const contacts: (() => void)[] = [];
  const requests: { query: string; fail: boolean }[] = [];
  const releaseContacts = () => {
    holdContacts = false;
    for (const release of contacts.splice(0)) release();
  };
  await tab.route("http://files-history.test/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app/filesv2")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${lang}" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/v2.css"><style>html,body,#root {height:100%;margin:0}${inspector ? "#root {container: k2b-app-area / inline-size; width:min(700px, 100%)}" : ""}</style></head><body class="k2b-ui" data-theme="${theme}"><div id="root" class="k2-ui">${renderHistory(url.pathname + url.search, lang)}</div>${mountInitially ? '<script src="/harness.js"></script>' : ""}</body></html>`,
      });
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname === "/api/filesv2/activity") {
      if (url.searchParams.get("baseId")?.startsWith("freeipa:"))
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ code: "history_unavailable", message: "History unavailable for this area" }),
        });
      if (inspector === "paged-history") {
        if (!url.searchParams.has("cursor"))
          return json({ ...historyPage(inspectorHistory.items.slice(0, 1)), next: "older-history", exhausted: false });
        return fail
          ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable" }) })
          : json(historyPage(inspectorHistory.items.slice(1, historySize)));
      }
      if (inspector) return json(inspector === "history" ? inspectorHistory : historyPage([]));
      requests.push({ query: url.search, fail });
      if (fail)
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "Temporarily unavailable", code: "unavailable" }),
        });
      return json(url.searchParams.has("q") ? historySearch : activity);
    }
    if (url.pathname.endsWith("/move-back")) {
      recoveryRequests.push({ method: route.request().method(), path: url.pathname, failed: recoveryFails });
      return recoveryFails
        ? route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ message: "Recovery temporarily unavailable", code: "unavailable" }),
          })
        : json({
            base: historyBase,
            entry: { name: "Angebote 2025", path: "Angebote 2025", directory: true, size: 0, modified: historyNow },
          });
    }
    if (holdContacts && (url.pathname.endsWith("/chain") || url.pathname.endsWith("/recovery")))
      await new Promise<void>((resolve) => contacts.push(resolve));
    if (url.pathname.endsWith("/chain")) return json(historyChain);
    if (url.pathname.endsWith("/recovery"))
      return json({ oldLocation: { baseId: historyBase.id, path: "" }, trash: null, canMoveBack: true });
    if (url.pathname === "/api/filesv2/bases") return json({ items: [historyBase], issues: [], editor: null });
    if (inspector || activity !== historyActivity) {
      if (url.pathname.endsWith("/entries")) return json({ ...directory, items: [inspectedFile] });
      if (url.pathname.endsWith("/entry"))
        return json({ base: historyBase, entry: inspectedFile, versionRule: { last: 10, days: 30, weeks: 0, months: 12 } });
      if (url.pathname.endsWith("/versions")) return json(versions);
      if (url.pathname.endsWith("/versions/restore-as")) {
        const { name } = route.request().postDataJSON();
        return json({ base: historyBase, entry: { ...inspectedFile, name, path: name } });
      }
      if (url.pathname.endsWith("/versions/restore")) {
        if (fail)
          return route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ code: "version_restore_changed", message: "File changed" }),
          });
        versions = [...versions, { ...historyVersions[0]!, id: "notes-before-restore", created: inspectedFile.modified }];
        inspectedFile = { ...file, revision: "restored", modified: "2026-10-20T12:31:00.000Z" };
        return json({ base: historyBase, entry: inspectedFile });
      }
      if (inspector === "networks") {
        if (url.pathname === "/api/filesv2/shares") return json({ items: [networkShare], next: null });
        if (url.pathname === `/api/filesv2/shares/${networkShare.id}/access`) {
          const cursor = url.searchParams.get("networkAfter");
          networkCursors.push(cursor);
          if (!cursor) return json(networkCounts(0, 50, "198.18.49.0/24"));
          if (fail) return route.fulfill({ status: 503, json: { code: "unavailable", message: "Try again later" } });
          return json(networkCounts(50, 44, null));
        }
      }
      if (url.pathname === "/api/filesv2/shares") return json({ items: [], next: null });
      if (url.pathname.endsWith("/download"))
        return json({ url: "http://files-history.test/notes-content", method: "GET", expires: "2026-10-20T13:00:00.000Z" });
      if (url.pathname === "/notes-content") return route.fulfill({ contentType: "text/plain", body: "Current notes for review" });
    }
    if (url.pathname.endsWith("/recent") || url.pathname.endsWith("/favorites")) return json([]);
    const asset =
      assets[url.pathname] ?? (url.pathname.endsWith(".woff2") ? ["font/woff2", readFileSync(`${ui}dist${url.pathname}`)] : null);
    return asset ? route.fulfill({ contentType: asset[0], body: asset[1] }) : route.fulfill({ status: 404 });
  });
  await tab.goto(
    `http://files-history.test${inspector ? historyInspectorSource + (access === "both" ? "" : "&access=" + access) : `/app/filesv2?view=activity${search ? `&q=${encodeURIComponent(search)}` : ""}`}`,
  );
  await tab.locator(inspector ? ".filesv2-inspector-info" : ".filesv2-history").waitFor({ state: inspector ? "attached" : "visible" });
  if (mountInitially) await tab.waitForFunction(() => document.body.dataset.ready === "true");
  if (inspector) await tab.locator(".filesv2-inspector-info").waitFor();
  await tab.evaluate(() => document.fonts.ready);
  return {
    context,
    tab,
    errors,
    requests,
    recoveryRequests,
    networkCursors,
    releaseContacts,
    mount: async () => {
      await tab.addScriptTag({ url: "http://files-history.test/harness.js" });
      await tab.waitForFunction(() => document.body.dataset.ready === "true");
    },
    fail: (value: boolean) => {
      fail = value;
    },
    failRecovery: (value: boolean) => {
      recoveryFails = value;
    },
  };
}

async function focused(tab: Page, target: Locator) {
  const element = await target.elementHandle({ timeout: 5_000 });
  if (!element) throw new Error(`Missing focus target: ${target}`);
  try {
    await tab.waitForFunction((element) => document.activeElement === element, element, { timeout: 5_000 });
  } finally {
    await element.dispose();
  }
}

/** Reach a named control through real Tab stops; fail after a focus cycle instead of bypassing a keyboard trap. */
async function tabTo(tab: Page, target: Locator) {
  await target.waitFor({ state: "visible" });
  const visited = await tab.evaluateHandle(() => ({ elements: new Set<Element>(), outsideStops: 0 }));
  try {
    while (!(await target.evaluate((element) => element === document.activeElement))) {
      const repeated = await visited.evaluate((seen) => {
        const active = document.activeElement;
        // Tab can cross browser chrome after a focused control was removed. While focus is outside
        // the document, activeElement is body; that is not a repeated in-page focus stop.
        if (!active || active === document.body || active === document.documentElement) return ++seen.outsideStops > 2;
        seen.outsideStops = 0;
        if (seen.elements.has(active)) return true;
        seen.elements.add(active);
        return false;
      });
      if (repeated)
        throw new Error(
          `Keyboard focus cycled without reaching ${target}; active: ${await tab.evaluate(() => document.activeElement?.outerHTML)}`,
        );
      await tab.keyboard.press("Tab");
    }
  } finally {
    await visited.dispose();
  }
}
async function metrics(tab: Page) {
  return tab.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
    return {
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      search: rect(".filesv2-history-search"),
      list: rect(".filesv2-history-list"),
      result: rect(".filesv2-history-result"),
      sidebar: rect('[data-k2-part="Nav"]'),
    };
  });
}

for (const width of [1440, 390])
  test(`a search of the history without a hit, with older entries and after a failure stands in the middle at ${width} px`, async () => {
    const { context, tab, errors } = await open(width, "light");
    let answer: { status?: number; json: unknown } = { json: historyPage([]) };
    await tab.route("**/api/filesv2/activity?**", (route) => route.fulfill(answer));
    const field = tab.getByRole("searchbox", { name: "Aktivität nach Name oder altem Pfad durchsuchen", exact: true });
    const search = async (words: string) => {
      await field.fill(words);
      await field.press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("q") === words);
    };
    const place = async (motif: string, ...words: string[]) => {
      await tab.locator(".k2b-placeholder").filter({ hasText: words[0]! }).waitFor();
      expect(await statePlaces(tab)).toEqual([{ motifs: 1, motif, words, centred: true }]);
    };
    try {
      await search("Entwurf $&");
      await place("search", "Auch die letzten 365 Tage im Verlauf zeigen nichts zu „Entwurf $&“. Du kannst die Suche leeren.");
      answer = { json: { ...historyPage([]), next: "older", exhausted: false } };
      await search("Plan");
      await place("search", "Bisher passt nichts, du kannst aber ältere Einträge laden.");
      answer = { status: 503, json: { code: "unavailable", message: "Temporarily unavailable" } };
      await tab.getByRole("button", { name: "ältere Einträge laden", exact: true }).click();
      await place("error", "Ältere Einträge konnten nicht geladen werden. Erneut versuchen");
      await search("Vertrag");
      await place("error", "Der Verlauf konnte nicht durchsucht werden. Erneut versuchen");
      answer = { json: historyPage([]) };
      await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
      // the words that emptied the search leave with it, and the field keeps the focus
      await tab.getByRole("button", { name: "die Suche leeren", exact: true }).click();
      await tab.waitForURL((url) => !url.searchParams.has("q"));
      await focused(tab, field);
      expect(await field.inputValue()).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

for (const language of [
  {
    locale: "en",
    search: "Search activity by name or old path",
    clear: "Clear search",
    retry: "Try again",
    filter: "Filter",
    storage: "Storage",
    moveBack: "Move back",
    history: "History",
    older: "Show 2 older",
    fewer: "Show fewer",
  },
  {
    locale: "de",
    search: "Aktivität nach Name oder altem Pfad durchsuchen",
    clear: "Suche leeren",
    retry: "Erneut versuchen",
    filter: "Filter",
    storage: "Ablage",
    moveBack: "Zurückverschieben",
    history: "Verlauf",
    older: "2 ältere anzeigen",
    fewer: "Weniger anzeigen",
  },
]) {
  test(`keyboard search retries and browser history preserves its storage and query in ${language.locale}`, async () => {
    const { context, tab, errors, fail } = await open(1440, "light", "", language.locale);
    try {
      const initialLength = await tab.evaluate(() => history.length);
      const filter = tab.getByRole("button", { name: language.filter });
      await tabTo(tab, filter);
      await tab.keyboard.press("Enter");
      const option = tab.getByRole("menuitemradio", { name: "Team Vertrieb", exact: true });
      await focused(tab, option);
      await tab.keyboard.press("Space");
      await tab.waitForURL((url) => url.searchParams.get("base") === historyBase.id);
      await tab.keyboard.press("Escape");
      await focused(tab, filter);
      // the chosen storage stands in words below the head
      const selectedStorage = tab.getByRole("button", { name: `${language.storage}: Team Vertrieb`, exact: true });
      expect(await selectedStorage.isVisible()).toBe(true);

      fail(true);
      const search = tab.getByRole("searchbox", { name: language.search, exact: true });
      await tabTo(tab, search);
      await tab.keyboard.type("Angebote 2025");
      await tab.keyboard.press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("q") === "Angebote 2025");
      const address = tab.url();
      const retry = tab.getByRole("button", { name: language.retry, exact: true });
      await tabTo(tab, retry);
      fail(false);
      await tab.keyboard.press("Enter");
      await tab.getByRole("article", { name: /Angebote 2025/ }).waitFor();
      expect(tab.url()).toBe(address);
      expect(await search.inputValue()).toBe("Angebote 2025");
      expect(await selectedStorage.isVisible()).toBe(true);

      expect(await tab.evaluate(() => history.length)).toBe(initialLength);
      // Seed a separate visit to the same activity view. Clearing its search must only replace that visit.
      await tab.evaluate(() => history.pushState(history.state, "", location.href));
      await tabTo(tab, tab.getByRole("button", { name: language.clear, exact: true }));
      await tab.keyboard.press("Space");
      await tab.waitForURL((url) => !url.searchParams.has("q"));
      await focused(tab, search);
      expect(new URL(tab.url()).searchParams.get("base")).toBe(historyBase.id);
      expect(await search.inputValue()).toBe("");
      expect(await tab.evaluate(() => history.length)).toBe(initialLength + 1);
      // The earlier visit still owns its words and storage.
      await tab.goBack();
      await tab.getByRole("article", { name: /Angebote 2025/ }).waitFor();
      expect(tab.url()).toBe(address);
      expect(await search.inputValue()).toBe("Angebote 2025");
      expect(await selectedStorage.isVisible()).toBe(true);
      await tab.goForward();
      await tab.waitForURL((url) => !url.searchParams.has("q"));
      await tab.getByRole("article", { name: /Angebote 2025/ }).waitFor({ state: "hidden" });
      await tabTo(tab, search);
      expect(await search.inputValue()).toBe("");
      expect(new URL(tab.url()).searchParams.get("base")).toBe(historyBase.id);
      await tab.keyboard.type("clear focus check");
      await tabTo(tab, tab.getByRole("button", { name: language.clear, exact: true }));
      await tab.keyboard.press("Space");
      await focused(tab, search);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`the one history filter holds every group and returns keyboard focus on Escape in ${language.locale}`, async () => {
    const { context, tab, errors } = await open(1440, "light", "", language.locale);
    try {
      const address = tab.url();
      const trigger = tab.getByRole("button", { name: language.filter });
      await tabTo(tab, trigger);
      await tab.keyboard.press("ArrowDown");
      const menu = tab.getByRole("menu", { name: language.filter });
      const options = menu.getByRole("menuitemradio");
      await focused(tab, options.first());
      expect(await trigger.getAttribute("aria-expanded")).toBe("true");
      // storage, what and when, each in its group; the first one is the storage
      expect(await menu.getByRole("group").count()).toBeGreaterThanOrEqual(3);
      await tab.keyboard.press("ArrowDown");
      await focused(tab, options.nth(1));
      await tab.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await focused(tab, trigger);
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");
      expect(tab.url()).toBe(address);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`a failed move-back remains keyboard-recoverable without losing search context in ${language.locale}`, async () => {
    const { context, tab, errors, failRecovery, recoveryRequests } = await open(1440, "light", "Angebote 2025", language.locale);
    try {
      const address = tab.url();
      const moveBack = tab.getByRole("button", { name: language.moveBack, exact: true });
      await tabTo(tab, moveBack);
      failRecovery(true);
      await tab.keyboard.press("Enter");
      const error = tab.getByRole("alert").filter({ hasText: "Recovery temporarily unavailable" });
      await error.waitFor();
      expect(tab.url()).toBe(address);
      expect(await tab.getByRole("searchbox", { name: language.search, exact: true }).inputValue()).toBe("Angebote 2025");

      await tabTo(tab, moveBack);
      failRecovery(false);
      const recovered = tab.waitForResponse(
        (response) => response.url().endsWith(`/activity/${historyMove.id}/move-back`) && response.request().method() === "POST",
      );
      await tab.keyboard.press("Space");
      expect((await recovered).ok()).toBe(true);
      await error.waitFor({ state: "hidden" });
      expect(recoveryRequests).toEqual([
        { method: "POST", path: `/api/filesv2/activity/${historyMove.id}/move-back`, failed: true },
        { method: "POST", path: `/api/filesv2/activity/${historyMove.id}/move-back`, failed: false },
      ]);
      expect(tab.url()).toBe(address);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`the keyboard expands and collapses item history in ${language.locale}`, async () => {
    const { context, tab, errors } = await open(1200, "light", "", language.locale, true, "history");
    try {
      const address = tab.url();
      const history = tab.getByRole("region", { name: language.history, exact: true });
      const rows = history.getByRole("listitem");
      const older = history.getByRole("button", { name: language.older, exact: true });
      await tabTo(tab, older);
      expect(await rows.count()).toBe(4);
      expect(await older.getAttribute("aria-expanded")).toBe("false");
      const controlledRows = await older.getAttribute("aria-controls");
      expect(controlledRows).toBeTruthy();
      expect(await history.getByRole("list").getAttribute("id")).toBe(controlledRows);
      await tab.keyboard.press("Enter");
      await rows.nth(5).waitFor();
      expect(await rows.count()).toBe(6);
      const fewer = history.getByRole("button", { name: language.fewer, exact: true });
      await focused(tab, fewer);
      expect(await fewer.getAttribute("aria-expanded")).toBe("true");
      await tab.keyboard.press("Space");
      await rows.nth(4).waitFor({ state: "hidden" });
      expect(await rows.count()).toBe(4);
      await focused(tab, older);
      expect(await older.getAttribute("aria-expanded")).toBe("false");
      expect(tab.url()).toBe(address);

      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}

for (const count of [2, 6])
  test(`keyboard paging retries and keeps focus when history ends with ${count} rows`, async () => {
    const { context, tab, errors, fail } = await open(1200, "light", "", "en", true, "paged-history", false, count);
    try {
      const history = tab.getByRole("region", { name: "History", exact: true });
      const rows = history.getByRole("listitem");
      const older = history.getByRole("button", { name: "Show older", exact: true });
      await tabTo(tab, older);
      expect(await rows.count()).toBe(1);
      fail(true);
      await tab.keyboard.press("Enter");
      const retry = history.getByRole("button", { name: "Try again", exact: true });
      await focused(tab, retry);
      expect(await history.getByRole("alert").innerText()).toContain("Older entries could not be loaded.");
      fail(false);
      await tab.keyboard.press("Enter");
      await rows.nth(count - 1).waitFor();
      expect(await rows.count()).toBe(count);
      await retry.waitFor({ state: "hidden" });
      const fewer = history.getByRole("button", { name: "Show fewer", exact: true });
      if (count <= 4) {
        expect(await fewer.count()).toBe(0);
        await focused(tab, history.getByRole("list"));
      } else {
        await focused(tab, fewer);
        await tab.keyboard.press("Space");
        await rows.nth(4).waitFor({ state: "hidden" });
        await focused(tab, history.getByRole("button", { name: "Show 2 older", exact: true }));
        expect(await rows.count()).toBe(4);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

for (const width of [390, 1440]) {
  test(`the inspector pages shortened networks, retries in place and keeps the preview compact at ${width}px`, async () => {
    const { context, tab, errors, fail, networkCursors } = await open(width, "dark", "", "en", true, "networks");
    try {
      const networks = tab.getByRole("list", { name: "Networks", exact: true });
      const more = tab.getByRole("button", { name: "91 more networks", exact: true });
      await more.scrollIntoViewIfNeeded();
      await networks.getByText("198.18.2.x", { exact: true }).waitFor();
      await more.waitFor();
      expect(await networks.locator("code").count()).toBe(3);
      expect(networkCursors).toEqual([null]);
      fail(true);
      await more.click();
      const viewport = tab.locator(".filesv2-share-facts__networks");
      await settled(tab);
      await viewport.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const retry = networks.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor();
      expect(networkCursors).toEqual([null, "198.18.49.0/24"]);
      fail(false);
      await retry.focus();
      await tab.keyboard.press("Enter");
      await retry.waitFor({ state: "detached" });
      await networks.getByText("198.18.50.x", { exact: true }).waitFor();
      await viewport.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await networks.getByText("198.18.93.x", { exact: true }).waitFor();
      expect(networkCursors).toEqual([null, "198.18.49.0/24", "198.18.49.0/24"]);
      expect(await networks.locator("code").count()).toBeLessThan(80);
      expect(await networks.innerText()).not.toContain("/24");
      await settled(tab);
      expect(await viewport.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await tab.getByRole("button", { name: "Show fewer", exact: true }).click();
      await more.waitFor();
      await networks.getByText("198.18.0.x", { exact: true }).waitFor();
      expect(await networks.locator("code").count()).toBe(3);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}

test("the docked inspector resizes across its full edge and the preview flows into the properties", async () => {
  const { context, tab, errors } = await open(1440, "light", "", "en", true, true);
  try {
    await tab.locator("#root").evaluate((root) => {
      root.style.width = "100%";
    });
    const inspector = tab.locator(".k2-pane[data-detail]");
    const width = () => inspector.evaluate((el) => el.getBoundingClientRect().width);
    const original = await width();
    // 418 px with the line beside it
    expect(original).toBeGreaterThanOrEqual(416);
    const edge = (await inspector.boundingBox())!;
    const x = edge.x,
      y = edge.y + edge.height / 2;
    await tab.mouse.move(x, y);
    await tab.mouse.down();
    await tab.mouse.move(x - 64, y, { steps: 6 });
    await tab.mouse.up();
    await settled(tab);
    expect(await width()).toBeGreaterThan(original + 40);
    const info = tab.locator(".filesv2-inspector-info");
    expect(await info.evaluate((node) => getComputedStyle(node).borderTopWidth)).toBe("0px");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const touch of [false, true])
  test(`file inspector follows its app container width with ${touch ? "touch" : "mouse"} input`, async () => {
    const { context, tab, errors } = await open(1200, "light", "", "en", true, true, touch);
    try {
      const host = tab.locator("#root");
      // The preview leads the body without a heading of its own.
      const preview = tab.locator(".filesv2-inspector .filesv2-viewer");
      /** Where the name's sign, the facts and the heading of the history start: one edge at every width. */
      const edges = () =>
        tab.evaluate(() =>
          [".filesv2-inspector__sign", ".filesv2-inspector-info > dt", ".filesv2-detail-section__head > h3"].map((selector) =>
            Math.round(document.querySelector(selector)!.getBoundingClientRect().left),
          ),
        );
      const history = tab.getByRole("region", { name: "History", exact: true });
      const current = history.getByRole("button", { name: /Version 2.*Current/ });
      const older = history.getByRole("button", { name: /Version 1/ });
      await older.waitFor();
      expect(await host.evaluate((element) => getComputedStyle(element).containerName)).toBe("k2b-app-area");
      expect(await tab.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(touch);
      expect(await host.evaluate((element) => element.getBoundingClientRect().width)).toBe(700);
      expect(await tab.evaluate(() => innerWidth)).toBe(1200);
      expect(await preview.isVisible()).toBe(true);
      expect(await current.getAttribute("aria-current")).toBe("true");
      expect(await older.getAttribute("aria-expanded")).toBe("false");
      expect(new Set(await edges()).size).toBe(1);
      if (touch) expect(await older.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      await older.click();
      expect(await older.getAttribute("aria-expanded")).toBe("true");
      expect(await history.getByText("Initial draft · Mia Weber").isVisible()).toBe(true);
      expect(await history.getByRole("button", { name: "Restore", exact: true }).isVisible()).toBe(true);
      expect(await preview.isVisible()).toBe(true);
      await host.evaluate((element) => {
        element.style.width = "900px";
      });
      await preview.waitFor({ state: "visible" });
      expect(await history.getByText("Initial draft · Mia Weber").isVisible()).toBe(true);
      // One line a version, as the draft has it: the number on the left, the time and the arrow on one edge at the end.
      const lines = await history.locator(".vl-line").evaluateAll((rows) =>
        rows.map((row) => {
          const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
          const centre = (rect: DOMRect) => Math.round(rect.top + rect.height / 2);
          return {
            height: row.getBoundingClientRect().height,
            left: Math.round(box("b").left - row.getBoundingClientRect().left),
            arrow: Math.round(row.getBoundingClientRect().right - box("i").right),
            level: Math.abs(centre(box("time")) - centre(box("b"))) <= 1,
          };
        }),
      );
      expect(lines).toEqual([0, 1].map(() => ({ height: touch ? 44 : 38, left: 0, arrow: 5, level: true })));
      await current.click();
      expect(await older.getAttribute("aria-expanded")).toBe("false");
      expect(await current.getAttribute("aria-expanded")).toBe("true");
      expect(await history.getByRole("button", { name: "Restore", exact: true }).count()).toBe(0);
      await history.getByRole("button", { name: "Download", exact: true }).waitFor({ state: "visible" });
      await settled(tab);
      expect(await host.evaluate((element) => element.getBoundingClientRect().width)).toBe(900);
      expect(new Set(await edges()).size).toBe(1);
      expect(await tab.evaluate(() => innerWidth)).toBe(1200);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
test("a line above the versions says which of them stay, and for a file server that the server decides", async () => {
  const { context, tab, errors } = await open(390, "light", "", "en", true, true);
  try {
    const history = tab.getByRole("region", { name: "History", exact: true });
    for (const [versionRule, line] of [
      [{ last: 10, days: 30, weeks: 0, months: 12 }, "The last 10 versions stay, plus one each from 30 days and 12 months."],
      [{ last: 1, days: 0, weeks: 0, months: 0 }, "The last version stays."],
      ["paused", "At the moment, no version is removed."],
      ["server", "The file server decides which versions stay."],
    ] as const) {
      await tab.route("**/api/filesv2/bases/*/entry?*", (route) =>
        route.fulfill({ json: { base: historyBase, entry: historyFile, versionRule } }),
      );
      await tab.reload();
      await history.getByText(line, { exact: true }).waitFor();
      if (versionRule === "server") expect(await history.textContent()).not.toMatch(/last \d|\d+ days/);
    }
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);
for (const access of ["write", "create", "read", "both"] as const) {
  test(`version history offers only permitted actions with ${access} access`, async () => {
    const { context, tab, errors } = await open(390, "light", "", "en", true, true, true, 6, historyActivity, access);
    try {
      const history = tab.getByRole("region", { name: "History", exact: true });
      const version = history.getByRole("button", { name: /Version 1/ });
      await version.click();
      const action = (name: string) => history.getByRole("button", { name, exact: true });
      await action("Download").waitFor();
      expect(await action("Restore").count()).toBe(access === "write" || access === "both" ? 1 : 0);
      expect(await action("Restore as new file").count()).toBe(access === "create" ? 1 : 0);
      expect(await action("More actions").count()).toBe(access === "both" ? 1 : 0);
      if (access === "both") {
        await action("More actions").click();
        await tab.getByRole("menuitem", { name: "Restore as new file" }).click({ timeout: 5000 });
        const input = tab.getByRole("dialog").getByRole("textbox");
        await input.fill("Earlier notes.txt", { timeout: 5000 });
        const request = tab.waitForRequest((r) => r.url().endsWith("/versions/restore-as"), { timeout: 5000 });
        await input.press("Enter");
        expect((await request).postDataJSON()).toEqual({ path: historyFile.path, id: historyVersions[0]!.id, name: "Earlier notes.txt" });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}
for (const width of [390, 1440]) {
  test(`version restore confirms the displayed revision and keeps keyboard focus at ${width}px`, async () => {
    const { context, tab, errors, fail } = await open(width, width === 390 ? "dark" : "light", "", "en", true, true);
    try {
      const address = tab.url();
      const history = tab.getByRole("region", { name: "History", exact: true });
      const earlier = history.getByRole("button", { name: /Version 1/ });
      const restore = history.getByRole("button", { name: "Restore", exact: true });
      const cancel = history.getByRole("button", { name: "Cancel", exact: true });
      await tabTo(tab, earlier);
      await tab.keyboard.press("Enter");
      await focused(tab, earlier);
      await tabTo(tab, restore);
      await tab.keyboard.press("Space");
      await focused(tab, cancel);
      expect(await history.getByRole("list").evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      await tab.keyboard.press("Enter");
      await focused(tab, restore);
      await tab.keyboard.press("Enter");
      await focused(tab, cancel);
      fail(true);
      await tab.keyboard.press("Shift+Tab");
      await focused(tab, restore);
      const request = tab.waitForRequest((req) => req.url().endsWith("/versions/restore"));
      await tab.keyboard.press("Enter");
      expect((await request).postDataJSON()).toEqual({
        path: historyFile.path,
        id: historyVersions[0]!.id,
        expectedRevision: historyFile.revision,
      });
      await history.getByRole("alert").filter({ hasText: "File changed" }).waitFor();
      expect(tab.url()).toBe(address);
      fail(false);
      await history.locator('.filesv2-item-history[aria-busy="false"]').waitFor();
      await tabTo(tab, restore);
      await tab.keyboard.press("Enter");
      await focused(tab, cancel);
      await tab.keyboard.press("Shift+Tab");
      await tab.keyboard.press("Enter");
      await focused(tab, history.getByRole("button", { name: /Version 3.*Current/ }));
      expect(tab.url()).toBe(address);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}
for (const width of [1440, 768, 390])
  for (const theme of ["light", "dark"] as const)
    test(`history and vanished folder fit ${width}px ${theme}`, async () => {
      const { context, tab, errors } = await open(width, theme);
      try {
        await tab.locator(".filesv2-history-rows .k2-event").first().waitFor();
        expect((await metrics(tab)).overflow).toBe(0);
        if (width === 1440) {
          expect(Math.round((await metrics(tab)).search.width)).toBe(230);
          expect(Math.round((await metrics(tab)).sidebar.width)).toBe(248);
          // Activity uses the full width, like every other page of Files (approved 08.11.).
          expect((await metrics(tab)).list.width).toBeGreaterThan(1040);
        }
        const search = tab.getByRole("searchbox");
        await search.fill("Angebote 2025");
        await search.press("Enter");
        await tab.waitForURL((url) => url.searchParams.get("q") === "Angebote 2025");
        await tab.locator(".filesv2-history-hit").first().waitFor();
        expect(new URL(tab.url()).searchParams.get("q")).toBe("Angebote 2025");
        expect((await metrics(tab)).overflow).toBe(0);
        expect((await metrics(tab)).result.width).toBeLessThanOrEqual(760);
        await tab.reload();
        await tab.locator(".filesv2-history-hit").first().waitFor();
        expect(await search.inputValue()).toBe("Angebote 2025");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
test("a failed search keeps its address and retries in place", async () => {
  const { context, tab, errors, fail, requests } = await open(1440, "light", "", "en");
  try {
    fail(true);
    const search = tab.getByRole("searchbox");
    await search.fill("Angebote 2025");
    await search.press("Enter");
    await tab.waitForURL((url) => url.searchParams.get("q") === "Angebote 2025");
    await tab.getByRole("button", { name: "Try again", exact: true }).waitFor();
    expect(new URL(tab.url()).searchParams.get("q")).toBe("Angebote 2025");
    fail(false);
    await tab.getByRole("button", { name: "Try again", exact: true }).click();
    await tab
      .locator(".filesv2-history-hit")
      .first()
      .waitFor({ timeout: 5_000 })
      .catch(async (cause) => {
        throw new Error(JSON.stringify({ requests, errors, text: await tab.locator("body").innerText() }), { cause });
      });
    expect(await search.inputValue()).toBe("Angebote 2025");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("an upload under way is one line: its state follows the sentence", async () => {
  const { context, tab, errors } = await open(1440, "light", "");
  try {
    const row = tab.locator(".filesv2-history-rows .k2-row", { hasText: "Preisliste.pdf" });
    await row.getByText("Läuft", { exact: true }).waitFor();
    const lines = await row.evaluate((element) => {
      const name = element.querySelector("strong")!.getBoundingClientRect();
      const state = element.querySelector(".k2b-status-badge")!.getBoundingClientRect();
      const sentence = element.querySelector(".k2-row-l1")!.getBoundingClientRect();
      return { beside: state.left > name.right && state.top < name.bottom && state.bottom > name.top, oneLine: sentence.height < 30 };
    });
    expect(lines).toEqual({ beside: true, oneLine: true });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const width of [1440, 390])
  test(`history preserves the server result through the client mount at ${width}px`, async () => {
    const { context, tab, errors, mount, releaseContacts } = await open(width, "light", "Angebote 2025", "de", false);
    try {
      // WebKit adds line breaks for empty live DOM boxes differently from parsed SSR. Compare the same
      // words and their measured geometry, independently of that engine-specific whitespace serialization.
      const text = async () => (await tab.locator(".filesv2-history-hit").first().textContent())?.replace(/\s+/g, " ").trim();
      const serverText = await text();
      const before = await metrics(tab);
      await mount();
      expect(await text()).toBe(serverText);
      const after = await metrics(tab);
      expect(after.overflow).toBe(0);
      expect(Math.abs(after.result.width - before.result.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.search.width - before.search.width)).toBeLessThanOrEqual(1);
      // Fresh contact data arrives after the first client render and may update its loading state.
      releaseContacts();
      await tab.getByRole("button", { name: "Dorthin springen", exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      releaseContacts();
      await context.close();
    }
  }, 30_000);

for (const width of [1440, 390])
  test(`other search hits keep their restore action visible and phone buttons are 42px at ${width}px`, async () => {
    const { context, tab, errors } = await open(width, "light", "Angebote 2025");
    try {
      const restore = tab.locator(".filesv2-history-section").getByRole("button", { name: "Wiederherstellen", exact: true });
      await restore.waitFor();
      await tab.mouse.move(0, 0);
      await settled(tab);
      // Without hover or focus: the row's action is the reason the row is shown.
      expect(await restore.evaluate((button) => getComputedStyle(button.closest(".k2-event-end")!).opacity)).toBe("1");
      if (width === 390) {
        await tab.getByRole("button", { name: "Dorthin springen", exact: true }).waitFor();
        const heights = await tab
          .locator(".filesv2-history-hit__buttons .k2b-button")
          .evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().height)));
        expect(heights.length).toBeGreaterThanOrEqual(1);
        for (const height of heights) expect(height).toBe(42);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

test("a failed activity refresh keeps the current events and offers a retry in place", async () => {
  const { context, tab, errors, fail } = await open(1440, "light", "", "en");
  try {
    const feed = tab.getByRole("feed", { name: "Activity" });
    await feed.getByText("Kalkulation.xlsx", { exact: true }).first().waitFor();
    fail(true);
    await tab.getByRole("button", { name: "Activity actions" }).click();
    await tab.getByText("Refresh activity", { exact: true }).click();
    const alert = tab.getByRole("alert").filter({ hasText: "History not loaded." });
    await alert.waitFor();
    expect(await feed.innerText()).toContain("Kalkulation.xlsx");
    fail(false);
    await alert.getByRole("button", { name: "Try again" }).click();
    await alert.waitFor({ state: "detached" });
    expect(await feed.innerText()).toContain("Kalkulation.xlsx");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const width of [390, 1440]) {
  test(`an open activity group survives a delayed continuation and a failed page at ${width}px`, async () => {
    const { context, tab, errors } = await open(width, "light", "", "en");
    const waiting = Promise.withResolvers<void>();
    let tries = 0;
    try {
      await tab.route("**/api/filesv2/activity?*", async (route) => {
        if (new URL(route.request().url()).searchParams.get("cursor") !== "older-activity") return route.fallback();
        tries++;
        if (tries === 1) {
          await waiting.promise;
          return route.fulfill({ status: 503, json: { code: "unavailable", message: "Temporarily unavailable" } });
        }
        return route.fulfill({ json: olderActivityPage() });
      });
      await tab.goto("http://files-history.test/app/filesv2?view=activity&pages=1");
      await tab.waitForFunction(() => document.body.dataset.ready === "true");
      const feed = tab.getByRole("feed", { name: "Activity" });
      await feed.waitFor({ timeout: 5000 });
      const run = feed.getByRole("button", { name: /6 files renamed/ });
      await run.click();
      await feed.getByText("Beleg-06.pdf", { exact: true }).waitFor();
      await focused(tab, run);
      waiting.resolve();
      const retry = tab.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor();
      expect(tries).toBe(1);
      expect(await run.getAttribute("aria-expanded")).toBe("true");
      await retry.click();
      await feed.getByText("Beleg-12.pdf", { exact: true }).waitFor();
      await retry.waitFor({ state: "hidden" });
      expect(tries).toBe(2);
      const expanded = feed.getByRole("button", { name: /12 files renamed/ });
      expect(await expanded.getAttribute("aria-expanded")).toBe("true");
      const viewport = feed.locator("..");
      await viewport.evaluate((root) => {
        root.scrollTop = root.scrollHeight;
      });
      await feed.getByText("Scan-180.pdf", { exact: true }).waitFor();
      expect(await feed.getByRole("article").count()).toBeLessThan(90);
      await viewport.evaluate((root) => {
        root.scrollTop = 0;
      });
      await expanded.waitFor();
      expect(await expanded.getAttribute("aria-expanded")).toBe("true");
      expect(await viewport.evaluate((root) => root.scrollWidth - root.clientWidth)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      waiting.resolve();
      await context.close();
    }
  }, 30_000);
}

test("a bulk API job reads as one line per change, opens by keyboard in place, and its file link returns to the history", async () => {
  const { context, tab, errors } = await open(1440, "light", "", "de", true, false, false, 6, historyBulk);
  try {
    await tab.goto("http://files-history.test/app/filesv2?view=activity&bulk=1");
    await tab.waitForFunction(() => document.body.dataset.ready === "true");
    const toggle = tab.locator(".filesv2-history-rows .k2-event-toggle");
    await toggle.waitFor();
    await tab.evaluate(() => document.fonts.ready);
    await settled(tab);
    const header = tab.locator(".filesv2-history-rows .k2-row[data-expandable]").first();
    expect(await header.locator(".k2-row-l1").innerText()).toBe(
      "12 Dateien umbenannt und verschoben nach Team Vertrieb › Buchhaltung › Belege › 2026",
    );
    expect(await header.locator(".k2-event-time").innerText()).toMatch(/^Jonas Berger · \d{2}:\d{2}$/);
    expect(await header.locator(".k2-chip").innerText()).toBe("API");
    expect((await header.locator("time").innerText()).trim()).toMatch(/^\d{2}:\d{2}$/);
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(await header.locator(".k2-event-cue").innerText()).toBe("12");
    const lines = async () =>
      tab.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".filesv2-history-rows .k2-row[data-activity]")]
          .filter((row) => row.offsetParent !== null)
          .map((row) => {
            const title = row.querySelector(".k2-row-l1")!.getBoundingClientRect();
            const meta = row.querySelector(".k2-event-time")!.getBoundingClientRect();
            return {
              height: row.getBoundingClientRect().height,
              beside: meta.left >= title.right,
              mark: row.querySelector(".k2-row-lead")!.getBoundingClientRect().width,
            };
          }),
      );
    const collapsed = await lines();
    // Every entry is one line with the actor and the time at its end, for both single changes and runs.
    expect(collapsed).toHaveLength(3);
    const markers = await tab.locator(".filesv2-history-rows > .k2-event").evaluateAll((events) =>
      events.map((event) => {
        const line = getComputedStyle(event, "::before");
        return line.content === "none" ? null : line.width;
      }),
    );
    expect(markers).toEqual(["1px", "1px", null]);
    expect(collapsed).toEqual(Array(3).fill({ height: 42, beside: true, mark: 17 }));
    const vanished = tab.locator(".filesv2-history-rows .k2-event").filter({ hasText: "Angebot-alt.pdf" });
    expect(await vanished.innerText()).toContain("Angebot-alt.pdf (nicht mehr verfügbar)");
    expect(await vanished.locator("a").count()).toBe(0);

    await settled(tab);
    const box = await toggle.boundingBox();
    await tabTo(tab, toggle);
    await tab.keyboard.press("Enter");
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    await focused(tab, toggle);
    await settled(tab);
    // Opening adds rows below; the line itself keeps its place and size.
    expect(await toggle.boundingBox()).toEqual(box);
    const expanded = await lines();
    expect(expanded).toHaveLength(15);
    expect(expanded).toEqual(Array(15).fill({ height: 42, beside: true, mark: 17 }));
    // A moved-away result keeps its name plain; every other row leads to its file.
    const rows = tab.locator(".filesv2-history-rows .k2-event-detail .k2-event");
    // The run line names the actor and the destination; its lines name only the new and the old name.
    expect(await rows.first().locator(".k2-row-l1").innerText()).toBe("Beleg-01.pdf, vorher scan_4810.pdf");
    expect(await rows.nth(1).innerText()).toContain("Beleg-02.pdf (nicht mehr verfügbar)");
    expect(await rows.nth(1).locator("a.filesv2-history-target--name").count()).toBe(0);
    await tab.keyboard.press(" ");
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await tab.keyboard.press("Enter");

    const link = rows.first().locator("a.filesv2-history-target--name");
    expect(await link.innerText()).toBe("Beleg-01.pdf");
    await link.click();
    await tab.waitForURL((url) => url.searchParams.get("file") === "Buchhaltung/Belege/2026/Beleg-01.pdf");
    await tab.goBack();
    await tab.waitForURL((url) => url.searchParams.get("view") === "activity");
    await tab.locator(".filesv2-history-rows .k2-event-toggle[aria-expanded='true']").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("phone activity keeps the menu beside the search and never leaves a dot at a line edge", async () => {
  const { context, tab, errors } = await open(390, "light");
  try {
    await tab.locator(".filesv2-history-rows .k2-event").first().waitFor();
    await tab.getByRole("button", { name: "Filter" }).click();
    await tab.locator(".k2b-filter-chip__option").filter({ hasText: "Team Vertrieb" }).click();
    await tab.keyboard.press("Escape");
    await tab.locator('.filesv2-history-filters .k2b-filter-chip[data-active="true"]').filter({ hasText: "Ablage" }).waitFor();
    await tab.waitForFunction(
      () =>
        !document
          .getAnimations()
          .some(
            (animation) =>
              animation.timeline === document.timeline &&
              animation.playState === "running" &&
              animation.effect?.getTiming().iterations !== Infinity,
          ),
    );
    // The chip shows before the storage's activity is read; until then only placeholders stand in the list.
    await tab.waitForFunction(() => document.querySelectorAll(".filesv2-history-rows .k2-row-l2").length >= 3);
    // The chips scroll sideways in their own row; the page itself never overflows.
    const chipsFit = await tab.locator(".filesv2-history-filters").evaluate((row) => {
      const rect = row.getBoundingClientRect();
      const first = row.querySelector(".k2b-filter-chip")!.getBoundingClientRect();
      return rect.right <= 390 && first.left >= 15 && document.documentElement.scrollWidth <= innerWidth;
    });
    expect(chipsFit).toBe(true);
    const head = await tab.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const search = rect(".filesv2-history-search");
      const scope = rect(".filesv2-history-head__scope");
      const filters = rect(".filesv2-history-filters");
      return {
        // whose activity it is stands first, the search has the whole width under it, the chosen filters come last
        scopeAbove: scope.bottom <= search.top,
        searchWide: Math.round(search.left) === 16 && Math.round(search.right) === 374,
        filtersBelow: filters.top >= search.bottom,
      };
    });
    expect(head).toEqual({ scopeAbove: true, searchWide: true, filtersBelow: true });
    // On a phone the compact facts sit under the sentence and stay inside the row.
    const facts = await tab.locator(".filesv2-history-rows .k2-row-l2").evaluateAll((all) =>
      all.map((element) => {
        const own = element.getBoundingClientRect();
        const sentence = element.parentElement!.querySelector(".k2-row-l1")!.getBoundingClientRect();
        return { below: own.top >= sentence.bottom - 1, inside: own.right <= element.parentElement!.getBoundingClientRect().right + 0.5 };
      }),
    );
    expect(facts.length).toBeGreaterThanOrEqual(3);
    expect(facts.every((fact) => fact.below && fact.inside)).toBe(true);
    // A badge is already visually separate. Narrow widths must never strand a separator beside one.
    expect(await tab.locator(".filesv2-history-row__lead + .filesv2-history-row__dot").count()).toBe(0);
    expect(await tab.locator(".filesv2-history-row__standing .k2b-status-badge").count()).toBeGreaterThanOrEqual(1);
    const lines = await tab.evaluate(() => {
      // A narrow facts column forces the facts to wrap.
      for (const text of document.querySelectorAll<HTMLElement>(".filesv2-history-row__meta")) text.style.width = "110px";
      const facts = "a, .k2b-status-badge, .filesv2-history-row__meta > span:not(.filesv2-history-row__dot)";
      const sameLine = (a: DOMRect, b: DOMRect) => a.bottom > b.top + 1 && a.top < b.bottom - 1;
      const misplaced: string[] = [];
      let wrapped = 0;
      for (const meta of document.querySelectorAll<HTMLElement>(".filesv2-history-row__meta")) {
        if (meta.getBoundingClientRect().height > 30) wrapped++;
        const all = [...meta.querySelectorAll<HTMLElement>(facts)];
        for (const dot of meta.querySelectorAll<HTMLElement>(".filesv2-history-row__dot")) {
          const before = all.filter((fact) => fact.compareDocumentPosition(dot) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
          const after = all.find((fact) => dot.compareDocumentPosition(fact) & Node.DOCUMENT_POSITION_FOLLOWING);
          const own = dot.getBoundingClientRect();
          const end = before ? [...before.getClientRects()].at(-1) : undefined;
          const start = after?.getClientRects()[0];
          if (!end || !start || !sameLine(end, own) || !sameLine(start, own))
            misplaced.push(
              JSON.stringify({
                text: meta.textContent,
                html: meta.innerHTML,
                leadWhiteSpace: getComputedStyle(meta.querySelector(".filesv2-history-row__lead") ?? meta).whiteSpace,
                before: end?.toJSON(),
                dot: own.toJSON(),
                after: start?.toJSON(),
              }),
            );
        }
      }
      return { wrapped, misplaced };
    });
    expect(lines.wrapped).toBeGreaterThanOrEqual(1);
    expect(lines.misplaced).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const lang of ["de", "en"] as const) {
  for (const width of [390, 1440]) {
    test(`POSIX history notice is visible in ${lang} at ${width}px`, async () => {
      const { context, tab, errors } = await open(width, "light", "", lang);
      try {
        await tab.goto("http://files-history.test/app/filesv2?view=activity&base=freeipa:groups:10000000-0000-4000-8000-000000000001");
        const notice = tab.locator(".filesv2-history-body .filesv2-history-state");
        await notice.waitFor({ state: "visible" });
        expect(await notice.textContent()).toBe(
          lang === "de" ? "Den Verlauf gibt es nur für lokale Cloud-Ablagen." : "History is available only for local Cloud storage.",
        );
        expect(await tab.locator(".filesv2-history-rows .k2-event").count()).toBe(0);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
  }
}

for (const lang of ["de", "en"] as const) {
  for (const width of [390, 1440]) {
    test(`mixed overview keeps POSIX guidance in ${lang} at ${width}px`, async () => {
      const { context, tab, errors } = await open(width, "light", "", lang);
      try {
        await tab.goto("http://files-history.test/app/filesv2?view=activity&mixed=1");
        const notice = tab
          .locator('.filesv2-history-body [role="status"]')
          .filter({ hasText: lang === "de" ? "POSIX-Bereiche" : "POSIX areas" });
        await notice.waitFor({ state: "visible" });
        expect(await tab.locator(".filesv2-history-rows .k2-event").count()).toBeGreaterThan(0);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
  }
}
