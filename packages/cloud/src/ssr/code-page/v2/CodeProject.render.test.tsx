import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { renderedText, withoutComments } from "../../../../../../scripts/fixtures/rendered-markup";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";
import { codePageFixture } from "../code-page.fixture";
import type { CodePageData, CodePageReady, CodePageTab } from "../data";
import { codeProjectMessages } from "./messages";

const root = mkdtempSync(resolve(tmpdir(), "cloud-code-project-render-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });

const { default: CodeProject, checkedTabs } = await import("./CodeProject");
const { codeInitCommand } = await import("./CodeProjectEmpty");
const { LocaleProvider } = await import("@k2b/ui");

type Props = Parameters<typeof CodeProject>[0];

const html = (props: Props, locale = "de") =>
  withoutComments(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(CodeProject, props);
        },
      }),
    ),
  );

/** A ready fixture with its state changed. */
const ready = (patch: Partial<CodePageReady> = {}, data: Partial<CodePageData> = {}, locale = "de"): CodePageData => {
  const base = codePageFixture("with-pages", locale);
  if (base.state.kind !== "ready") throw new Error("Expected a ready fixture");
  return { ...base, ...data, state: { ...base.state, ...patch } };
};

/** The tabs in order: label (with count) and whether each one is open. */
const tabs = (markup: string) =>
  [...markup.matchAll(/<a href="([^"]*)"( aria-current="page")?>(.*?)<\/a>/g)]
    .filter((match) => markup.indexOf(match[0]) > markup.indexOf('class="cp-tabs"'))
    .map((match) => ({ href: match[1], label: renderedText(match[3]!, " ").replace(/\s+/g, " ").trim(), open: Boolean(match[2]) }));

/** The visible words, one space apart. */
const words = (markup: string) => renderedText(markup, " ").replace(/\s+/g, " ");

const openTab = (markup: string) => tabs(markup).find((tab) => tab.open)?.label;

describe("CodeProject head", () => {
  test("the host footer stays inside both the empty state and the overview", () => {
    for (const data of [codePageFixture("empty"), ready()]) {
      const markup = html({ data, footer: "Owner recovery action" });
      expect(words(markup)).toContain("Owner recovery action");
      expect(markup.indexOf("Owner recovery action")).toBeGreaterThan(markup.indexOf("</header>"));
    }
  });
  test("shows the five platform tabs in order, Routes always with its number", () => {
    const data = ready();
    const routes = data.state.kind === "ready" ? (data.state.automations ?? []).filter((a) => a.kind === "route" && !a.isNew).length : 0;
    const markup = html({ data: ready({ fileCount: 7 }) });
    expect(tabs(markup).map((tab) => tab.label)).toEqual(["Übersicht", "Läufe", `Routen ${routes}`, "Dateien 7", "Rechte"]);
    // Label and count share one text run, so the underline also covers the space.
    expect(markup.replace(/<!--.*?-->/g, "")).toContain('<span class="cp-tab-label">Dateien <span class="cp-c">7</span></span>');
    expect(openTab(markup)).toBe("Übersicht");
    expect(tabs(markup)[2]?.href).toBe("/app/mail/Mb4kd2/code?tab=routes");
    expect(tabs(markup)[4]?.href).toBe("/app/mail/Mb4kd2/code?tab=rights");
    // Without routes the tab still stands, with 0.
    expect(tabs(html({ data: ready({ automations: [] }) }))[2]?.label).toBe("Routen 0");
  });

  for (const [tab, open] of [
    ["routes", "Routen"],
    ["rights", "Rechte"],
    ["versions", "Dateien"],
    ["secrets", "Rechte"],
  ] as const satisfies readonly (readonly [CodePageTab, string])[]) {
    test(`?tab=${tab} opens ${open}`, () => {
      const markup = html({ data: ready({}, { tab }) });
      expect(openTab(markup)?.startsWith(open)).toBe(true);
      // The old addresses no longer stand as tabs of their own.
      expect(tabs(markup).map((item) => item.label)).not.toContain("Versionen");
      expect(tabs(markup).map((item) => item.label)).not.toContain("Secrets");
    });
  }

  test("?tab=versions keeps its own layout under Files: its list and the chosen version scroll in themselves", () => {
    // Files (`code`) is a tree and one file; the versions under it are a list and a detail, as Runs are.
    expect(html({ data: ready({}, { tab: "versions" }) })).toContain('data-tab="versions"');
    expect(html({ data: ready({}, { tab: "code" }) })).toContain('data-tab="code"');
    expect(html({ data: ready({}, { tab: "secrets" }) })).toContain('data-tab="rights"');
  });

  test("Files leads to all versions through its switcher, and without a file to show from the message", () => {
    // The switcher holds the way (its entries open in the browser, see the behavior test); the bar has no second link.
    const code = html({ data: codePageFixture("code") });
    expect(code).not.toContain('class="cp-tact"');
    const none = html({ data: ready({ sourceTab: { state: "none" } }, { tab: "code" }) });
    expect(none).toContain('href="/app/mail/Mb4kd2/code?tab=versions"');
    expect(words(none)).toContain("Alle Versionen");
    // One sentence, one way on: a failure offers the retry alone.
    const failed = html({ data: ready({ sourceTab: { state: "error" } }, { tab: "code" }) });
    expect(words(failed)).toContain("Die Dateien lassen sich gerade nicht laden.");
  });

  test("a version chosen in the switcher renders on the server with its own files, its comparison off, the waiting one still to switch on", () => {
    // Version 3 (`?version=`) while 4 runs and 5 waits: the first render names it in the switcher, lists its files and
    // shows its code, as the browser does after waking.
    const markup = html({ data: codePageFixture("code-version") });
    const bar = markup.slice(markup.indexOf('class="cp-fbar"'), markup.indexOf("data-code-source-region"));
    expect(words(bar)).toContain("Version 3");
    expect(words(bar)).not.toContain("aktiv");
    expect(bar).toContain('aria-label="Mit der aktiven Version vergleichen" aria-pressed="false"');
    const tree = markup.slice(markup.indexOf('<nav class="cp-tree"'), markup.indexOf('<div class="cp-fileview"'));
    expect(words(tree).trim()).toBe("code.ts");
    // the line version 4 dropped
    expect(words(markup)).toContain("vorlage(mail)");
    // The happy path of the waiting version stays: the head still switches it on.
    expect(words(markup.slice(markup.indexOf('class="cp-head'), markup.indexOf('class="cp-repo"')))).toContain(
      "Version 5 ist fertig, aber noch aus. Einschalten …",
    );
  });

  test("routes whose manifest cannot be read say so with Try again, and the tab shows no number", () => {
    const markup = html({ data: ready({ automations: null }, { tab: "routes" }) });
    expect(tabs(markup)[2]?.label).toBe("Routen");
    expect(words(markup)).toContain("Die Routen lassen sich gerade nicht laden.");
    expect(words(markup)).toContain("Erneut versuchen");
    expect(words(markup)).not.toContain("keine Routen");
    expect(tabs(html({ data: ready({ automations: null }) }))[2]?.label).toBe("Routen");
  });

  test("readers get no Files and Rights; an old versions link still shows where it opened", () => {
    const reader = ready({ permission: "reader" });
    expect(tabs(html({ data: reader })).map((tab) => tab.label.split(" ")[0])).toEqual(["Übersicht", "Läufe", "Routen"]);
    expect(openTab(html({ data: { ...reader, tab: "versions" } }))).toBe("Dateien");
  });

  test("app tabs stand after the platform tabs in the app's order and open by their ?tab= id", () => {
    const own = [
      { id: "history", label: "Frühere Regeln", count: 4, href: "/app/mail/Mb4kd2/code?tab=history", content: "Regeln von früher" },
      { id: "notes", label: "Notizen", href: "/app/mail/Mb4kd2/code?tab=notes", content: "Notizen der App" },
    ];
    const closed = html({ data: ready(), tabs: own });
    expect(
      tabs(closed)
        .map((tab) => tab.label)
        .slice(-2),
    ).toEqual(["Frühere Regeln 4", "Notizen"]);
    expect(closed).not.toContain("Regeln von früher");
    const open = html({ data: ready({}, { hostTab: "history" }), tabs: own });
    expect(openTab(open)).toBe("Frühere Regeln 4");
    expect(open).toContain("Regeln von früher");
    expect(open).not.toContain("Notizen der App");
    // The platform's overview does not render under an app tab.
    expect(open).not.toContain('class="cp-cols"');
    // An unknown ?tab= value opens the overview.
    expect(openTab(html({ data: ready({}, { hostTab: "elsewhere" }), tabs: own }))).toBe("Übersicht");
  });

  test("app tabs with a platform id, a doubled id or a foreign href fail loudly", () => {
    const tab = (id: string, href = `/app/mail/Mb4kd2/code?tab=${id}`) => ({ id, label: id, href, content: id });
    expect(checkedTabs([tab("history"), tab("notes")]).map((item) => item.id)).toEqual(["history", "notes"]);
    expect(checkedTabs(undefined)).toEqual([]);
    for (const id of ["runs", "versions", "secrets", "Notes", "a b"])
      expect(() => checkedTabs([tab(id, "/x")])).toThrow(`CodeProject tabs: "${id}" is not a free tab id`);
    expect(() => checkedTabs([tab("history"), tab("history")])).toThrow('CodeProject tabs: "history" is listed twice');
    for (const href of ["https://example.com/x", "//example.com/x", "?tab=history", "/\\example.com", "javascript:alert(1)"])
      expect(() => checkedTabs([tab("history", href)])).toThrow('the href of "history" must be a path');
    // The component itself refuses them, not only the helper.
    expect(() => html({ data: ready(), tabs: [tab("runs")] })).toThrow("is not a free tab id");
  });

  test("names the place under the title, or whose Code it is", () => {
    expect(words(html({ data: ready() }))).toContain("Postfach info@moebel-beispiel.de");
    const personal = ready({}, { owner: { kind: "person", ref: null, title: "Angebote nachfassen", typeTitle: null, runsAs: null } });
    expect(words(html({ data: personal }))).toContain("Eigener Code");
    const shared = { ...personal, owner: { ...personal.owner, runsAs: { name: "Ana Roth" } } };
    expect(words(html({ data: shared }))).toContain("Code von Ana Roth");
  });

  describe("without a Code, the app's tabs stay", () => {
    const own = [
      { id: "history", label: "Frühere Regeln", count: 4, href: "/app/mail/Mb4kd2/code?tab=history", content: "Regeln von früher" },
      { id: "notes", label: "Notizen", href: "/app/mail/Mb4kd2/code?tab=notes", content: "Notizen der App" },
    ];
    const context = "Postfach Kontakt · kontakt@druckerei.example";
    const menu = {
      title: "Postfach Kontakt",
      items: [{ label: "Bestehende Mails verarbeiten …", icon: "mail-forward", onClick: () => {} }],
    };
    /** Everything after the head: where the open tab's content stands. */
    const body = (markup: string) => markup.slice(markup.indexOf("</header>")).replace(/ data-hk="[^"]*"/g, "");
    for (const state of ["empty", "no-access", "error", "loading"] as const) {
      test(`${state}: the head names the place, the bar shows Overview and the app's tabs, an open app tab shows its content`, () => {
        const base = codePageFixture(state);
        const open = html({ data: { ...base, hostTab: "history" }, tabs: own, context, menu });
        expect(tabs(open).map((tab) => tab.label)).toEqual(["Übersicht", "Frühere Regeln 4", "Notizen"]);
        expect(openTab(open)).toBe("Frühere Regeln 4");
        expect(open).toContain('data-tab="host"');
        expect(open).toContain("Regeln von früher");
        expect(open).not.toContain('class="cp-empty"');
        // The name and the app's line; no facts, no Gustav button, the menu holds only the app's entries.
        expect(open).toContain('<p class="cp-place">Postfach Kontakt · kontakt@druckerei.example</p>');
        expect(open).toContain("<h1");
        expect(open).not.toContain('class="cp-facts"');
        expect(open).not.toContain("cp-ai");
        expect(open).toContain('aria-label="Weitere Aktionen"');
        expect(html({ data: { ...base, hostTab: "history" }, tabs: own })).not.toContain('aria-label="Weitere Aktionen"');
        // The overview holds the Code's notice.
        const overview = html({ data: base, tabs: own, context });
        expect(openTab(overview)).toBe("Übersicht");
        // A hidden resource Code shows its lock line instead (mockup v4 noAccessPage).
        expect(overview).toContain(state === "no-access" ? 'class="cp-lock"' : 'class="cp-empty"');
        expect(overview).not.toContain("Regeln von früher");
        if (state === "error") expect(words(overview)).toContain("Erneut versuchen");
        // When the Code comes, the open tab and its place stay: same layout, same markup below the head.
        const ready = html({ data: { ...codePageFixture("with-pages"), hostTab: "history" }, tabs: own, context, menu });
        expect(openTab(ready)).toBe("Frühere Regeln 4");
        expect(ready).toContain('data-tab="host"');
        expect(body(open)).toBe(body(ready));
      });
    }

    test("without app tabs the notice stands alone, as before", () => {
      const markup = html({ data: codePageFixture("error") });
      expect(markup).not.toContain("<header");
      expect(words(markup)).toContain("Erneut versuchen");
    });
  });

  test("an app's own context line replaces the owner's type and name under the title", () => {
    const own = html({ data: ready(), context: "Postfach Kontakt · kontakt@druckerei.example" });
    expect(own).toContain('<p class="cp-place">Postfach Kontakt · kontakt@druckerei.example</p>');
    expect(words(own)).not.toContain("Postfach info@moebel-beispiel.de");
  });

  test("facts: automations, version with the one that waits, runs as and failures of seven days", () => {
    const data = ready();
    if (data.state.kind !== "ready") throw new Error("Expected a ready fixture");
    const active = data.state.active!;
    const plain = words(html({ data }));
    expect(plain).toContain("Automationen");
    expect(plain).toContain(`${active.number} · seit`);
    expect(plain).toContain("Läuft als");
    // waits for C1: no known count, no fact.
    expect(plain).not.toContain("Fehler, 7 Tage");
    expect(words(html({ data: ready({ failures: { count: 0, latest: null } }) }))).toContain("Fehler, 7 Tage keine");
    const failed = html({ data: ready({ failures: { count: 2, latest: { id: "r-9", createdAt: "2026-11-14T07:00:00.000Z" } } }) });
    expect(words(failed)).toContain("2 · zuletzt heute 08:00");
    expect(failed).toContain('href="/app/mail/Mb4kd2/code?tab=runs&amp;run=r-9"');
    const waiting = codePageFixture("waiting");
    expect(words(html({ data: waiting }))).toContain("5 wartet");
  });
});

describe("the app's words before the owner has Code (mockup v4 emptyPage)", () => {
  const empty = { text: "Mit Code bekommt das Postfach eigene Regeln.", suggestions: ["Sortiere Rechnungen", "Antworte auf Anfragen"] };

  test("before the owner has Code: title, the app's sentence, its suggestions and the command for who manages it", () => {
    const own = words(html({ data: codePageFixture("empty"), empty, context: "Postfach Kontakt" }));
    expect(own).toContain("Noch kein Code für info@moebel-beispiel.de.");
    expect(own).toContain("Postfach Kontakt");
    expect(own).toContain("Mit Code bekommt das Postfach eigene Regeln.");
    expect(own).toContain("„Sortiere Rechnungen“");
    expect(own).toContain("„Antworte auf Anfragen“");
    // the plum deed shows its verb alone; assistive technology hears whose deed it is
    expect(own).toMatch(/\bAnlegen\b/);
    expect(own).not.toContain("Mit Gustav anlegen");
    expect(html({ data: codePageFixture("empty"), empty })).toContain('aria-label="Anlegen mit Gustav"');
    // The sentence shows the whole command; its copy button copies it (the Grids browser test reads the copy).
    expect(own).toMatch(
      /Lieber selbst schreiben\? cld code init --title '[^']+' --owner-type 'mail\.mailbox' --owner-id 'Mb4kd2' legt einen Ordner mit Beispiel an\./,
    );
    expect(html({ data: codePageFixture("empty"), empty })).toContain('aria-label="Ganzen Befehl kopieren"');
    // who may not manage the owner reads the title and the sentence only
    const other = words(html({ data: { ...codePageFixture("empty"), canManageOwner: false }, empty }));
    expect(other).toContain("Mit Code bekommt das Postfach eigene Regeln.");
    expect(other).not.toContain("Sortiere Rechnungen");
    expect(other).not.toContain("cld code init");
    expect(html({ data: { ...codePageFixture("empty"), canManageOwner: false }, empty })).not.toContain("Anlegen mit Gustav");
  });

  test("the copied cld command passes title, type and ID to a POSIX shell as plain words", () => {
    const title = "Code von O'Brien $(touch pwned) `id` & Co";
    const ref = { type: "demo.item; rm", id: "a b $(id) `id` 'x'" };
    const line = codeInitCommand(title, ref);
    // The shell prints the words it would hand `cld`, one per line, instead of running it.
    const shell = Bun.spawnSync(["sh", "-c", line.replace(/^cld code init/, "printf '%s\\n'")]);
    expect(shell.exitCode).toBe(0);
    expect(shell.stdout.toString().split("\n").slice(0, -1)).toEqual(["--title", title, "--owner-type", ref.type, "--owner-id", ref.id]);
  });

  test("an app's short reference is displayed and passed as one literal shell argument", () => {
    const ref = { type: "demo.item", id: "item_1" };
    expect(codeInitCommand("Example", ref, "grids/werkstatt")).toBe("cld code init grids/werkstatt");
    for (const reference of ["grids/werkstatt", "mail/Customer service", "demo/O'Brien $(printf injected) `printf unsafe` & Co"]) {
      const line = codeInitCommand("Example", ref, reference);
      const shell = Bun.spawnSync(["sh", "-c", line.replace(/^cld code init/, "printf '%s\\n'")]);
      expect(shell.exitCode).toBe(0);
      expect(shell.stdout.toString().split("\n").slice(0, -1)).toEqual([reference]);
    }
    const markup = html({ data: codePageFixture("empty"), empty: { ...empty, ownerReference: "mail/customer-service" } });
    expect(words(markup)).toContain("cld code init mail/customer-service");
    expect(markup).toContain('<span class="cp-cli-word">mail/customer-service</span>');
    expect(markup).not.toContain("--owner-type");
  });
});

describe("a resource's Code the person may not see (mockup v4 noAccessPage)", () => {
  test("the head, the lock line, who gives Edit and only the pages Core lets them open", () => {
    const markup = html({ data: codePageFixture("no-access-pages"), context: "Postfach Kontakt" });
    const seen = words(markup);
    expect(markup).toContain('data-state="hidden"');
    expect(markup).toContain("<h1");
    expect(seen).toContain("Postfach Kontakt");
    expect(seen).toContain("Seiten 1");
    expect(seen).toContain("Nur wer den Code bearbeiten darf, sieht ihn.");
    expect(seen).toContain("Wer info@moebel-beispiel.de verwaltet, kann das Recht „Bearbeiten“ erteilen.");
    expect(seen).toContain("Verfügbare Seiten 1");
    expect(seen).toContain("Rückruf bestätigen /rueckruf Öffnen");
    expect(markup).toContain('href="/code/c_3mfa/rueckruf"');
    // Nothing else of the Code: no route of a page they may not open, no tabs, no automations, no Gustav.
    // the routes tab of the same Code lists the contact form's route too
    const ready = words(html({ data: { ...codePageFixture("with-pages"), tab: "routes" } }).replaceAll("<wbr>", ""));
    expect(ready).toContain("/kontakt");
    expect(seen).not.toContain("/kontakt");
    expect(seen).not.toContain("Kontaktformular");
    expect(seen).not.toContain("Automationen");
    expect(markup).not.toContain('class="cp-tabs"');
    expect(markup).not.toContain("cp-ai");
  });

  test("without an answer from Core about the pages, the head and the lock line stand alone", () => {
    const markup = html({ data: codePageFixture("no-access") });
    expect(words(markup)).toContain("Nur wer den Code bearbeiten darf, sieht ihn.");
    expect(markup).not.toContain('class="cp-facts"');
    expect(markup).not.toContain("cp-hidden-pages");
    // Core's answer for someone who may not read the owner is an empty list: no count, no list.
    const none = html({ data: { ...codePageFixture("no-access"), state: { kind: "no-access", pages: { pages: [], hasMore: false } } } });
    expect(words(none)).toContain("Nur wer den Code bearbeiten darf, sieht ihn.");
    expect(none).not.toContain('class="cp-facts"');
    expect(none).not.toContain("cp-hidden-pages");
  });

  test("personal Code someone may not see keeps its notice", () => {
    const base = codePageFixture("personal");
    const markup = html({ data: { ...base, state: { kind: "no-access" } } });
    expect(markup).not.toContain('data-state="hidden"');
    expect(markup).toContain('class="cp-empty"');
  });
});

describe("route table", () => {
  // Any mention, also the routes tab icon button's `title`; the overview must have none.
  const mentions = (markup: string) => (markup.match(/URL kopieren/g) ?? []).length;
  // One per copy button: the routes tab's icon button names it in `aria-label` (its `title` repeats it).
  const copies = (markup: string) => (markup.match(/aria-label="URL kopieren"/g) ?? []).length;
  // The approved overview (mockup code-ueberall v4) lists only the pages people open, each with Open through Core's page
  // link; every route, and Copy URL with it, is on the routes tab.
  test("the overview lists only the pages and copies nothing; Copy URL is on the routes tab for each public route", () => {
    const state = ready().state as CodePageReady;
    const routes = (state.automations ?? []).filter((item) => item.kind === "route" && item.route && !item.isNew);
    const pages = routes.filter((item) => item.pageLink);
    const others = routes.filter((item) => !item.pageLink);
    const open = routes.filter((item) => item.route!.public);
    expect(pages.length).toBeGreaterThan(0);
    expect(others.length).toBeGreaterThan(0);
    expect(open.length).toBeGreaterThan(0);
    expect(open.length).toBeLessThan(routes.length);
    expect(state.routeLinks?.items.length).toBe(routes.length);

    const overview = html({ data: ready({}, { tab: "overview" }) });
    expect(mentions(overview)).toBe(0);
    for (const page of pages) expect(words(overview)).toContain(page.route!.path);
    for (const route of others) expect(words(overview)).not.toContain(route.route!.path);

    // Members' pages open and downloads download; only routes anyone may call are copied.
    expect(copies(html({ data: ready({}, { tab: "routes" }) }))).toBe(open.length);
    // Without projected URLs the routes still stand, with no copy and no route URL.
    const none = html({ data: ready({ routeLinks: null }, { tab: "routes" }) });
    expect(copies(none)).toBe(0);
    for (const route of routes) expect(words(none.replaceAll("<wbr>", ""))).toContain(route.route!.path);
  });
});

/** The markup of one overview section, from its head to the next section. */
const section = (markup: string, head: string) => {
  const start = markup.indexOf(`<h2>${head}`);
  if (start < 0) throw new Error(`Missing section ${head}`);
  const end = markup.indexOf('<section class="cp-sec"', start);
  return markup.slice(start, end < 0 ? undefined : end);
};

describe("CodeProject overview (code-ueberall v4)", () => {
  const data = ready();
  if (data.state.kind !== "ready") throw new Error("Expected a ready fixture");
  const state = data.state;
  const markup = html({ data });

  test("the description says who wrote it and leads to all files", () => {
    const head = section(markup, "Beschreibung");
    // Core's read model writes the description; the page names that source, never a README it did not read.
    expect(words(head)).toContain(state.words!.current!.description.modelLabel);
    expect(words(head)).toContain("Alle Dateien ›");
    expect(head).toContain('href="/app/mail/Mb4kd2/code?tab=code"');
    expect(markup).not.toContain("README");
  });

  test("Seiten lists the pages with path and access; every route stays on the Routes tab", () => {
    const pages = section(markup, "Seiten");
    expect(words(pages)).toContain("Seiten 1 Alle 2 Routen ›");
    expect(pages).toContain('href="/app/mail/Mb4kd2/code?tab=routes"');
    expect(words(pages)).toContain("Seite Pfad Zugriff");
    expect(words(pages)).toContain(
      "Rückruf bestätigen /rueckruf angemeldet, ohne Gäste; Code kann einschränken · Daten nur mit Leserecht Öffnen",
    );
    expect(pages).toContain('href="/code/c_3mfa/rueckruf"');
    // The contact form's POST route is no page: it stands only on the Routes tab.
    expect(pages).not.toContain("/kontakt");
    // Without a page the section steps aside.
    expect(html({ data: ready({ automations: state.automations!.filter((item) => !item.pageLink) }) })).not.toContain("<h2>Seiten");
  });

  test("Automationen shows each automation's trigger, last run and next run", () => {
    const automations = section(markup, "Automationen");
    expect(words(automations)).toContain("Automationen 2");
    expect(words(automations)).toContain("Automation Auslöser Letzter Lauf Nächster Lauf");
    // NOW is 14.11. 13:49 in Berlin; the newest run started four minutes before.
    // The dot's colour says how the run ended; a hidden word says it to screen readers too.
    expect(words(automations)).toContain("Trägt neue Lieferavise ein alle 15 Minuten Erfolgreich, heute 13:45");
    expect(automations).toMatch(/<span class="cp-state" data-tone="ok"><span[^>]*>Erfolgreich, <\/span>heute 13:45<\/span>/);
    expect(words(automations)).toContain("Schickt die Wochenübersicht in den Space Logistik montags um 07:00 noch keiner");
    const paused = section(html({ data: codePageFixture("paused") }), "Automationen");
    expect(words(paused)).toContain("pausiert");
  });

  test("a fresh failed last run says why under its automation, from Core's answer, an older one does not", () => {
    const failed = state.runs!.items.find((run) => run.state === "failed")!;
    const first = state.automations![0]!;
    // Newer than every loaded run of that automation, as Core's answer is at load (the loaded runs also seed the live list).
    const latest = {
      id: failed.id,
      state: "failed" as const,
      createdAt: "2026-11-14T12:48:00.000Z",
      endedAt: null,
      reason: "Limit erreicht",
    };
    // The page read no words for this run (it only reads the newest finished one); Core's sentence still stands.
    const unread = { ...state.words!, runs: {} };
    const fresh = section(html({ data: ready({ automations: [{ ...first, latestRun: latest }], words: unread }) }), "Automationen");
    expect(fresh).toMatch(/<tr[^>]* data-two/);
    expect(words(fresh)).toContain("Limit erreicht");
    expect(words(fresh)).toContain("Fehlgeschlagen, heute");
    const old = { ...latest, createdAt: "2026-11-10T07:00:00.000Z" };
    const stale = section(html({ data: ready({ automations: [{ ...first, latestRun: old }] }) }), "Automationen");
    expect(stale).not.toContain("data-two");
    // Without Core's answer the row says so instead of "none yet".
    const unknown = section(html({ data: ready({ automations: [{ ...first, latestRun: "unavailable" }] }) }), "Automationen");
    expect(words(unknown)).toContain("nicht verfügbar");
    expect(words(unknown)).not.toContain("noch keiner");
  });

  test("Letzte Läufe: five runs, each with day and time, name, trigger and duration in its own column", () => {
    const recent = section(markup, "Letzte Läufe");
    expect(words(recent)).toContain("Letzte Läufe Alle Läufe ›");
    expect(words(recent)).not.toContain("die letzten");
    const rows = [...recent.matchAll(/<a class="cp-orr" href="([^"]*)"/g)];
    expect(rows.length).toBe(5);
    expect(rows[0]![1]).toBe(`/app/mail/Mb4kd2/code?tab=runs&amp;run=${state.runs!.items[0]!.id}`);
    // Time and name are separate cells, so they can never run into each other ("07:00Zeitplan").
    expect(recent).toContain(
      '<span class="cp-ot">heute 13:45</span><span class="cp-on">Trägt neue Lieferavise ein</span><span class="cp-og">Zeitplan</span><span class="cp-od">2,0 s</span>',
    );
  });

  test("a failed run in the last runs says why on its own line", () => {
    const failed = state.runs!.items.find((run) => run.state === "failed")!;
    const recent = section(html({ data: ready({ runs: { ...state.runs!, items: [failed] } }) }), "Letzte Läufe");
    expect(recent).toContain(`<span class="cp-ow">${state.words!.runs[failed.id]!.reason}</span>`);
  });

  test("the side column says what it runs as, its quota and how to edit it locally", () => {
    const side = markup.slice(markup.indexOf('<aside class="cp-ctx"'));
    expect(words(side)).toContain(
      "Läuft als Rechte › Der Code läuft als eigenes Dienstkonto „Code von info@moebel-beispiel.de“. Es darf, was man mit ihm teilt, und lesen, was öffentlich ist.",
    );
    expect(side).toContain('href="/app/mail/Mb4kd2/code?tab=rights"');
    expect(words(side)).toContain(`Kennung ${state.code.serviceAccountHandle}`);
    expect(words(side)).toContain("Kontingent Datenbank");
    expect(words(side)).toContain(`Lokal bearbeiten cld code pull ${state.code.id}`);
    // Readers see no way to Rights and no pull.
    const reader = html({ data: ready({ permission: "reader" }) });
    expect(reader).not.toContain("?tab=rights");
    expect(reader).not.toContain("Lokal bearbeiten");
  });

  test("Kontingent shows today's AI cost against the Code's daily allowance above the database, also to readers", () => {
    const quota = (code: Partial<CodePageReady["code"]>, patch: Partial<CodePageReady> = {}) => {
      const markup = html({ data: ready({ ...patch, code: { ...state.code, ...code } }) });
      return markup.slice(markup.indexOf("<h2>Kontingent"), markup.indexOf("</dl>", markup.indexOf("<h2>Kontingent")));
    };
    const day = { spent: 0.12, limit: 0.5, unit: "Credits" };
    expect(words(quota({ ai: day }))).toContain("Kontingent KI heute 0,12 von 0,50 Credits Datenbank");
    expect(quota({ ai: day })).toContain('<b style="width:24%"');
    expect(words(quota({ ai: day }, { permission: "reader" }))).toContain("KI heute 0,12 von 0,50 Credits");
    // Core could not price a call: no number is invented.
    expect(words(quota({ ai: { spent: null, limit: 0.5, unit: "Credits" } }))).toContain("KI heute nicht messbar");
    // Without a database the section still holds the AI row; without both it steps aside.
    expect(words(quota({ ai: day, database: undefined }))).toContain("Kontingent KI heute 0,12 von 0,50 Credits");
    expect(words(quota({ ai: day, database: undefined }))).not.toContain("Datenbank");
    expect(html({ data: ready({ code: { ...state.code, ai: undefined, database: undefined } }) })).not.toContain("Kontingent");
    const english = html({ data: ready({ code: { ...state.code, ai: day } }, {}, "en") }, "en");
    expect(words(english)).toContain("AI today 0.12 of 0.50 Credits");
  });
});

describe("Files: all versions in the switcher", () => {
  /** The versions part of the page: from the list to the end. */
  const versionsPart = (markup: string) => markup.slice(markup.indexOf('class="cp-runs cp-vers"'));
  const versionRows = (markup: string) =>
    [...versionsPart(markup).matchAll(/<a ([^>]*data-k2-slot="open"[^>]*)>([\s\S]*?)<\/a>/g)].map(([, attributes, text]) => ({
      current: attributes!.includes('aria-current="true"'),
      label: words(text!).trim(),
    }));

  test("?tab=versions opens all versions with their switcher as the head of their column, with the way back to the running version's files", () => {
    const markup = html({ data: ready({}, { tab: "versions" }) });
    expect(markup).toContain('class="cp-fileview cp-versions"');
    expect(markup).not.toContain('class="cp-fbar"');
    expect(words(markup.slice(markup.indexOf('aria-label="Alle Versionen"'), markup.indexOf('class="cp-rscroll cp-vlist"')))).toContain(
      "Alle Versionen",
    );
    expect(markup).toContain('class="cp-runs cp-vers"');
  });

  test("the version timeline shows the status of each version and asks for a selection", () => {
    const markup = html({ data: codePageFixture("versions-list") });
    const rows = versionRows(markup).map((row) => row.label);
    expect(markup.match(/data-k2-part="Digest.Entry"/g)).toHaveLength(5);
    expect(markup.match(/data-connected=""/g)).toHaveLength(4);
    expect(markup).toMatch(/<time datetime="[^"]+">heute, 13:41<\/time>/);
    expect(rows.map((row) => row.split(" ").slice(0, 2).join(" "))).toEqual([
      "Version 5",
      "Version 4",
      "Version 3",
      "Version 2",
      "Version 1",
    ]);
    expect(rows[0]).toContain("Bereit, noch aus");
    expect(rows[1]).toContain("Eingeschaltet");
    expect(markup).not.toContain('aria-current="true"');
    expect(words(versionsPart(markup))).toContain("Eine Version auswählen");
    expect(versionsPart(markup)).toContain('data-detail-default=""');
    expect(markup).not.toContain("data-step=");
    // No v1 boxes: no islands, no master-detail of the old page.
    expect(versionsPart(markup)).not.toContain("cloud-code__island");
    expect(markup).not.toContain("cloud-code__md");
  });

  test("a waiting version says so under its head with the blue switch-on, and what changes stands as its own section", () => {
    const markup = html({ data: codePageFixture("versions") });
    const part = versionsPart(markup);
    expect(markup).toContain('data-step="version"');
    expect(versionRows(markup).filter((row) => row.current)).toEqual([{ current: true, label: expect.stringContaining("Version 5") }]);
    expect(part).toContain('aria-label="Version 5"');
    expect(part).toContain('data-slot="head"');
    // Rights' flat approval (one shared part): a sentence and the page's blue primary, no approval box, no plum, no
    // second difference and no "See changes" that would lead here.
    expect(part).not.toContain("cloud-approval-slot");
    expect(part).not.toContain('data-k2b-primary="ai"');
    expect(part).toMatch(/<div class="cp-vapp"><p>Sie läuft erst, wenn [^<]*\. Bis dahin bleibt Version 4 eingeschaltet\./);
    expect(part).toMatch(/data-k2b-primary="blue"><button[^>]*>.*?Version 5 einschalten/);
    expect(words(part)).not.toContain("Änderungen ansehen");
    expect(part.match(/class="cp-diff"/g)).toHaveLength(1);
    expect(words(part)).toContain("Was sich an Zugriffen und Auslösern geändert hat");
    expect(part).toMatch(/<li><span class="cp-pm" data-kind="(add|remove)" aria-hidden="true">[+−]<\/span>/);
    expect(words(part)).toContain("5 weitere bleiben gleich. Alles ansehen");
    // One blue primary where the detail stands: the head's "Review approval" steps aside beside the switch (CSS keeps
    // it on the phone's list step, where the detail is not shown).
    expect(markup).toMatch(/data-k2b-primary="blue" data-beside-switch=""><a[^>]*>.*?Freigabe ansehen/);
    expect(part).not.toContain("data-beside-switch");
    expect(words(part)).toContain("Was Gustav geändert hat");
    expect(words(part)).toContain("Beispiele");
    expect(part).not.toContain("cloud-code__island");
  });

  test("a version an administrator sent back says why and offers no switch-on, and still lists what changes", () => {
    const part = versionsPart(html({ data: codePageFixture("versions-changes") }));
    expect(part).toContain('<div class="cp-vapp">');
    expect(words(part)).toContain("braucht noch Änderungen");
    expect(part).not.toContain("einschalten</");
    expect(words(part)).toContain("Was sich an Zugriffen und Auslösern geändert hat");
  });

  test("a version that does not wait says what changed as signed rows, the unchanged rest folded into one line", () => {
    const markup = html({ data: codePageFixture("versions-active") });
    const part = versionsPart(markup);
    expect(part).toContain('aria-label="Version 4"');
    expect(part).not.toContain("cp-vapp");
    expect(words(part)).toContain("Was sich an Zugriffen und Auslösern geändert hat");
    expect(part).toMatch(/<li><span class="cp-pm" data-kind="(add|remove)" aria-hidden="true">[+−]<\/span>/);
    expect(part).not.toContain("cloud-code__island");
  });

  test("the first version lists what it may do without a comparison", () => {
    const part = versionsPart(html({ data: codePageFixture("versions-first") }));
    expect(words(part)).toContain("Was sie darf und wann sie läuft");
    expect(words(part)).toContain("Die erste Version. Es gibt nichts zu vergleichen.");
    expect(part).toContain('<li><span class="cp-pm" data-kind="same" aria-hidden="true">=</span>');
    expect(words(part)).not.toContain("Alles ansehen");
  });

  test("editors read where the code stands (the Files tab, not Code); a long history goes on at its end, without a button", () => {
    const part = versionsPart(html({ data: codePageFixture("versions-long") }));
    const editor = words(part);
    expect(editor).toContain("Den Code der eingeschalteten Version zeigt der Tab „Dateien“, nur zum Lesen.");
    expect(editor).not.toContain("Tab „Code“");
    // the list loads older versions before its end (#5064): its end stands ready, and no button adds rows below it
    expect(part).toContain('class="k2-virtual-end"');
    expect(editor).not.toContain("Ältere Versionen laden");
  });

  test("a reader who follows an old versions link gets the versions without the files' switcher and the pull hint", () => {
    const markup = html({ data: ready({ permission: "reader" }, { tab: "versions" }) });
    expect(markup).toContain('class="cp-runs cp-vers"');
    const listHead = markup.slice(markup.indexOf('aria-label="Alle Versionen"'), markup.indexOf('class="cp-rscroll cp-vlist"'));
    expect(listHead).not.toContain('data-slot="head"');
    expect(markup).not.toContain("cld code pull");
  });

  test("versions that cannot load say so, and a chosen one that cannot load keeps the list; both offer to try again", () => {
    const list = words(html({ data: ready({ versionsFailed: true }, { tab: "versions" }) }));
    expect(list).not.toContain("Version 5");
    expect(list).toContain("Die Versionen konnten nicht geladen werden. Erneut versuchen");
    const failed = html({ data: codePageFixture("versions-error") });
    expect(versionRows(failed).length).toBe(5);
    expect(words(versionsPart(failed))).toContain("Diese Version konnte nicht geladen werden.");
    expect(words(versionsPart(failed))).toContain("Erneut versuchen");
    // Without the chosen version's words the head keeps its "Review approval": the switch is not beside it.
    expect(failed).not.toContain("data-beside-switch");
  });
});

describe("texts (v4 list, Section Texte)", () => {
  test("German head and menu words follow the established terms", () => {
    const de = codeProjectMessages.resolve(["de"]).t;
    expect({
      copyPull: de.copyPull,
      runAutomation: de.runAutomation,
      factFailures: de.factFailures,
      tabRoutes: de.tabRoutes,
      tabRights: de.tabRights,
      tabsLabel: de.tabsLabel,
      reviewApproval: de.reviewApproval,
    }).toEqual({
      copyPull: "Pull-Befehl kopieren",
      runAutomation: "Automation jetzt ausführen …",
      factFailures: "Fehler, 7 Tage",
      tabRoutes: "Routen",
      tabRights: "Rechte",
      tabsLabel: "Bereiche des Codes",
      reviewApproval: "Freigabe ansehen",
    });
  });
});
