import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { LocaleProvider } from "@k2b/ui";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "pulse-screens-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: StartScreen } = await import("./StartScreen");
const { default: DeletingScreen } = await import("./DeletingScreen");
const { default: SourcesScreen } = await import("./SourcesScreen");
const { default: SqlScreen } = await import("./SqlScreen");
const { default: SettingsScreen } = await import("./SettingsScreen");
const { default: AdminScreen } = await import("../admin/AdminScreen");
const { fixtureAdminBases, fixtureAdminNav, fixturePolicy, fixtureTargets } = await import("../admin/admin-fixtures");
const { FIXTURE_NOW, figuresOf, fixtureAccess, fixtureBases, fixtureNav, fixtureSources, sourcesProps } = await import("./fixtures");
const { sqlTestLimits } = await import("../workspace/sql-test-fixtures");

const dom = createDomTestHarness();
dom.cleanup();
const parser = new dom.window.DOMParser();

/** The server's first picture: its text as a person reads it, and how many loading states it shows. */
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
  const states = [...body.querySelectorAll(".k2-state")].map((state) => ({
    picture: state.querySelector(".k2-ill")?.getAttribute("data-name"),
    action: state.querySelector(".k2-state-text .k2-state-inline")?.textContent,
  }));
  const loading = body.querySelectorAll('[data-k2-part="Loading"]').length;
  // a place where a long value may break (`<wbr>`) is no space
  for (const element of body.querySelectorAll(":not(wbr)")) element.after(" ");
  // the fields by their names, which are no text of the page
  const fields = [...body.querySelectorAll("input")].map((input) => input.getAttribute("aria-label") ?? input.getAttribute("placeholder"));
  return { text: body.textContent?.replace(/\s+/g, " ") ?? "", loading, fields, states };
};
const baseId = fixtureBases[0]!.id;
const frame = { nav: fixtureNav(), baseId, baseName: fixtureBases[0]!.name, sourceCount: 4 };

describe("Pulse pages on the server", () => {
  test("the start before the first base offers Neue Basis and names the deletions its admin follows", () => {
    const first = render(() => createComponent(StartScreen, { deleting: [] }));
    expect(first.text).toContain("Leg deine erste Basis an");
    expect(first.text).toContain("Neue Basis");
    expect(first.text).not.toContain("Testbasis Herbst");
    expect(first.loading).toBe(0);
    const admin = render(() => createComponent(StartScreen, { deleting: fixtureNav().deleting }));
    expect(admin.text).toContain("Wird gelöscht");
    expect(admin.text).toContain("Testbasis Herbst");
    // the stopped deletion has its word and its retry from the first picture on; the running one stands under the
    // head that already says it, with no sentence of its own
    expect(admin.text).toContain("Fehlgeschlagen");
    expect(admin.text).toContain("Erneut versuchen");
    expect(admin.text).not.toContain("im Hintergrund");
  });

  test("the sidebar of a base lists the bases and the deletions under Wird gelöscht", () => {
    const page = render(() => createComponent(SourcesScreen, sourcesProps()));
    expect(page.text).toContain("Wird gelöscht");
    expect(page.text).toContain("Altes Lager");
    expect(page.text).not.toContain("Alle Basen");
  });

  test("a base in deletion renders its page in the frame, with its state and the way to resume", () => {
    const nav = fixtureNav();
    const page = render(() => createComponent(DeletingScreen, { nav, base: nav.deleting[1]! }));
    expect(page.text).toContain("Altes Lager");
    // its state as dot and word, without a sentence that only repeats it
    expect(page.text).toContain("Fehlgeschlagen");
    expect(page.text).not.toContain("Die Basis konnte nicht gelöscht werden.");
    expect(page.text).toContain("Erneut versuchen");
    expect(page.text).toContain("Webshop");
    expect(page.loading).toBe(0);
  });

  test("each source row says when its last values came: overdue with how long ago, a new one never, a fine one its time", () => {
    const page = render(() => createComponent(SourcesScreen, sourcesProps()));
    expect(page.text).toContain("Letzter Eingang");
    // the printer's last values came at 10:39, three fetches of one minute ago
    expect(page.text).toContain("10:39 · vor 3 Minuten");
    // the hall light has never delivered; the switch delivered at 10:41, within its interval
    expect(page.text).toContain("noch nie");
    expect(page.text).toContain("10:41");
    expect(page.text).not.toContain("10:41 · vor");
    // the phone's second line answers the same: the kind and the last input
    expect(page.text).toContain("Metrikendpunkt · letzter Eingang 10:41");
    // under each name on the desktop: the kind and how often it fetches or is expected (concept v3, image 01)
    expect(page.text).toContain("Metrikendpunkt · alle 60 s");
    // and each row draws its input per hour over the last day, named in words for assistive technology
    expect(page.text).toContain("Eingang je Stunde");
  });

  test("the sources head says whether everything arrives, then what needs attention, the list and the open source", () => {
    const page = render(() => createComponent(SourcesScreen, sourcesProps({ open: "s7Ee8Ff9" })));
    // the printer fails: one source needs attention; the newest values came a minute ago, the day's entries summed
    expect(page.text).toContain("1 Quelle braucht Aufmerksamkeit");
    expect(page.text).toContain("letzter Eingang vor 1 Minute");
    expect(page.text).toContain("Einträge heute");
    // the attention list names the failing source and the fired alerts; the alerts have no block of their own
    expect(page.text).toContain("Braucht Aufmerksamkeit");
    expect(page.text).toContain("Drucker Halle 2: seit 10:40 kommt nichts an");
    expect(page.text).toContain("Alarm „CPU Werkstatt“ ausgelöst");
    expect(page.text).not.toContain("Werte heute");
    // the open source: its state line and the red block of what does not arrive, with the reason (concept v3, image 02)
    expect(page.text).toContain("Was nicht ankommt");
    expect(page.text).toContain("Liefert seit 10:40 keine Werte");
    expect(page.text).toContain("angelegt von Felix Thal");
    expect(page.text).toContain("Werte je Minute");
    // the address stands in the open source, breakable at its slashes
    expect(page.text).toContain("10.0.0.12:9100");
    expect(page.text).toContain("Letzte Abrufe");
    expect(page.text).toContain("Zeitüberschreitung");
    expect(page.loading).toBe(0);
  });

  test("every source delivering and no alert: the head says all arrive and nothing needs attention", () => {
    const sources = fixtureSources.filter((source) => source.enabled && !source.status.lastError && source.status.newestDataAt);
    const props = sourcesProps({ sources, alerts: [] });
    const page = render(() => createComponent(SourcesScreen, { ...props, initialFigures: figuresOf(sources, FIXTURE_NOW) }));
    expect(page.text).toContain(`Alle ${sources.length} Quellen empfangen`);
    expect(page.text).not.toContain("Braucht Aufmerksamkeit");
  });

  test("someone who only reads the base sees no deed they cannot take, and the line that says why", () => {
    const props = sourcesProps({ open: "s7Ee8Ff9" });
    const page = render(() => createComponent(SourcesScreen, { ...props, initialPermissions: { write: false, admin: false } }));
    expect(page.text).toContain("Du kannst diese Basis lesen.");
    expect(page.text).not.toContain("Neue Quelle");
    expect(page.text).not.toContain("Jetzt abrufen");
    // what the source is and why it fails still stand
    expect(page.text).toContain("Liefert seit 10:40 keine Werte");
  });

  test("a base without sources says so in its head and offers the ways to its first data", () => {
    const page = render(() => createComponent(SourcesScreen, sourcesProps({ sources: [], alerts: [] })));
    expect(page.text).toContain("Noch keine Daten in „Betrieb Werkstatt Nord“");
    expect(page.text).toContain("Woher kommen die Daten?");
    expect(page.text).toContain("Ein Server oder Skript sendet sie");
    expect(page.text).toContain("Pulse holt Messwerte ab");
  });

  test("a store that does not answer is the head's sentence, with what it means for new data", () => {
    const page = render(() => createComponent(SourcesScreen, sourcesProps({ storeDown: true, alerts: [] })));
    expect(page.text).toContain("Datenspeicher nicht erreichbar");
    expect(page.text).not.toContain("Quellen empfangen");
    // the list is from before the store went away: nothing in it asks for a deed (concept v3, image 10)
    expect(page.text).not.toContain("Braucht Aufmerksamkeit");
  });

  test("the SQL console renders the draft from the address with its parameter", () => {
    const route = { view: "sql" as const, sourceId: "", sql: "SELECT :host", params: { host: "srv-01" } };
    const page = render(() =>
      createComponent(SqlScreen, {
        ...frame,
        route,
        snapshot: { limits: sqlTestLimits, error: null },
      }),
    );
    expect(page.text).toContain("Tabellen");
    expect(page.text).toContain("Verlauf");
    expect(page.text).toContain("events");
    expect(page.text).not.toContain("Gespeicherte Abfragen");
    expect(page.text).toContain(":host");
    expect(page.text).not.toContain("{action}");
    expect(page.text).toContain("Ausführen");
    expect(page.loading).toBe(0);
  });

  test("settings render every tab on the server; a member reads who administers the base", () => {
    for (const tab of ["general", "members", "retention", "usage", "danger"] as const) {
      const page = render(() =>
        createComponent(SettingsScreen, {
          nav: fixtureNav(),
          base: fixtureBases[0]!,
          tab,
          canAdmin: tab !== "usage",
          admins: ["Jana Petersen"],
          maxRawRetentionDays: 365,
          access: fixtureAccess,
          limits: sqlTestLimits,
        }),
      );
      // the browser loads the service accounts of the base: one loading state in their own section, by design
      expect(page.loading).toBe(tab === "members" ? 1 : 0);
      // an entry at rest gives no access, so the row says that instead of its level
      if (tab === "members") expect(page.text.match(/Ruht: Dieser Eintrag gibt gerade keinen Zugriff\./g)).toHaveLength(1);
      if (tab === "usage") expect(page.text).toContain("Jana Petersen");
      if (tab === "general") expect(page.text).toContain("b7Kq2mX9");
      // the form's deeds stand in the head from the server's first picture on, so nothing moves when the island starts
      if (tab === "general" || tab === "retention") expect(page.text).toContain("Speichern");
      if (tab === "danger") expect(page.text).toContain("Basis löschen");
    }
  });

  test("the members are one row each with what they are and their level, and the number above says as many", () => {
    const members = (access: typeof fixtureAccess | null) =>
      render(() =>
        createComponent(SettingsScreen, {
          nav: fixtureNav(),
          base: fixtureBases[0]!,
          tab: "members",
          canAdmin: true,
          admins: [],
          maxRawRetentionDays: 365,
          access,
          limits: null,
        }),
      );
    const [jana, , mira] = fixtureAccess;
    const page = members([
      ...fixtureAccess,
      // a second, weaker grant of the same person and a denial are no rows of their own, the account of an object is one
      { ...mira!, id: "00000000-0000-4000-8000-0000000000c1", permission: "read" },
      {
        ...jana!,
        id: "00000000-0000-4000-8000-0000000000c2",
        principal: { type: "user", userId: "00000000-0000-4000-9000-0000000000c2" },
        permission: "none",
        displayName: "Kai Ohne",
      },
      {
        ...jana!,
        id: "00000000-0000-4000-8000-0000000000c3",
        principal: { type: "service_account", serviceAccountId: "00000000-0000-4000-9000-0000000000c3" },
        displayName: "Waage im Lager",
        serviceAccountKind: "resource_bound",
      },
    ]);
    expect(page.text).toMatch(/Personen und Gruppen 10 /);
    for (const row of [
      "Jana Petersen Person Verwalten",
      "Mira Aydın Person Bearbeiten",
      "Werkstatt-Team Gruppe Ansehen",
      "Messwerte-Agent Dienstkonto Bearbeiten",
      "Alle angemeldeten Personen Ansehen",
      "Waage im Lager Dienstkonto Verwalten",
    ])
      expect(page.text).toContain(row);
    expect(page.text).not.toContain("Kai Ohne");
    const failed = members(null);
    expect(failed.text).toContain("Der Zugriff konnte nicht geladen werden");
    expect(failed.text).not.toMatch(/Personen und Gruppen \d/);
  });

  test("the administration renders its sections; ClickHouse-backed parts load after the page", () => {
    const store = render(() =>
      createComponent(AdminScreen, {
        nav: fixtureAdminNav("store"),
        view: "store",
        store: { configured: true, url: "http://clickhouse:8123", user: "pulse", passwordSet: true },
        policy: null,
        bases: null,
        targets: null,
      }),
    );
    expect(store.text).toContain("http://clickhouse:8123");
    const bases = render(() =>
      createComponent(AdminScreen, {
        nav: fixtureAdminNav("bases"),
        view: "bases",
        store: null,
        policy: fixturePolicy,
        bases: fixtureAdminBases,
        targets: null,
      }),
    );
    expect(bases.text).toContain("Altes Lager");
    // the orphaned databases come from ClickHouse: one loading state in their own section, by design
    expect(bases.loading).toBe(1);
    const targets = render(() =>
      createComponent(AdminScreen, {
        nav: fixtureAdminNav("targets"),
        view: "targets",
        store: null,
        policy: null,
        bases: null,
        targets: fixtureTargets,
      }),
    );
    expect(targets.text).toContain("10.20.0.0/24");
    expect(targets.loading).toBe(0);
    const empty = render(() =>
      createComponent(AdminScreen, {
        nav: fixtureAdminNav("targets"),
        view: "targets",
        store: null,
        policy: null,
        bases: null,
        targets: { items: [], total: 0, nextOffset: null },
      }),
    );
    expect(empty.states).toContainEqual({ picture: "welcome", action: "ein Ziel freigeben" });
    expect(empty.text).not.toContain("{action}");
  });
});
