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
const { recentFailures } = await import("../load");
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
  test("shows the five platform tabs in order, Routes always with its number", () => {
    const data = ready();
    const routes = data.state.kind === "ready" ? (data.state.automations ?? []).filter((a) => a.kind === "route" && !a.isNew).length : 0;
    const markup = html({ data: ready({ fileCount: 7 }) });
    expect(tabs(markup).map((tab) => tab.label)).toEqual(["Übersicht", "Läufe", `Routen ${routes}`, "Dateien 7", "Rechte"]);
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

  test("?tab=versions keeps its own layout under Files, so a long history scrolls as a page", () => {
    // Files (`code`) holds its page still; the versions under it must not inherit that.
    expect(html({ data: ready({}, { tab: "versions" }) })).toContain('data-tab="versions"');
    expect(html({ data: ready({}, { tab: "code" }) })).toContain('data-tab="code"');
    expect(html({ data: ready({}, { tab: "secrets" }) })).toContain('data-tab="rights"');
  });

  test("Files names Versions, which opens ?tab=versions, also without a file to show or with a failure", () => {
    const link = '<a class="cp-tact" href="/app/mail/Mb4kd2/code?tab=versions">';
    const code = codePageFixture("code");
    expect(html({ data: code })).toContain('href="/app/mail/Mb4kd2/code?tab=versions"');
    expect(words(html({ data: code }))).toContain("Versionen");
    expect(html({ data: code })).toContain(link);
    // Without a source view and when it failed, the empty state offers the same way.
    for (const sourceTab of [{ state: "none" as const }, { state: "error" as const }]) {
      const markup = html({ data: ready({ sourceTab }, { tab: "code" }) });
      expect(markup).toContain('href="/app/mail/Mb4kd2/code?tab=versions"');
      expect(words(markup)).toContain("Versionen");
    }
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
    expect(words(html({ data: personal }))).toContain("Dein Code");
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
    expect(own).toContain("Mit Gustav anlegen");
    // The sentence names the command's start; its copy button copies all of it (the Grids browser test reads the copy).
    expect(own).toContain("Lieber selbst schreiben? cld code init … legt einen Ordner mit Beispiel an.");
    expect(own).not.toContain("--owner-id");
    const markup = html({ data: codePageFixture("empty"), empty });
    expect(markup).not.toContain("--owner-id");
    expect(markup).toContain('aria-label="Ganzen Befehl kopieren"');
    // who may not manage the owner reads the title and the sentence only
    const other = words(html({ data: { ...codePageFixture("empty"), canManageOwner: false }, empty }));
    expect(other).toContain("Mit Code bekommt das Postfach eigene Regeln.");
    expect(other).not.toContain("Sortiere Rechnungen");
    expect(other).not.toContain("cld code init");
    expect(other).not.toContain("Mit Gustav anlegen");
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
    expect(seen).toContain("Wer info@moebel-beispiel.de verwaltet, kann dir Bearbeiten geben.");
    expect(seen).toContain("Seiten, die du öffnen kannst 1");
    expect(seen).toContain("Rückruf bestätigen /rueckruf Öffnen");
    expect(markup).toContain('href="/code/c_3mfa/rueckruf"');
    // Nothing else of the Code: no route of a page they may not open, no tabs, no automations, no Gustav.
    const ready = words(html({ data: codePageFixture("with-pages") }));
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
    // Core's answer for someone without Code rights is an empty list: no count, no list.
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

describe("recentFailures (waits for C1)", () => {
  const now = new Date("2026-12-05T10:00:00.000Z");
  const run = (id: string, state: string, daysAgo: number) => ({
    id,
    state,
    createdAt: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
  });
  test("counts failed runs of seven days when the loaded runs reach back past them", () => {
    const runs = [run("a", "failed", 0.1), run("b", "succeeded", 1), run("c", "failed", 3), run("d", "failed", 8)];
    expect(recentFailures(runs, false, now)).toEqual({ count: 2, latest: { id: "a", createdAt: runs[0]!.createdAt } });
    expect(recentFailures(runs, true, now)).toEqual({ count: 2, latest: { id: "a", createdAt: runs[0]!.createdAt } });
    expect(recentFailures([run("b", "succeeded", 1)], false, now)).toEqual({ count: 0, latest: null });
  });
  test("a run exactly seven days old still counts, one millisecond older no longer", () => {
    const at = (ms: number, id: string) => ({
      id,
      state: "failed",
      createdAt: new Date(now.getTime() - 7 * 86_400_000 - ms).toISOString(),
    });
    expect(recentFailures([at(0, "edge")], false, now)).toEqual({ count: 1, latest: { id: "edge", createdAt: at(0, "edge").createdAt } });
    expect(recentFailures([at(1, "past")], false, now)).toEqual({ count: 0, latest: null });
    // More runs behind one exactly at the edge may still fall inside the window: unknown.
    expect(recentFailures([at(0, "edge")], true, now)).toBeNull();
    expect(recentFailures([at(1, "past")], true, now)).toEqual({ count: 0, latest: null });
  });
  test("is unknown when more runs exist inside the window or the runs could not be read", () => {
    expect(recentFailures([run("a", "failed", 0.1), run("b", "succeeded", 2)], true, now)).toBeNull();
    expect(recentFailures(null, false, now)).toBeNull();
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
