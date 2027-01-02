import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { searchPrincipals } from "../../../../../../../packages/cloud/src/access/principal-search";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { iconSheet } from "../../../../../../../packages/ui/test/icon-font";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { statePlaces } from "../../../test/state-place";

// `/admin/filesv2` on v2 as the server sends it: the real `AdminLayout ui="v2"` with the Files administration, the
// admin bar with its five views beside it on a desk and in the shell's menu on the phone. Every state of the approved
// mockup (cloud-dev/files-admin-v2 v2) keeps the v2 layout rules at 1440 and 390 px. With CLOUD_FILES_ADMIN_SHOTS set to
// a folder, the pictures stay there.
const shots = process.env.CLOUD_FILES_ADMIN_SHOTS;
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../.."), componentRoots: [] });

const { defineApp } = await import("@k2b/cloud");
const { AdminLayout } = await import("@k2b/cloud/ssr");
const { default: FilesAdmin } = await import("./FilesAdmin.island");
const { filesAdminNav } = await import("./nav");
const fixtures = await import("./files-admin.fixture");
const settings = await import("@k2b/cloud/server/middleware/settings");
const spies = [stubRailSnapshot(), spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined)];

const app = defineApp({
  id: "filesv2",
  name: "Dateien",
  icon: "ti ti-folder",
  description: "Files admin fixture",
  baseUrl: "http://filesv2:3000",
  routes: ["/app/filesv2", "/admin/filesv2"],
});
const admin = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["admin", "user"],
  provider: "local",
  profile: "user",
  givenname: "Ben",
  sn: "Schulz",
  displayName: "Ben Schulz",
  mail: "ben@example.org",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
const states = {
  ...fixtures.storageStates,
  ...fixtures.shareStates,
  ...fixtures.templateStates,
  ...fixtures.settingsStates,
  ...fixtures.activityStates,
  ...fixtures.machineStates,
};
type Env = { Variables: { runtime: { apps: unknown[] }; user: typeof admin } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, adminHref: "/admin/filesv2", nav: { href: "/app/filesv2", section: "primary" } }] });
    c.set("user", admin);
    await next();
  })
  .get(
    "/admin/filesv2",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(AdminLayout, {
          c,
          ui: "v2",
          title: "Dateien",
          get children() {
            const data = states[(c.req.query("state") ?? "ablagen") as keyof typeof states]!();
            return createComponent(FilesAdmin, {
              nav: filesAdminNav(c, "location" in data ? data.location.view : data.view === "activity" ? "activity" : "settings"),
              clock: { now: fixtures.fixtureNow, dateConfig: { locale: "de", timeZone: "Europe/Berlin" } },
              data,
            });
          },
        }),
    ),
  );

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
let browser: Browser;
let css: string;
let fonts: string;
beforeAll(async () => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")],
    plugins: [tailwind],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  // the screen's own stylesheet, as the app's styles bring it
  css = (await build.outputs[0]!.text()) + (await Bun.file(resolve(import.meta.dir, "../../styles/admin.port.css")).text());
  fonts =
    (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "https://files.test/fonts/") +
    iconSheet("https://files.test/");
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

/** What each state must show, beyond the layout rules. */
const expectations: Record<string, (page: import("playwright").Page, phone: boolean) => Promise<void>> = {
  ablagen: async (page) => {
    await page.getByText("1,86 TB").first().waitFor({ state: "visible" });
    await page.getByText("1 persönliches Verzeichnis konnte nicht angelegt werden").waitFor({ state: "visible" });
  },
  "ablagen-detail": async (page, phone) => {
    await page.getByRole("heading", { name: "Ina Berg" }).waitFor({ state: "visible" });
    await page.getByText("Konflikt.").waitFor({ state: "visible" });
    if (!phone) {
      // The detail narrows the table. Its longest action must still fit inside every clipping ancestor.
      const retry = page.getByRole("table").getByRole("button", { name: "Erneut versuchen" });
      expect(
        await retry.evaluate((button) => {
          const box = button.getBoundingClientRect();
          for (let parent = button.parentElement; parent; parent = parent.parentElement) {
            if (getComputedStyle(parent).overflowX === "visible") continue;
            const clip = parent.getBoundingClientRect();
            if (box.left < clip.left - 1 || box.right > clip.right + 1) return false;
          }
          return true;
        }),
      ).toBe(true);
    }
  },
  anlage: async (page) => {
    await page.getByRole("heading", { name: "Persönliche Verzeichnisse" }).waitFor({ state: "visible" });
  },
  "archiv-leer": async (page) => {
    await page.getByText("Das Archiv ist leer").waitFor({ state: "visible" });
  },
  "ablagen-inhalt": async (page) => {
    await page.getByRole("heading", { name: "mira.sommer" }).waitFor({ state: "visible" });
  },
  "freigaben-detail": async (page) => {
    await page.getByRole("heading", { name: "Unterlagen Steuerberatung" }).waitFor({ state: "visible" });
  },
  uploads: async (page) => {
    await page.getByText("Transferbeleg ist nicht verfügbar").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  vorlagen: async (page) => {
    // a template nobody may use is for the administration only, in the waiting tone
    await page.getByText("Nur Administration").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  "einstellungen-unlesbar": async (page) => {
    await page.getByRole("alert").getByText("Die gespeicherte Konfiguration ist nicht lesbar").waitFor({ state: "visible" });
  },
  aktivitaet: async (page) => {
    await page.getByText("Entwurf alt.docx").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  "aktivitaet-leer": async (page) => {
    await page.getByText("Kein Eintrag passt zu diesen Filtern.").waitFor({ state: "visible" });
  },
  maschinen: async (page) => {
    await page.getByRole("heading", { name: "Ablage von Rechnungs-Agent" }).waitFor({ state: "visible" });
    // Each account has the picture or sign and the word that it has where somebody picks it.
    for (const [name, face, word] of [
      ["Rechnungs-Agent", ".k2-av", "Dienstkonto"],
      ["Empfang", ".k2-av", "Agent"],
      ["Etiketten", ".k2-mk .ti-code", "Dienstkonto einer App"],
    ] as const) {
      const row = page.locator(".fa-grow").filter({ hasText: name });
      expect(await row.locator(".fa-word").textContent()).toBe(word);
      expect(await pickerWord(name)).toBe(word);
      expect(await row.locator(face).count()).toBe(1);
    }
    expect(await page.locator(".fa-grow").filter({ hasText: "Buchhaltung" }).locator(".k2-mk .ti-users-group").count()).toBe(1);
  },
  fehler: async (page) => {
    await page.getByText("Filegate ist gerade nicht erreichbar.").waitFor({ state: "visible" });
  },
};

/** What the picker says under an account of the list, when Core answers the search with the same account. */
const pickerWord = async (name: string) => {
  const entry = fixtures.machineStates.maschinen!().machines?.grants?.items.find((item) => item.displayName === name);
  if (entry?.principal.type !== "service_account") throw new Error(`No account is called ${name}`);
  const { serviceAccountKind: kind, serviceAccountDescription: description = null, principal } = entry;
  const handle = kind === "code" ? "code-abcdefghjk" : undefined;
  const answer = {
    items: [{ kind: "service_account", serviceAccount: { id: principal.serviceAccountId, name, kind, description, handle } }],
  };
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json(answer), { preconnect: globalThis.fetch.preconnect }),
  );
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new URL("https://files.test/admin/filesv2") } });
  try {
    const found = await searchPrincipals(
      handle ?? name,
      { target: { type: "filesv2.storage", id: crypto.randomUUID() }, allowAuthenticated: false },
      new AbortController().signal,
      "de",
    );
    return found[0]?.description;
  } finally {
    if (before) Object.defineProperty(globalThis, "window", before);
    else Reflect.deleteProperty(globalThis, "window");
    fetched.mockRestore();
  }
};

/** An empty, failed or closed place is one motif in the middle with one sentence. */
const places: Record<string, [motif: string, ...words: string[]]> = {
  leer: ["search", "Keine Ablage passt zu „Lagerhalle“. Du kannst die Suche leeren."],
  "ablagen-gefiltert": ["filter", "Keine Ablage hat diesen Zustand. Du kannst die Filter zurücksetzen."],
  "archiv-leer": ["folder", "Das Archiv ist leer."],
  "archiv-kein-treffer": ["search", "Im Archiv passt nichts zu „Lagerhalle“. Du kannst die Suche leeren."],
  "ordner-leer": ["folder", "Dieser Ordner ist leer."],
  "bereich-aus": ["offline", "Dieser Bereich ist aus, du kannst ihn aber in den Einstellungen einschalten."],
  fehler: ["error", "Filegate ist gerade nicht erreichbar. Erneut versuchen"],
  "freigaben-leer": ["welcome", "Noch keine öffentlichen Links."],
  "uploads-leer": ["done", "Keine ungeklärten Uploads."],
  "vorlagen-leer": ["welcome", "Für neue Dateien kannst du eine Vorlage anlegen."],
  "vorlagen-kein-treffer": ["search", "Keine Vorlage passt zu „Lieferschein“. Du kannst die Suche leeren."],
  "maschinen-leer": ["welcome", "Für ein Dienstkonto kannst du eine eigene Ablage erstellen."],
  "aktivitaet-leer": ["filter", "Kein Eintrag passt zu diesen Filtern. Du kannst die Filter zurücksetzen."],
  "aktivitaet-weiter": ["search", "Bisher passt nichts, du kannst aber ältere Einträge laden."],
  "aktivitaet-fehler": ["error", "Die Aktivität konnte nicht geladen werden. Erneut versuchen"],
};

for (const state of Object.keys(states))
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`the Files administration keeps the v2 rules at ${width} px (${state})`, async () => {
      const response = await server.request(`/admin/filesv2?state=${state}`, { headers: { "accept-language": "de" } });
      expect(response.status).toBe(200);
      const phone = width < 600;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.route("https://files.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          // The server's picture only: its islands' code is not built here.
          if (path === "/admin/filesv2")
            return route.fulfill({
              contentType: "text/html",
              body: await new HTMLRewriter()
                .on("script", { element: (element) => void element.remove() })
                .transform(response)
                .text(),
            });
          if (path === "/branding/logo")
            return route.fulfill({
              contentType: "image/svg+xml",
              body: Buffer.from(
                await Bun.file(resolve(import.meta.dir, "../../../../../../../packages/cloud/public/logo.svg")).arrayBuffer(),
              ),
            });
          if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
            return route.fulfill({ body: Buffer.from(await Bun.file(resolve(uiDist, `.${path}`)).arrayBuffer()) });
          return route.fulfill({ status: 404, body: "" });
        });
        await page.goto("https://files.test/admin/filesv2");
        await page.addStyleTag({ content: css });
        await page.addStyleTag({
          content: await Bun.file(resolve(import.meta.dir, "../../../../../../../packages/ui/src/v2/v2.css")).text(),
        });
        await page.addStyleTag({ content: fonts });
        await settled(page);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: join(shots, `files-admin-${state}-light-${width}.png`) });
        }
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        // nothing reaches past the screen's edge: long names and paths are cut with an ellipsis
        const wide = await page
          .locator(".fa")
          .first()
          .evaluate((root) =>
            [...root.querySelectorAll<HTMLElement>("*")]
              .filter((element) => {
                if (
                  element.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1 ||
                  element.getClientRects().length === 0
                )
                  return false;
                // what a clipping box around it cuts (an ellipsis) does not reach past the edge
                for (let box = element.parentElement; box && box !== root; box = box.parentElement)
                  if (getComputedStyle(box).overflowX !== "visible") return false;
                return true;
              })
              .map((element) => element.className || element.tagName)
              .slice(0, 5),
          );
        expect({ width, wide }).toEqual({ width, wide: [] });
        await expectations[state]?.(page, phone);
        const [motif, ...words] = places[state] ?? [];
        expect(await statePlaces(page)).toEqual(motif ? [{ motifs: 1, motif, words, centred: true }] : []);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
