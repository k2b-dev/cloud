import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { cloudShellSheets } from "../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, launchHookMs, settled } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import * as linux from "../../backend/accounts/linux";
import * as me from "../../backend/me";
import type { AccountScreenProps } from "./AccountScreen";
import { GRACE, GRACE_SOON, IDENTITIES, TODAY } from "./account-fixture";

// The own account page and the administrators' Linux IDs in the real shell, from an invented account: the first HTML
// with the shell's own stylesheets, and what a click opens through the real screen. They keep the v2 layout rules at
// 1440 and 390 px. `CLOUD_FREEIPA_ACCOUNT_SHOTS=<dir>` also saves what the window shows, light and at 1440 dark.
const root = mkdtempSync(join(tmpdir(), "freeipa-account-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { accountPage } = await import("./account.page");
const { linuxPage } = await import("../linux/linux.page");
const shots = process.env.CLOUD_FREEIPA_ACCOUNT_SHOTS;
const ui = resolve(import.meta.dir, "../../../../ui");

const grace: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "ghopper",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Grace",
  sn: "Hopper",
  displayName: "Grace Hopper",
  mail: "grace.hopper@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

// This app as the registry lists it, so the admin navigation has its entry and the page its colour.
const runtime = {
  apps: [
    {
      id: "freeipa",
      name: "FreeIPA",
      icon: "ti ti-server",
      description: "",
      adminHref: "/admin/freeipa",
      routes: ["/admin/freeipa", "/app/freeipa", "/share/freeipa"],
      appearance: { accent: "#7e22ce" },
    },
  ],
} as unknown as CloudRuntime;

type Visit = { path: string; account?: me.MeResult<me.OwnAccount> };

/** The first HTML of a visit, as the pages render it from the invented account. */
const firstHtml = async (visit: Visit) => {
  const spies = [
    stubRailSnapshot(),
    spyOn(me, "ownAccount").mockResolvedValue(visit.account ?? { ok: true, data: GRACE }),
    spyOn(me.meDeps, "expiryDays").mockResolvedValue(365),
    spyOn(linux, "listLinuxIdentities").mockResolvedValue({ identities: IDENTITIES, next: null, storedAt: TODAY.toISOString() }),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user: grace });
      c.set("user", grace);
      c.set("runtime", runtime);
      await next();
    });
    app.get("/app/freeipa/me", ...accountPage);
    app.get("/admin/freeipa/linux-identities", ...linuxPage);
    const response = await app.request(visit.path, { headers: { "Accept-Language": "de" } });
    expect(response.status).toBe(200);
    return await response.text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The screen of this page, built for the browser: the harness renders it into the page's island. */
const buildShellHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "AccountScreen.shell-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-freeipa-account-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "Account shell harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  setSystemTime(TODAY);
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "freeipa", css: resolve(import.meta.dir, "../../styles/app.css"), v2Page: true }, import.meta.dir),
  );
  harness = await buildShellHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  setSystemTime();
  await browser?.close();
});

const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Measures the open page and saves its picture; at 1440 also dark. */
const check = async (tab: Page, name: string, width: number, rootSelector: string) => {
  const layout = await measureV2Layout(tab, { root: rootSelector });
  expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
  expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (!shots) return;
  await tab.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
  if (width !== 1440) return;
  await tab.evaluate(() => document.documentElement.classList.replace("light", "dark"));
  await settled(tab);
  await tab.screenshot({ path: join(shots, `${name}-dark-${width}.png`) });
};

const failure = (code: me.MeErrorCode): me.MeResult<me.OwnAccount> => ({ ok: false, error: { code, message: code, status: 404 } });

describe("the own FreeIPA account in the Cloud shell", () => {
  test("the first pictures keep the v2 rules at 1440 and 390 px", async () => {
    const cases: [string, Visit][] = [
      ["01-konto", { path: "/app/freeipa/me" }],
      ["02-konto-bald", { path: "/app/freeipa/me", account: { ok: true, data: GRACE_SOON } }],
      ["03-konto-verwaltung", { path: "/app/freeipa/me", account: { ok: true, data: { ...GRACE, extend: "off" } } }],
      ["04-kein-freeipa", { path: "/app/freeipa/me", account: failure("not_freeipa") }],
      ["05-nicht-erreichbar", { path: "/app/freeipa/me", account: failure("unavailable") }],
      ["10-linux-ids", { path: "/admin/freeipa/linux-identities" }],
    ];
    for (const [name, visit] of cases) {
      const html = await firstHtml(visit);
      for (const width of [1440, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: visit.path, html, width });
        try {
          await check(tab, name, width, "[data-k2-workspace]");
          if (name === "01-konto" && width === 1440) {
            expect(await tab.locator('[aria-current="page"]').first().innerText()).toBe("Mein Konto");
            // Linux stands beside the sections on a wide page, below them on the phone
            const [main, linuxBox] = await Promise.all([tab.locator(".fa-main").boundingBox(), tab.locator(".fa-ctx").boundingBox()]);
            expect(linuxBox!.x).toBeGreaterThan(main!.x + main!.width - 1);
          }
          if (name === "01-konto" && width === 390) {
            const [main, linuxBox] = await Promise.all([tab.locator(".fa-main").boundingBox(), tab.locator(".fa-ctx").boundingBox()]);
            expect(linuxBox!.y).toBeGreaterThan(main!.y + main!.height - 1);
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 300_000);

  test("what the page opens: adding a key with a sign-in, a wrong key, removing, a wrong password, a saved field", async () => {
    const html = await firstHtml({ path: "/app/freeipa/me" });
    const props: AccountScreenProps = { initial: { account: GRACE }, today: "2026-12-07", extendTo: "2027-12-07T23:59:59.000Z" };
    const pasted = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGraceNewLaptopKey0000000000000000000000000000 grace@laptop";
    const cases = [
      ["06-schluessel-anmelden", "[role=dialog]", { status: 403, body: { code: "reauthenticate" } }],
      ["07-schluessel-ungueltig", "[role=dialog]", { status: 400, body: { code: "key_invalid" } }],
      ["08-entfernen", "[role=alertdialog]", null],
      ["09-passwort-falsch", "[role=dialog]", null],
      ["11-gespeichert", "[data-k2-workspace]", null],
    ] as const;
    for (const [name, rootSelector, keyAnswer] of cases) {
      for (const width of [1440, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, {
          path: "/app/freeipa/me",
          html,
          width,
          extra: {
            html: `<script type="application/json" id="harness-props">${json(props)}</script><script src="/__shell-harness.js"></script>`,
            files: {
              "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
              ...(keyAnswer
                ? {
                    "POST /api/freeipa/me/ssh-keys": {
                      type: "application/json",
                      status: keyAnswer.status,
                      body: JSON.stringify(keyAnswer.body),
                    },
                  }
                : {}),
              "POST /api/freeipa/me/password": { type: "application/json", status: 400, body: JSON.stringify({ code: "wrong_password" }) },
              "PATCH /api/freeipa/me/contact": {
                type: "application/json",
                body: JSON.stringify({ ...GRACE, address: { ...GRACE.address, street: "Lindenallee 14" } }),
              },
            },
          },
        });
        try {
          if (name === "06-schluessel-anmelden" || name === "07-schluessel-ungueltig") {
            await tab.getByRole("button", { name: "Schlüssel hinzufügen" }).click();
            await tab.getByRole("dialog").getByRole("textbox").fill(pasted);
            await tab.getByRole("dialog").getByRole("button", { name: "Hinzufügen" }).click();
            if (name === "06-schluessel-anmelden") {
              await tab.getByRole("dialog").getByRole("button", { name: "Erneut anmelden" }).waitFor();
              expect(await tab.getByText("Bestätige zuerst, dass du es bist").count()).toBe(1);
            } else await tab.getByText("Der öffentliche SSH-Schlüssel ist ungültig.", { exact: false }).waitFor();
          } else if (name === "08-entfernen") {
            await tab.getByRole("button", { name: "grace@thinkpad entfernen" }).click();
            await tab.getByRole("alertdialog").waitFor();
            expect(await tab.getByRole("alertdialog").innerText()).toContain(
              "Mit grace@thinkpad meldest du dich danach nicht mehr per SSH an.",
            );
          } else if (name === "09-passwort-falsch") {
            await tab.getByRole("button", { name: "Passwort ändern" }).click();
            const dialog = tab.getByRole("dialog");
            await dialog.getByLabel("Aktuelles Passwort").fill("falsch");
            await dialog.getByLabel("Neues Passwort", { exact: true }).fill("ein langes neues Passwort");
            await dialog.getByLabel("Neues Passwort wiederholen").fill("ein langes neues Passwort");
            await dialog.getByRole("button", { name: "Passwort ändern" }).click();
            await tab.getByText("Das aktuelle Passwort ist falsch.").waitFor();
          } else {
            const street = tab.getByRole("textbox", { name: "Straße" });
            await street.fill("Lindenallee 14");
            await street.press("Tab");
            await tab.getByRole("status").filter({ hasText: "Gespeichert" }).waitFor();
          }
          await settled(tab);
          await check(tab, name, width, rootSelector);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 300_000);

  test("after a refusal the page recovers: a corrected password, an extend tried again, other sign-ins ended after a reload", async () => {
    const html = await firstHtml({ path: "/app/freeipa/me", account: { ok: true, data: GRACE_SOON } });
    const props: AccountScreenProps = { initial: { account: GRACE_SOON }, today: "2026-12-07", extendTo: "2027-12-07T23:59:59.000Z" };
    const { context, tab, errors } = await openShellPage(browser, assets, {
      path: "/app/freeipa/me",
      html,
      width: 1440,
      extra: {
        html: `<script type="application/json" id="harness-props">${json(props)}</script><script src="/__shell-harness.js"></script>`,
        files: { "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness } },
      },
    });
    // each API answers its queue in turn, then its last answer again
    const answers: Record<string, { status: number; body: unknown }[]> = {
      "/api/freeipa/me/password": [
        { status: 400, body: { code: "wrong_password" } },
        { status: 503, body: { code: "sign_out_others_failed" } },
      ],
      "/api/freeipa/me/extend": [
        { status: 503, body: { code: "unavailable" } },
        { status: 200, body: { ...GRACE_SOON, expiresAt: "2027-12-07T23:59:59.000Z" } },
      ],
      "/api/core/me/sign-ins/sign-out-others": [{ status: 200, body: { signInAgain: false } }],
    };
    const asked: string[] = [];
    await tab.route(`**/api/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      const queue = answers[path];
      if (!queue) return route.fallback();
      asked.push(path);
      const answer = queue.length > 1 ? queue.shift()! : queue[0]!;
      return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
    });
    try {
      // the extend fails, the toast tries again, and the head shows the new end
      await tab.getByRole("button", { name: /^Verlängern bis/ }).click();
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByText("Verlängert", { exact: true }).waitFor();
      await tab.getByText(/Dein Konto gilt jetzt bis/).waitFor();
      expect(asked.filter((path) => path.endsWith("/extend"))).toHaveLength(2);

      // a wrong current password, corrected: the dialog sends again
      await tab.getByRole("button", { name: "Passwort ändern" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByLabel("Aktuelles Passwort").fill("falsch");
      await dialog.getByLabel("Neues Passwort", { exact: true }).fill("ein langes neues Passwort");
      await dialog.getByLabel("Neues Passwort wiederholen").fill("ein langes neues Passwort");
      await dialog.getByRole("button", { name: "Passwort ändern" }).click();
      await tab.getByText("Das aktuelle Passwort ist falsch.").waitFor();
      await dialog.getByLabel("Aktuelles Passwort").fill("richtig");
      await dialog.getByRole("button", { name: "Passwort ändern" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(asked.filter((path) => path.endsWith("/password"))).toHaveLength(2);

      // the password changed, the other sign-ins did not end: the way to end them survives a reload
      const notice = tab.getByText("Passwort geändert, andere Anmeldungen sind aber noch aktiv");
      await notice.waitFor();
      expect(new URL(tab.url()).searchParams.get("signOutOthers")).toBe("retry");
      await tab.reload();
      await tab.waitForSelector("body[data-ready]", { state: "attached" });
      await notice.waitFor();
      await tab.getByRole("button", { name: "Andere Anmeldungen beenden" }).click();
      await tab.getByText("Andere Anmeldungen beendet").waitFor();
      await notice.waitFor({ state: "detached" });
      expect(new URL(tab.url()).searchParams.has("signOutOthers")).toBe(false);
      expect(asked.filter((path) => path.endsWith("/sign-out-others"))).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);
});
