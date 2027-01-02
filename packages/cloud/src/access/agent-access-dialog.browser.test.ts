import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import type { AccessEntry, Principal } from "../contracts/shared";

// The access dialog of a shared agent: who uses it and who manages it. The test answers as Core does over
// `/api/ai/agents/:id/access` and the directory, with the same statuses, revisions and sentences. Invented names only.
const ui = resolve(import.meta.dir, "../../../ui");
const origin = "https://cloud.example.test";
// A test walks several steps through a real browser; the default five seconds is one step on a busy machine.
setDefaultTimeout(30_000);
/** A folder for pictures. Without it none are taken. */
const shots = process.env.CLOUD_AGENT_ACCESS_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "agent-access-dialog.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-agent-access-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Agent access harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/global.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", await build.outputs[0]!.text(), v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const wide = { width: 1440, height: 900, touch: false };
const phone = { width: 390, height: 844, touch: true };
type View = typeof wide;

const person = (id: number): Principal => ({ type: "user", userId: `10000000-0000-4000-8000-00000000000${id}` });
const group: Principal = { type: "group", groupId: "30000000-0000-4000-8000-000000000001" };
const program: Principal = { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000001" };
const otherAgent: Principal = { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000002" };
/** Everybody the directory knows, as Core names them in an entry. */
const NAMES: { principal: Principal; displayName: string; account?: Partial<AccessEntry> }[] = [
  { principal: person(1), displayName: "Anna Berger" },
  { principal: person(2), displayName: "Ben Muster" },
  { principal: person(3), displayName: "Clara Muster" },
  { principal: group, displayName: "Reception" },
  { principal: program, displayName: "Ticket machine", account: { serviceAccountOwner: "organization", serviceAccountAccess: "own" } },
  {
    principal: otherAgent,
    displayName: "Front desk",
    account: {
      serviceAccountOwner: "organization",
      serviceAccountAccess: "own",
      serviceAccountDescription: "Agent",
      serviceAccountManagedByApp: true,
    },
  },
];
const entry = (id: string, principal: Principal, permission: "read" | "admin"): AccessEntry => {
  const known = NAMES.find((item) => JSON.stringify(item.principal) === JSON.stringify(principal));
  return { id, principal, permission, createdAt: "2026-11-03T00:00:00.000Z", displayName: known?.displayName, ...known?.account };
};
const idOf = (principal: Principal) =>
  principal.type === "user"
    ? principal.userId
    : principal.type === "group"
      ? principal.groupId
      : principal.type === "service_account"
        ? principal.serviceAccountId
        : "";
const directory = (query: URLSearchParams) => {
  const search = query.get("search")?.toLowerCase();
  const ids = query.get("user_ids")?.split(",");
  const kinds = query.get("kinds")?.split(",") ?? [];
  // As in Core: with a filter for the organization, shared agents come only if somebody asks for them.
  const withAgents = query.get("shared_agents") === "true" || !query.has("service_account_owner");
  const items = NAMES.filter(
    ({ principal, displayName, account }) =>
      kinds.includes(principal.type) &&
      (withAgents || !account?.serviceAccountManagedByApp) &&
      (search === undefined || displayName.toLowerCase().includes(search)) &&
      (!ids || ids.includes(idOf(principal))),
  ).map(({ principal, displayName, account }) => {
    const id = idOf(principal);
    if (principal.type === "user")
      return {
        kind: "user",
        user: { id, displayName, uid: displayName, mail: `${displayName.toLowerCase().replace(" ", ".")}@example.org` },
      };
    if (principal.type === "group") return { kind: "group", group: { id, name: displayName, description: null } };
    return {
      kind: "service_account",
      serviceAccount: {
        id,
        name: displayName,
        serviceAccountOwner: account?.serviceAccountOwner,
        serviceAccountAccess: account?.serviceAccountAccess,
        description: account?.serviceAccountDescription ?? null,
        ...(account?.serviceAccountManagedByApp ? { managedByApp: true } : {}),
      },
    };
  });
  return { items, pagination: { page: 1, per_page: 10, total: items.length, total_pages: 1, has_next: false } };
};

/** What Core answers to a change that starts from an older state. */
const CHANGED_MEANWHILE = "Somebody else changed the access to this agent. Load it again and repeat your change.";

type Call = { method: string; path: string; body: unknown };
type Core = {
  access: AccessEntry[];
  revision: number;
  calls: Call[];
  /** The query of every search by name. */
  searches: URLSearchParams[];
  /** The next change meets this answer. */
  refuseNext?: { status: number; message: string };
  /** The list cannot be read. */
  gone?: string;
};

const open = async (view: View, core: Core, query = "") => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: shots ? 2 : 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const base = "/api/ai/agents/7Kq2Mx/access";
  await tab.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/share")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${url.searchParams.has("de") ? "de" : "en"}" class="light"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
          `<style>${css}</style></head><body class="k2b-ui"><script src="/harness.js"></script></body></html>`,
      });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname === "/api/accounts/entities") {
      if (url.searchParams.has("search")) core.searches.push(url.searchParams);
      return route.fulfill({ json: directory(url.searchParams) });
    }
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`))
      return route.fulfill({ status: 404, json: { message: "Not found" } });

    const method = request.method();
    const revision = () => `r${core.revision}`;
    if (method === "GET")
      return core.gone
        ? route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: core.gone } })
        : route.fulfill({ json: { access: core.access, revision: revision() } });
    const body = request.postDataJSON() as { principal?: Principal; permission?: "read" | "admin"; expectedRevision?: string } | null;
    const id = url.pathname.slice(base.length + 1);
    core.calls.push({ method, path: url.pathname.slice(base.length), body: body ?? Object.fromEntries(url.searchParams) });
    const refused = core.refuseNext;
    core.refuseNext = undefined;
    if (refused) return route.fulfill({ status: refused.status, json: { code: "CONFLICT", message: refused.message } });
    if ((body?.expectedRevision ?? url.searchParams.get("expectedRevision")) !== revision())
      return route.fulfill({ status: 409, json: { code: "CONFLICT", message: CHANGED_MEANWHILE } });
    core.revision += 1;
    if (method === "POST") {
      const added = entry(`new${core.revision}`, body!.principal!, body!.permission!);
      core.access = [...core.access, added];
      return route.fulfill({ status: 201, json: { access: added, revision: revision() } });
    }
    core.access =
      method === "DELETE"
        ? core.access.filter((item) => item.id !== id)
        : core.access.map((item) => (item.id === id ? { ...item, permission: body!.permission! } : item));
    return route.fulfill({ json: { [method === "DELETE" ? "deleted" : "updated"]: true, revision: revision() } });
  });
  await tab.goto(`${origin}/share${query}`);
  await tab.evaluate(() => document.fonts.ready);
  return { context, tab, errors, dialog: tab.getByRole("dialog", { name: /^(Access to|Zugriff auf)/ }) };
};
const coreWith = (...access: AccessEntry[]): Core => ({ access, revision: 1, calls: [], searches: [] });
const teamEntries = () => [entry("anna", person(1), "admin"), entry("ben", person(2), "read"), entry("desk", group, "read")];

const row = (dialog: Locator, name: string) => dialog.locator('[data-k2-part="Row"]').filter({ hasText: name });
const levelButton = (dialog: Locator, name: string) => row(dialog, name).getByRole("button", { name: /^(Use|Manage|Nutzen|Verwalten)/ });
/** The levels that the menu of a row offers. */
const offered = async (tab: Page, dialog: Locator, name: string) => {
  await levelButton(dialog, name).click();
  const levels = tab.getByRole("menuitemradio");
  await levels.first().waitFor();
  const names = (await levels.allInnerTexts()).map((text) => text.split("\n")[0]!.trim());
  await tab.keyboard.press("Escape");
  await levels.first().waitFor({ state: "detached" });
  return names;
};
const result = (tab: Page) => tab.evaluate(() => (window as unknown as { result?: boolean | string }).result);
const saved = (tab: Page) => tab.waitForFunction(() => (window as unknown as { result?: boolean | string }).result === true);
const picture = async (tab: Page, name: string) => {
  if (!shots) return;
  await tab.mouse.move(0, 0);
  await settled(tab);
  await tab.screenshot({ path: join(shots, `${name}.png`) });
};
const clean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, '[data-k2-part="Dialog"]');
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await tab.addScriptTag({ content: axeSource });
  const violations = await tab.evaluate(async () => {
    type Axe = { run: (context: string, options: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
    const { violations } = await (window as unknown as { axe: Axe }).axe.run('[data-k2-part="Dialog"]', {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
  expect(violations).toEqual([]);
};

describe("the access dialog of a shared agent", () => {
  for (const view of [wide, phone])
    test(`${view.width} px: a team agent offers Use and Manage, and a service account only Use`, async () => {
      const core = coreWith(...teamEntries());
      const { context, tab, errors, dialog } = await open(view, core);
      try {
        await dialog.waitFor();
        expect(await levelButton(dialog, "Anna Berger").innerText()).toContain("Manage");
        expect(await offered(tab, dialog, "Ben Muster")).toEqual(["Use", "Manage"]);
        // Nobody outside Cloud gets an agent.
        expect(await dialog.getByRole("switch").count()).toBe(1);
        await picture(tab, `agent-team-${view.width}`);
        // A new entry shall manage, which an account cannot, so its result says what it really gets.
        await dialog.getByRole("button", { name: "as Use" }).click();
        await tab.getByRole("menuitemradio", { name: /^Manage/ }).click();
        await dialog.getByRole("searchbox").fill("clara");
        const person = dialog.getByRole("button", { name: /Clara Muster/ });
        await person.waitFor();
        expect(await person.innerText()).toContain("as Manage");
        await dialog.getByRole("searchbox").fill("front");
        const found = dialog.getByRole("button", { name: /Front desk/ });
        await found.waitFor();
        expect(await found.innerText()).toContain("Agent");
        expect(await found.innerText()).toContain("as Use");
        await picture(tab, `agent-team-search-${view.width}`);
        await found.click();
        await row(dialog, "Front desk").getByText("New").waitFor();
        expect(await row(dialog, "Front desk").innerText()).toContain("Agent");
        expect(await offered(tab, dialog, "Front desk")).toEqual(["Use"]);
        await dialog.getByRole("searchbox").fill("ticket");
        await dialog.getByRole("button", { name: /Ticket machine/ }).click();
        expect(await offered(tab, dialog, "Ticket machine")).toEqual(["Use"]);
        await dialog.getByRole("switch", { name: /signed-in/i }).check({ force: true });
        await clean(tab);
        await picture(tab, `agent-team-changes-${view.width}`);
        await dialog.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
        await saved(tab);
        // One after the other, each with the state that the one before left.
        expect(core.calls.map(({ method, body }) => ({ method, body }))).toEqual(
          [otherAgent, program, { type: "authenticated" } as const].map((principal, index) => ({
            method: "POST",
            body: { principal, permission: "read", expectedRevision: `r${index + 1}` },
          })),
        );
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [wide, phone])
    test(`${view.width} px: an agent with private chats offers no service account`, async () => {
      const core = coreWith(entry("anna", person(1), "admin"), entry("desk", group, "read"));
      const { context, tab, errors, dialog } = await open(view, core, "?private");
      try {
        await dialog.waitFor();
        const answered = tab.waitForResponse((response) => new URL(response.url()).searchParams.get("search") === "front");
        await dialog.getByRole("searchbox").fill("front");
        await answered;
        await dialog.getByRole("searchbox").fill("clara");
        await dialog.getByRole("button", { name: /Clara Muster/ }).click();
        for (const search of core.searches) expect(search.get("kinds")).toBe("user,group");
        expect(await dialog.getByRole("button", { name: /Front desk/ }).count()).toBe(0);
        expect(await offered(tab, dialog, "Clara Muster")).toEqual(["Use", "Manage"]);
        await levelButton(dialog, "Clara Muster").click();
        await tab.getByRole("menuitemradio", { name: /^Use/ }).getByText("Gets a private chat with the agent.").waitFor();
        await picture(tab, `agent-private-chats-${view.width}`);
        await tab.getByRole("menuitemradio", { name: /^Manage/ }).click();
        await clean(tab);
        await dialog.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
        await saved(tab);
        expect(core.calls).toEqual([
          { method: "POST", path: "", body: { principal: person(3), permission: "admin", expectedRevision: "r1" } },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [wide, phone])
    test(`${view.width} px: the last manager stays, and a person can be raised and another one removed`, async () => {
      const core = coreWith(...teamEntries());
      const { context, tab, errors, dialog } = await open(view, core, "?de");
      try {
        await dialog.waitFor();
        await levelButton(dialog, "Anna Berger").click();
        const remove = tab.getByRole("menuitem", { name: /Entfernen/ });
        await remove.getByText("Nur Anna Berger verwaltet.", { exact: false }).waitFor();
        expect(await remove.isDisabled()).toBe(true);
        expect(await tab.getByRole("menuitemradio", { name: /^Nutzen/ }).isDisabled()).toBe(true);
        await picture(tab, `agent-last-manager-${view.width}`);
        await tab.keyboard.press("Escape");
        await remove.waitFor({ state: "detached" });

        await levelButton(dialog, "Ben Muster").click();
        await tab.getByRole("menuitemradio", { name: /^Verwalten/ }).click();
        await levelButton(dialog, "Reception").click();
        await tab.getByRole("menuitem", { name: /Entfernen/ }).click();
        await dialog.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Speichern" }).click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Zugriff entziehen" }).click();
        await saved(tab);
        expect(core.calls).toEqual([
          { method: "PATCH", path: "/ben", body: { permission: "admin", expectedRevision: "r1" } },
          { method: "DELETE", path: "/desk", body: { expectedRevision: "r2" } },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("a refusal stands in the words of the server, and the same change can be tried again", async () => {
    const core = coreWith(...teamEntries());
    const { context, tab, dialog } = await open(wide, core);
    try {
      await dialog.waitFor();
      await levelButton(dialog, "Ben Muster").click();
      await tab.getByRole("menuitemradio", { name: /^Manage/ }).click();
      core.refuseNext = { status: 409, message: "Somebody else is changing access right now. Try again." };
      const bar = dialog.getByRole("region", { name: "Unsaved changes" });
      await bar.getByRole("button", { name: "Save" }).click();
      await bar.getByText("Somebody else is changing access right now. Try again.", { exact: false }).waitFor();
      expect(await result(tab)).toBeUndefined();
      await bar.getByRole("button", { name: "Try again" }).click();
      await saved(tab);
      expect(core.calls.map(({ path }) => path)).toEqual(["/ben", "/ben"]);
      expect(core.access.find(({ id }) => id === "ben")?.permission).toBe("admin");
    } finally {
      await context.close();
    }
  });

  test("after somebody else saved, the dialog says to load again, and then the change goes through", async () => {
    const core = coreWith(...teamEntries());
    const { context, tab, dialog } = await open(wide, core);
    const raiseBen = async () => {
      await dialog.waitFor();
      await levelButton(dialog, "Ben Muster").click();
      await tab.getByRole("menuitemradio", { name: /^Manage/ }).click();
      const bar = dialog.getByRole("region", { name: "Unsaved changes" });
      await bar.getByRole("button", { name: "Save" }).click();
      return bar;
    };
    try {
      // The dialog has read its list before somebody else saves.
      await levelButton(dialog, "Ben Muster").waitFor();
      core.access = core.access.filter(({ id }) => id !== "desk");
      core.revision += 1;
      const bar = await raiseBen();
      await bar.getByText(CHANGED_MEANWHILE, { exact: false }).waitFor();
      await picture(tab, "agent-changed-meanwhile-1440");
      // The same change starts from the same old state, so only loading again helps.
      const refused = tab.waitForResponse((response) => response.request().method() === "PATCH");
      await bar.getByRole("button", { name: "Try again" }).click();
      expect((await refused).status()).toBe(409);
      await bar.getByText(CHANGED_MEANWHILE, { exact: false }).waitFor();
      expect(core.access.find(({ id }) => id === "ben")?.permission).toBe("read");

      await tab.reload();
      await raiseBen();
      await saved(tab);
      expect(core.access.map(({ id, permission }) => `${id} ${permission}`)).toEqual(["anna admin", "ben admin"]);
    } finally {
      await context.close();
    }
  });

  test("a dialog whose list cannot be read does not open, and the page gets the reason", async () => {
    const core = { ...coreWith(), gone: "This agent does not exist, or you have no access to it." };
    const { context, tab, dialog } = await open(wide, core);
    try {
      await tab.waitForFunction(() => typeof (window as unknown as { result?: boolean | string }).result === "string");
      expect(await result(tab)).toBe("This agent does not exist, or you have no access to it.");
      expect(await dialog.count()).toBe(0);
    } finally {
      await context.close();
    }
  });
});
