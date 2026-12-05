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

const { default: CodeProject } = await import("./CodeProject");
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

  test("names the place under the title, or whose Code it is", () => {
    expect(words(html({ data: ready() }))).toContain("Postfach info@moebel-beispiel.de");
    const personal = ready({}, { owner: { kind: "person", ref: null, title: "Angebote nachfassen", typeTitle: null, runsAs: null } });
    expect(words(html({ data: personal }))).toContain("Dein Code");
    const shared = { ...personal, owner: { ...personal.owner, runsAs: { name: "Ana Roth" } } };
    expect(words(html({ data: shared }))).toContain("Code von Ana Roth");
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
  test("is unknown when more runs exist inside the window or the runs could not be read", () => {
    expect(recentFailures([run("a", "failed", 0.1), run("b", "succeeded", 2)], true, now)).toBeNull();
    expect(recentFailures(null, false, now)).toBeNull();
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
    expect(words(pages)).toContain("Rückruf bestätigen /rueckruf alle Angemeldeten, ohne Gäste Öffnen");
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
    expect(words(automations)).toContain("Trägt neue Lieferavise ein alle 15 Minuten heute 13:45");
    expect(words(automations)).toContain("Schickt die Wochenübersicht in den Space Logistik montags um 07:00 noch keiner");
    const paused = section(html({ data: codePageFixture("paused") }), "Automationen");
    expect(words(paused)).toContain("pausiert");
  });

  test("a fresh failed last run says why under its automation, an older one does not", () => {
    const failed = state.runs!.items.find((run) => run.state === "failed")!;
    const first = state.automations![0]!;
    const fresh = section(html({ data: ready({ automations: [{ ...first, lastRun: failed }] }) }), "Automationen");
    expect(fresh).toContain("<tr data-two");
    expect(words(fresh)).toContain(state.words!.runs[failed.id]!.reason!);
    const old = { ...failed, createdAt: "2026-11-10T07:00:00.000Z" };
    const stale = section(html({ data: ready({ automations: [{ ...first, lastRun: old }] }) }), "Automationen");
    expect(stale).not.toContain("data-two");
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
      "Läuft als Rechte › Der Code läuft als eigenes Dienstkonto „Code von info@moebel-beispiel.de“. Es darf nur, was man mit ihm teilt.",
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
});

describe("Files: all versions in the switcher", () => {
  test("?tab=versions opens all versions under the files' bar, with the way back to the running version's files", () => {
    const markup = html({ data: ready({}, { tab: "versions" }) });
    expect(markup).toContain('class="cp-fileview cp-versions"');
    expect(words(markup.slice(markup.indexOf('class="cp-fbar"')))).toContain("Alle Versionen");
    // The versions themselves: the same view as before, with approval and switching on.
    expect(markup).toContain("cloud-code__md");
  });

  test("a reader who follows an old versions link gets the versions without the files' switcher", () => {
    const markup = html({ data: ready({ permission: "reader" }, { tab: "versions" }) });
    expect(markup).toContain("cloud-code__md");
    expect(markup).not.toContain('class="cp-fbar"');
  });

  test("without a running version, Files leads to all versions", () => {
    const markup = html({ data: ready({ sourceTab: { state: "none" } }, { tab: "code" }) });
    expect(words(markup)).toContain("Alle Versionen");
    expect(markup).toContain('href="/app/mail/Mb4kd2/code?tab=versions"');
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
