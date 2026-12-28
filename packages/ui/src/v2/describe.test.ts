import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { describeV2 } from "./describe";

// describeV2 is the cheap view an agent reads before a screenshot: it must name every part of the fixtures and the
// problems a person would see, from server markup without layout.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-describe-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
const { fixtures } = await import("../../test/v2-fixtures");
const { Fixture: StatesFixture } = await import("../../test/v2-states-navigation.fixture");

const windows: Window[] = [];
afterAll(async () => {
  for (const window of windows) await window.happyDOM.close();
  rmSync(root, { recursive: true, force: true });
});

const outline = (markup: string) => {
  const window = new Window();
  windows.push(window);
  window.document.body.innerHTML = `<div class="k2-ui">${markup}</div>`;
  return describeV2(window.document.body.firstElementChild as unknown as Element);
};
const fixture = (name: keyof typeof fixtures) => outline(renderToString(() => createComponent(fixtures[name], {})));

describe("describeV2", () => {
  test("names the tiles of a Pending, the one whose filter is set, and one that loads", async () => {
    const { Pending } = await import("./index");
    const items = [
      { label: "Angebote", count: 3, amount: "120,00 €", due: { label: "Heute" }, href: "#alle", current: true },
      { label: "Klebeband", detail: "Lager", href: "#lager" },
    ];
    const text = (props: Parameters<typeof Pending>[0]) => outline(renderToString(() => createComponent(Pending, props)));
    expect(text({ label: "Anstehend", items })).toContain('Pending "Anstehend": 3 Angebote · 120,00 € · Heute ✓, Klebeband');
    expect(text({ label: "Anstehend", items: [], loading: true })).toContain('Pending "Anstehend" loading');
  });

  test("names the tinted chips of a status row's statement", async () => {
    const { Chip, StatusRow } = await import("./index");
    const text = outline(
      renderToString(() =>
        createComponent(StatusRow, {
          lead: "12 Notizbücher",
          get marks() {
            return createComponent(Chip, { status: "bad", children: "1 ohne Zugriff" });
          },
          facts: [{ value: 3, after: "geteilt" }],
        }),
      ),
    );
    expect(text).toContain('StatusRow "12 Notizbücher" [bad "1 ohne Zugriff"] · 3 geteilt');
  });

  test("a status row's sign stands before its statement in the server's markup, seen and not read, and the outline names its state", async () => {
    const { StatusRow } = await import("./index");
    const html = renderToString(() =>
      createComponent(StatusRow, { status: "warn", lead: "2 Quellen brauchen dich", facts: [{ value: 14, after: "aktuell" }] }),
    );
    expect(html).toMatch(
      /<span class="k2-status-sign" data-status="warn"><i [^>]*aria-hidden="true"[^>]*><\/i><\/span><span class="k2-status-lead"/,
    );
    expect(outline(html)).toContain('StatusRow warn "2 Quellen brauchen dich" · 14 aktuell');
    // without a state no sign and no place for one
    expect(renderToString(() => createComponent(StatusRow, { lead: "12 Quellen" }))).not.toContain("k2-status-sign");
  });

  test("a status row's shortcuts stand in the server's markup with every keyboard's caps, and the outline names their deeds", async () => {
    const { StatusRow, menuKeys } = await import("./index");
    const html = renderToString(() =>
      createComponent(StatusRow, {
        lead: "15 Kategorien",
        shortcuts: [
          { keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Wählen" },
          { keys: menuKeys("mod+enter"), label: "Übernehmen" },
        ],
      }),
    );
    // the start ends in the group of shortcuts; the server sends what a touch screen hides too (the stylesheet hides it)
    const window = new Window();
    windows.push(window);
    window.document.body.innerHTML = html;
    const keys = window.document.querySelector(".k2-bar-start > .k2-status-keys:last-child");
    expect(
      [...(keys?.querySelectorAll(":scope > .k2-status-key") ?? [])].map((key) => key.querySelectorAll(":scope > .k2-kbd").length),
    ).toEqual([2, 1]);
    // one keyboard's caps for the arrows, both for ⌘ ↵ and Strg + ↵
    expect(keys?.querySelectorAll(".k2-kbd-variant[data-k2-kbd-apple]").length).toBe(1);
    expect(keys?.querySelectorAll(".k2-kbd-variant[data-k2-kbd-other]").length).toBe(1);
    expect(outline(html)).toContain('StatusRow "15 Kategorien" · keys "Wählen", "Übernehmen"');
    // without shortcuts no group
    expect(renderToString(() => createComponent(StatusRow, { lead: "15 Kategorien", shortcuts: [] }))).not.toContain("k2-status-keys");
  });

  test("a status row draws no chip group and no end for marks and filters that hold nothing", async () => {
    const { StatusRow } = await import("./index");
    for (const empty of [false, null, [false, null], undefined]) {
      const html = renderToString(() =>
        createComponent(StatusRow, {
          lead: "12 Notizbücher",
          get marks() {
            return empty;
          },
          get filters() {
            return empty;
          },
        }),
      );
      expect({ empty, marks: html.includes("k2-status-marks"), end: html.includes("k2-bar-end") }).toEqual({
        empty,
        marks: false,
        end: false,
      });
    }
  });

  test("a search inside a form of the page, and a form inside a form, are problems", () => {
    const wrapped = outline(
      '<form method="get"><span class="k2-input" data-k2-part="Input" data-search=""><input type="search" aria-label="Suche" /></span></form>',
    );
    expect(wrapped).toContain('- a search "Suche" stands inside a <form>: give its Input `send` instead of a form around it');
    // a search that sends itself is fine on its own
    expect(
      outline(
        '<form method="get" role="search" aria-label="Suche" class="k2-input" data-search=""><input type="search" name="q" /></form>',
      ),
    ).not.toContain("<form>");
    // markup drops an inner form, so the nesting comes from code that builds the page
    const window = new Window();
    windows.push(window);
    const outer = window.document.createElement("form");
    const inner = window.document.createElement("form");
    inner.setAttribute("aria-label", "Suche");
    outer.append(inner);
    const page = window.document.createElement("div");
    page.className = "k2-ui";
    page.append(outer);
    expect(describeV2(page as unknown as Element)).toContain(
      '- a <form> "Suche" stands inside another <form>: forms never nest, and the browser drops the inner one',
    );
  });

  test("outlines the mail fixture part by part", () => {
    const text = fixture("layout");
    expect(text).toContain('Workspace (sidebar, head) primary "Neu"');
    expect(text).toContain('Nav "Mail": 4 entries, current "Posteingang"');
    expect(text).toContain('head: Bar: Tabs "Ansichten": Alle (42) ✓, Handlungsbedarf (5) | ["Neue Nachricht" primary]');
    expect(text).toContain('status: StatusRow "7 ungelesen" · Heute 12 erledigt select-all');
    expect(text).toContain('List "Nachrichten": 4 entries');
    expect(text).toContain("… 1 more");
    expect(text).toContain('Notice ai "Kurz gesagt": "Brandt liefert 14 Eichenplatten in KW 49." ["Bearbeiten" text]');
    expect(text).toContain("Cells: Offen = 12 · Heute erledigt = 31 · Geld = 532,30 €");
    // the way back of the open detail, a part of its own
    expect(text).toContain('Back "Posteingang" link');
    expect(text).not.toContain("Problems");
  });

  test("outlines activity with the actor once, including automatic and virtual events", async () => {
    const { Digest } = await import("./index");
    const text = outline(
      renderToString(() => [
        createComponent(Digest, {
          timeline: true,
          activity: [
            { person: { name: "Ada Renz" }, actor: "Ada Renz", text: "Zugang verlängert", time: "09:42", place: "Werkstatt" },
            { icon: "code", actor: null, text: "Nachbestellt", time: "08:17" },
          ],
        }),
        createComponent(Digest.Event, {
          virtual: true,
          entry: { person: { name: "Ben Ott" }, text: "Termin verschoben", description: "Raum 2", time: "gestern" },
        }),
      ]),
    );
    expect(text).toContain('Entry "Zugang verlängert" · Ada Renz · 09:42 · Werkstatt');
    expect(text).toContain('Entry "Nachbestellt" · Automatic · 08:17');
    expect(text).toContain('Entry @Ben Ott "Termin verschoben" — "Raum 2" · gestern');
    expect(text).not.toContain("():");
  });

  test("outlines sections, groups, a folded group, a table and facts", () => {
    const text = fixture("structure");
    expect(text).toContain('head: Tabs "Bereiche": Überblick ✓, Geld (12)');
    expect(text).toContain('Entry 3. Nov. "EL-2611-00009" (Läuft)');
    expect(text).toContain('Section "Anstehend" (2) ["Todo anlegen" text]');
    expect(text).toContain('Group "EL-2611-00009" (18) · angekommen 3. Nov. · Post (Läuft · ok) ["Öffnen" text]');
    expect(text).toContain('Group "EL-2609-00017" folded · ausgezahlt am 12. Nov.');
    expect(text).toContain('Steps "Weg der Einlieferung": Angekommen done → Ausgelaufen now → Ausgezahlt next');
    expect(text).toContain('Table "Abrechnung" 3 columns × 2 rows: Auslauftag, Abrechnung, Auszahlung (end)');
    expect(text).toContain('Canvas "Karte" 176px (free drawing, not measured)');
    expect(text).not.toContain("Problems");
  });

  test("outlines a large table with selection, groups and a path", () => {
    const text = fixture("grid");
    expect(text).toContain("head: Bar: Path: Werkstatt › Aufträge");
    expect(text).toContain('status: StatusRow selecting "1 ausgewählt": ["Exportieren"] ["Auswahl aufheben" text]');
    expect(text).toContain('Table "Aufträge" 5 columns × 8 rows (select, 2 groups, sticky, phone rows)');
    expect(text).not.toContain('List "Aufträge"');
  });

  test("names fields with their errors and the state of every mark", () => {
    const text = fixture("controls");
    expect(text).toContain('Field "Intervall": Input "30" invalid — error "Mindestens 60 Sekunden."');
    expect(text).toContain('Check "Alle Postfächer" mixed');
    expect(text).toContain('Switch "Aktiv" on');
    expect(text).toContain('Field "Wie oft": Choice: Täglich ✓, Wöchentlich');
  });

  test("reports what no primitive owns, nested groups and a second primary action", () => {
    const text = outline(
      `<section class="k2-pane" data-k2-part="Pane" aria-label="Liste"><div class="k2-scroll">` +
        `<div>frei</div>lose<section class="k2-group" data-k2-part="Group" aria-label="Außen"><div class="k2-gh"></div>` +
        `<section class="k2-group" data-k2-part="Group" aria-label="Innen"><div class="k2-gh"></div></section></section>` +
        `<section class="k2-band" data-k2-part="Band"><section class="k2-group" data-k2-part="Group" aria-label="Im Band"><div class="k2-gh"></div></section></section>` +
        `<button class="k2-btn" data-k2-part="Button" data-variant="primary">Eins</button>` +
        `<div class="k2-bar" data-k2-part="Bar"><div class="k2-bar-end"><button class="k2-btn" data-k2-part="Button" data-variant="primary">Zwei</button></div></div>` +
        `</div></section>`,
    );
    expect(text).toContain('- plain <div> in Pane "Liste" "frei": no primitive owns it');
    expect(text).toContain('- loose text "lose" in Pane "Liste": put it in <Text> or <Notice>');
    expect(text).toContain('- Group "Innen" stands in another Group: groups are never nested');
    expect(text).toContain('- Group "Im Band" stands in a Band');
    expect(text).toContain('- Button "Eins" stands alone in Pane');
    expect(text).toContain('- 2 primary buttons ("Eins", "Zwei")');
  });

  // W3 (#4671): the FilterBar names its statements and its end for tests (`data-slot`); a button in its end is one of
  // the bar's deeds, not a button that stands alone in the column
  test("a button in a FilterBar's end stands in the bar, not alone in the column", () => {
    const text = outline(
      `<section class="k2-pane" data-k2-part="Pane" aria-label="Liste"><div class="k2-scroll">` +
        `<div class="k2-fbar" data-k2-part="FilterBar"><div class="k2-fbar-flow" data-slot="statements"></div>` +
        `<div class="k2-fbar-tail" data-slot="end"><button class="k2-btn" data-k2-part="Button">Nach Tag</button></div></div>` +
        `</div></section>`,
    );
    expect(text).not.toContain("stands alone");
  });

  test("an ErrorScreen's ways out stand in its actions, but a button elsewhere in the screen stands alone", () => {
    const button = (label: string) => `<button class="k2-btn" data-k2-part="Button">${label}</button>`;
    const text = outline(
      `<section class="k2-pane" data-k2-part="Pane" aria-label="404"><section class="k2-errorscreen" data-k2-part="ErrorScreen">` +
        `<div class="k2-es-stack" data-slot="screen-words"><div class="k2-es-actions" data-slot="screen-actions">${button("Zur Startseite")}</div></div>` +
        `<div class="k2-es-foot" data-slot="screen-foot">${button("Verirrt")}</div></section></section>`,
    );
    expect(text).not.toContain('Button "Zur Startseite" stands alone');
    expect(text).toContain('- Button "Verirrt" stands alone in ErrorScreen');
  });

  test("a column menu in the search line belongs to its filter bar", () => {
    const text = outline(
      `<section class="k2-pane" data-k2-part="Pane" aria-label="Liste"><div data-slot="status">` +
        `<div class="k2-fbar" data-k2-part="FilterBar" data-statements="below"><div class="k2-fbar-line">` +
        `<div class="k2-fbar-tail" data-slot="end"><button class="k2-btn" data-k2-part="Button" aria-label="Spalten"></button></div>` +
        `</div></div></div></section>`,
    );
    expect(text).toContain("status: FilterBar");
    expect(text).not.toContain("stands alone");
  });

  test("a primary SplitButton is one primary action: its menu's button takes the main way's look", () => {
    const button = (label: string, name = "") =>
      `<button class="k2-btn" data-k2-part="Button" data-variant="primary"${name ? ` aria-label="${name}"` : ""}>${label}</button>`;
    const split = `<span class="k2-split-btn" data-k2-part="SplitButton">${button("Ausführen")}${button("", "Weitere Aktionen")}</span>`;
    const bar = (inner: string) => `<div class="k2-bar" data-k2-part="Bar"><div class="k2-bar-end">${inner}</div></div>`;
    expect(outline(bar(split))).not.toContain("primary buttons");
    // beside another primary on the page it is still a second one
    expect(outline(bar(split + button("Speichern")))).toContain('- 2 primary buttons ("Ausführen", "Speichern")');
  });

  test("a head's wide-only primary and its twin in a phone-only foot are one action, each at its own width", () => {
    const head = (label: string) =>
      `<div class="k2-bar" data-k2-part="Bar"><div class="k2-bar-end"><button class="k2-btn" data-k2-part="Button" data-variant="primary" data-wide-only="">${label}</button></div></div>`;
    const foot = (label: string) =>
      `<div class="k2-slot" data-slot="foot" data-phone-only=""><div class="k2-bar"><div class="k2-bar-end"><button class="k2-btn" data-k2-part="Button">Speichern</button><button class="k2-btn" data-k2-part="Button" data-variant="primary">${label}</button></div></div></div>`;
    expect(outline(head("Finalisieren") + foot("Finalisieren"))).not.toContain("primary buttons");
    // the line a scrolled-away head leaves repeats its deeds: its copy is no second action
    const line = `<div class="k2-ohead-line" inert=""><span class="k2-ohead-line-end k2-ohead-end"><button class="k2-btn" data-k2-part="Button" data-variant="primary" data-wide-only="">Finalisieren</button></span></div>`;
    expect(outline(line + head("Finalisieren") + foot("Finalisieren"))).not.toContain("primary buttons");
    // another action in the foot is a second primary
    expect(outline(head("Finalisieren") + foot("Senden"))).toContain('- 2 primary buttons ("Finalisieren", "Senden")');
    // one head button has one twin: a second foot primary of the same words still counts
    const twoFeet = outline(head("Finalisieren") + foot("Finalisieren") + foot("Finalisieren"));
    expect(twoFeet).toContain('- 2 primary buttons ("Finalisieren", "Finalisieren")');
    // the whole label decides, not its shortened start
    const long = (kind: string) => `Abrechnung finalisieren: ${kind}`;
    expect(outline(head(long("Rechnung")) + foot(long("Gutschrift")))).toContain("- 2 primary buttons");
    expect(outline(head(long("Rechnung")) + foot(long("Rechnung")))).not.toContain("primary buttons");
    // a foot in another pane is no twin of this head
    const pane = (inner: string) => `<section class="k2-pane" data-k2-part="Pane">${inner}</section>`;
    expect(outline(pane(head("Finalisieren")) + pane(foot("Finalisieren")))).toContain("- 2 primary buttons");
    expect(outline(pane(head("Finalisieren") + foot("Finalisieren")))).not.toContain("primary buttons");
  });

  test("counts the primary action per surface: an open dialog has its own beside the page's", () => {
    const head = `<div class="k2-bar" data-k2-part="Bar"><div class="k2-bar-end"><button class="k2-btn" data-k2-part="Button" data-variant="primary">Schlüssel erstellen</button></div></div>`;
    const dialog = (label: string, buttons: string) =>
      `<div class="k2-dialog" data-k2-part="Dialog" role="${label === "Schlüssel widerrufen?" ? "alertdialog" : "dialog"}" aria-labelledby="t-${label.length}">` +
      `<div class="k2-slot" data-slot="head"><div class="k2-bar"><div class="k2-bar-start"><h2 class="k2-dialog-title" id="t-${label.length}">${label}</h2></div></div></div>` +
      `<div class="k2-slot" data-slot="foot"><div class="k2-bar"><div class="k2-bar-end">${buttons}</div></div></div></div>`;
    const primary = (label: string) => `<button class="k2-btn" data-k2-part="Button" data-variant="primary">${label}</button>`;
    // the page's primary and one in each open dialog: no finding
    const clean = outline(head + dialog("Neuer Schlüssel", primary("Erstellen")) + dialog("Schlüssel widerrufen?", primary("Widerrufen")));
    expect(clean).not.toContain("primary buttons");
    // two in one dialog are still two on one surface, named by the dialog's title
    const twice = outline(head + dialog("Neuer Schlüssel", primary("Erstellen") + primary("Erstellen und kopieren")));
    expect(twice).toContain(
      '- 2 primary buttons in dialog "Neuer Schlüssel" ("Erstellen", "Erstellen und kopieren"): one primary action per dialog',
    );
    expect(twice).not.toContain("3 primary buttons");
    // and two on the page stay two on the page, whatever a dialog holds
    expect(outline(head + head + dialog("Neuer Schlüssel", primary("Erstellen")))).toContain(
      '- 2 primary buttons ("Schlüssel erstellen", "Schlüssel erstellen"): one primary action per page',
    );
  });

  test("Gustav's own deed is its own role beside the page's primary action", () => {
    const primary = (label: string) => `<button class="k2-btn" data-k2-part="Button" data-variant="primary">${label}</button>`;
    const ai = (label: string) => `<span class="k2-ui" data-k2b-primary="ai">${primary(label)}</span>`;
    // the head's "Freigabe ansehen" beside the plum "Bearbeiten": no finding
    expect(outline(primary("Freigabe ansehen") + ai("Bearbeiten"))).not.toContain("primary buttons");
    // two of the same role still are two
    expect(outline(primary("Eins") + primary("Zwei") + ai("Bearbeiten"))).toContain('- 2 primary buttons ("Eins", "Zwei")');
    expect(outline(ai("Bearbeiten") + ai("Untersuchen"))).toContain('- 2 primary buttons ("Bearbeiten", "Untersuchen")');
    // a page that is AI as a whole has one primary action, as every page
    const window = new Window();
    windows.push(window);
    window.document.body.innerHTML = `<div class="k2-ui" data-k2b-primary="ai">${primary("Senden") + primary("Neu")}</div>`;
    expect(describeV2(window.document.body.firstElementChild as unknown as Element)).toContain('- 2 primary buttons ("Senden", "Neu")');
  });

  test("names a toggle that is on", () => {
    const text = outline(
      `<div class="k2-bar" data-k2-part="Bar"><div class="k2-bar-end"><button class="k2-btn" data-k2-part="Button" data-variant="ghost" aria-label="Favorit" aria-pressed="true"></button>` +
        `<button class="k2-btn" data-k2-part="Button" data-variant="ghost" aria-label="Anheften" aria-pressed="false"></button></div></div>`,
    );
    expect(text).toContain('["Favorit" ghost pressed]');
    expect(text).toContain('["Anheften" ghost]');
  });

  test("tells a select's placeholder from a chosen value", () => {
    const text = outline(
      `<div class="k2-field" data-k2-part="Field"><label class="k2-field-label">Land</label>` +
        `<span class="k2-input" data-k2-part="Select"><span class="k2-input-value" data-placeholder="">Bitte wählen</span><select></select></span></div>`,
    );
    expect(text).toContain('Field "Land": Select placeholder "Bitte wählen"');
  });

  test("names the level of a row at a depth", async () => {
    const { List, Row } = await import("./content");
    const text = outline(
      renderToString(() =>
        createComponent(List, {
          label: "Inhalt",
          get children() {
            return [
              createComponent(Row, { lines: ["Werkstattordnung"], level: 1 }),
              createComponent(Row, { lines: ["Feiertage"], level: 3 }),
            ];
          },
        }),
      ),
    );
    expect(text).toContain('Row L1 "Werkstattordnung"');
    expect(text).toContain('Row L3 "Feiertage"');
  });

  test("names a place that loads, and a table that keeps its head while it loads", () => {
    const text = outline(renderToString(() => createComponent(StatesFixture, {})));
    expect(text).toContain("Loading 3 placeholder rows of 3 lines");
    expect(text).toMatch(/Table "[^"]+" \d+ columns × 0 rows loading \(\d+ placeholder rows\)/);
    expect(text).not.toContain("Problems");
  });

  test("names the empty and the failed state, and a failed state in a bar as a problem", () => {
    const state = (part: string, text: string, button: string) =>
      `<div class="k2-state" data-k2-part="${part}"><span class="k2-state-text">${text}</span>` +
      `<button class="k2-btn" data-k2-part="Button"><span class="k2-btn-label">${button}</span></button></div>`;
    const text = outline(
      `<section class="k2-pane" data-k2-part="Pane" aria-label="Liste"><div class="k2-scroll">` +
        state("Empty", "Keine Unterhaltungen in diesem Ordner.", "Filter zurücksetzen") +
        state("Failed", "Unterhaltungen konnten nicht geladen werden.", "Erneut versuchen") +
        `<div class="k2-bar" data-k2-part="StatusRow">${state("Failed", "Verbindung unterbrochen.", "Erneut versuchen")}</div>` +
        `</div></section>`,
    );
    expect(text).toContain('Empty "Keine Unterhaltungen in diesem Ordner." ["Filter zurücksetzen"]');
    expect(text).toContain('Failed "Unterhaltungen konnten nicht geladen werden." ["Erneut versuchen"]');
    expect(text).toContain('- Failed "Verbindung unterbrochen." stands in a bar: Failed replaces the data that did not load');
  });

  test("looks through island wrappers: an island around a part changes nothing in the outline", () => {
    const selectors = [
      '[data-k2-part="Button"], [data-k2-part="Input"], [data-k2-part="Check"], [data-k2-part="Tabs"], [data-k2-part="Field"]',
      '[data-k2-part="Bar"], [data-k2-part="Section"], [data-k2-part="Group"], [data-k2-part="List"], [data-k2-part="Notice"]',
      '[data-k2-part="Row"], [data-k2-part="Cells.Cell"]',
    ];
    for (const name of Object.keys(fixtures) as (keyof typeof fixtures)[]) {
      const markup = renderToString(() => createComponent(fixtures[name], {}));
      const expected = outline(markup);
      for (const selector of selectors) {
        const window = new Window();
        windows.push(window);
        const document = window.document;
        document.body.innerHTML = `<div class="k2-ui">${markup}</div>`;
        const picked = [...document.querySelectorAll(selector)].filter((element) => !element.parentElement?.closest(selector));
        picked.forEach((element, index) => {
          const island = document.createElement(index % 2 ? "solid-client" : "solid-island");
          element.replaceWith(island);
          island.append(element);
        });
        expect(describeV2(document.body.firstElementChild as unknown as Element), `${name}: ${selector}`).toBe(expected);
      }
    }
  });

  test("says so when nothing on the page is v2", () => {
    expect(outline("<p>Hallo</p>")).toContain("no v2 part found");
  });
});

// A shortcut holds both keyboards' caps (`Kbd`): the outline names the one the page names (`<html data-k2-keyboard>`),
// and a button with keycaps by its words alone.
test("Kbd names the page's keyboard, once; a button with keycaps is named by its words", async () => {
  const { Bar, Button, Kbd } = await import("./index");
  const markup = renderToString(() =>
    createComponent(Bar, {
      get start() {
        return createComponent(Kbd, { keys: "mod+k" });
      },
      get end() {
        return createComponent(Button, {
          get children() {
            return ["Suchen ", createComponent(Kbd, { keys: "mod+k" })];
          },
        });
      },
    }),
  );
  const at = (keyboard?: string) => {
    const window = new Window();
    windows.push(window);
    if (keyboard) window.document.documentElement.setAttribute("data-k2-keyboard", keyboard);
    window.document.body.innerHTML = `<div class="k2-ui">${markup}</div>`;
    return describeV2(window.document.body.firstElementChild as unknown as Element);
  };
  const other = at();
  expect(other).toContain("[Control K]");
  expect(other).not.toContain("Command K");
  expect(other).toContain('["Suchen"]');
  const apple = at("apple");
  expect(apple).toContain("[Command K]");
  expect(apple).not.toContain("Control K");
  expect(apple).toContain('["Suchen"]');
});
