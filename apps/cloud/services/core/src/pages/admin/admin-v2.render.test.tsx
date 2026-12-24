import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

// The v2 admin screens as the server renders them: the first picture holds the data, the admin bar with the open
// entry, and no loading placeholder.
const root = mkdtempSync(resolve(tmpdir(), "core-admin-v2-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { LocaleProvider } = await import("@k2b/ui");
const { adminNavFixture } = await import("./admin-v2.fixture");
const { default: BaseScreen } = await import("./base/BaseScreen");
const { generalSections } = await import("./base/sections");
const { fixtureEntries } = await import("./base/BaseArea.browser-fixture");
const { default: AnnouncementsScreen } = await import("./announcements/AnnouncementsScreen");
const { default: AppsScreen } = await import("./apps/AppsScreen");
const { FIXTURE_NOW, fixtureApps } = await import("./apps/AdminApps.fixture-data");
const { deriveApp, parseAppsQuery, sortApps } = await import("./apps/model");

const announcement = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  version: 3,
  kind: "banner" as const,
  title: "Wartung am Samstag",
  body: "Am Samstag ist die Cloud von 8 bis 9 Uhr nicht erreichbar.",
  tone: "warning" as const,
  publishedAt: "2026-11-20T08:00:00.000Z",
  expiresAt: "2026-11-29T08:00:00.000Z",
  createdAt: "2026-11-20T08:00:00.000Z",
  updatedAt: "2026-11-20T08:00:00.000Z",
  createdBy: null,
  updatedBy: null,
  state: "active" as const,
  published: "20.11.2026, 09:00",
  expires: "29.11.2026, 09:00",
};

const dom = createDomTestHarness();
dom.cleanup();
const parser = new dom.window.DOMParser();

const render = (screen: () => JSX.Element) => {
  const html = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return screen();
      },
    }),
  );
  const body = parser.parseFromString(html, "text/html").body;
  for (const element of body.querySelectorAll("*")) element.after(" ");
  return { body, text: body.textContent?.replace(/\s+/g, " ") ?? "" };
};
const loaders = (body: { querySelectorAll(selector: string): { length: number } }) =>
  body.querySelectorAll('[data-k2-part="Loading"], [aria-busy="true"]').length;

describe("v2 admin screens on the server", () => {
  test("a Base section shows its fields, values and sources, the footer save and the legacy list from the server", () => {
    const { body, text } = render(() =>
      createComponent(BaseScreen, {
        nav: adminNavFixture("/admin/base", [
          { label: "Allgemein", icon: "adjustments", href: "/admin/base", nested: true, current: true },
        ]),
        section: "general",
        groups: ["app", "rsql"],
        sections: generalSections("de"),
        entries: fixtureEntries("normal").filter((entry) => ["app", "rsql"].includes(entry.group)),
        legacy: [{ key: "mail.old_relay_host", updatedAt: null, decryptable: true, updated: "02.03.2025, 09:00" }],
      }),
    );
    expect(text).toContain("Grundeinstellungen");
    expect(text).toContain("Name und Zeichen");
    expect(text).toContain("Datenbankverbindung für Apps");
    expect(body.querySelector('input[value="http://rsql:8080"]')).not.toBeNull();
    expect(body.querySelector('input[value="Beispiel Cloud"]')).not.toBeNull();
    // Save stands in the form's footer from the server's first picture, off until the form has changes
    expect(text).toContain("Speichern");
    expect(text).toContain("Auf Standard zurücksetzen");
    expect(text).toContain("mail.old_relay_host");
    expect(text).toContain("Einstellungen-Cache leeren");
    expect(body.querySelector('[data-k2-part="Nav.Item"][aria-current="page"]')?.textContent).toContain("Allgemein");
    expect(loaders(body)).toBe(0);
  });
  test("announcements list their entries with state and times; the address opens one as a form beside the list", () => {
    const list = render(() =>
      createComponent(AnnouncementsScreen, {
        nav: adminNavFixture("/admin/announcements"),
        rows: [announcement],
        open: null,
        timeZone: "Europe/Berlin",
      }),
    );
    expect(list.text).toContain("Wartung am Samstag");
    expect(list.text).toContain("20.11.2026, 09:00");
    expect(list.text).toContain("Neue Ankündigung");
    expect(list.body.querySelector('[data-k2-part="Field"]')).toBeNull();
    expect(loaders(list.body)).toBe(0);
    const open = render(() =>
      createComponent(AnnouncementsScreen, {
        nav: adminNavFixture("/admin/announcements"),
        rows: [announcement],
        open: announcement.id,
        timeZone: "Europe/Berlin",
      }),
    );
    expect(open.body.querySelector('input[value="Wartung am Samstag"]')).not.toBeNull();
    expect(open.text).toContain("Löschen");
    const empty = render(() =>
      createComponent(AnnouncementsScreen, {
        nav: adminNavFixture("/admin/announcements"),
        rows: [],
        open: "new",
        timeZone: "Europe/Berlin",
      }),
    );
    expect(empty.text).toContain("Noch keine Ankündigungen");
    expect(empty.text).toContain("Erstellen");
  });

  test("apps list every app with its state and first problem from the server, without an open app", () => {
    const apps = sortApps(fixtureApps().map(deriveApp), "de");
    const { body, text } = render(() =>
      createComponent(AppsScreen, {
        nav: adminNavFixture("/admin/apps", [
          { label: "Registrierte Apps", icon: "apps", href: "/admin/apps", nested: true, current: true },
          { label: "Navigation", icon: "layout-sidebar", href: "/admin/apps/navigation", nested: true },
        ]),
        data: {
          locale: "de",
          dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
          now: FIXTURE_NOW,
          query: parseAppsQuery({}),
          list: { state: "ok", apps, issues: [], unchecked: 0, logsHref: null },
          app: null,
          detail: null,
        },
      }),
    );
    // the count leads; how many run is the State column's, so the status row does not repeat it
    expect(body.querySelector('[data-k2-part="StatusRow"]')?.textContent).toStartWith("11 Apps");
    expect(text).not.toContain("laufen nicht");
    expect(body.querySelectorAll("tbody tr").length).toBe(apps.length);
    expect(text).toContain("Fehlerquote 4,3% in 24 h");
    expect(body.querySelector('a[href="/admin/apps?app=grids"]')).not.toBeNull();
    expect(body.querySelector('[data-k2-part="Nav.Item"][aria-current="page"]')?.textContent).toContain("Registrierte Apps");
    expect(loaders(body)).toBe(0);
  });
});
